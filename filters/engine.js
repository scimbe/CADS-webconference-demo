// Filter engine: takes camera frames, runs detection beside the drawing, lets the chosen filter draw, and always leaves
// a complete picture on `canvas`. The output is a 2D canvas on purpose: it survives a lost WebGL context without a new
// video track, and overlays need no texture upload.
import { FaceTracker } from './face.js';
import { Governor, LEVELS } from './governor.js';
import { Gfx } from './gfx.js';
import { Vision } from './vision.js';
import * as geometry from './geometry.js';
import * as helpers from './helpers.js';
import { LOOPS } from './face-topology.js';
import { HeadOrder } from './order.js';

const MIN_FRAME_MS = 24;       // cameras with 60 fps are drawn at 30
const STALL_MS = 180;          // no frame callback for this long (hidden page, sleeping video): the watchdog draws
const SYNC_ENTER_MS = 24;      // detection this fast: draw exactly the frame that was measured, overlays cannot lag
const SYNC_LEAVE_MS = 30;
const GPU_PATIENCE_MS = 400;
const SYNC_BAN_MS = 30000;
const MAX_DRAW_ERRORS = 5;
const GL_PATIENCE_MS = 8000;   // a lost WebGL context normally comes back within a second
const MAX_VISION_STRIKES = 2;  // restarts of the detectors per chosen filter
const GRACE_MS = 2500;         // compiling shaders right after a change says nothing about the running speed

// Everything a filter can do while drawing one frame. See CONTRACT.md.
class Frame {
  constructor(engine) { this.engine = engine; this.faces = []; }

  _begin(source, w, h, t, dt, mask, maskChanged) {
    const e = this.engine;
    this.source = source; this.w = w; this.h = h; this.t = t; this.dt = dt;
    this.unit = Math.min(w, h);
    this.detail = e.governor.settings.detail;
    this.hasMask = !!mask;
    this.gl = !!e.gfx;
    this._mask = mask; this._maskChanged = maskChanged; this._person = null;
    this._begun = false; this._committed = false;
  }

  // With two people the rear one comes first, so that drawing in this order puts the front one on top.
  get face() { return this.faces.at(-1) ?? null; }
  // The raw person mask {w, h, data: Uint8Array} or null, and whether it is new in this frame.
  get mask() { return this._mask; }
  get maskChanged() { return this._maskChanged; }

  #g() {
    const e = this.engine;
    if (!e.gfx) throw new Error('this filter needs WebGL: set needs.gl');
    if (this._committed) throw new Error('GPU drawing must come before the first use of f.ctx');
    if (!this._begun) {
      this._begun = true;
      e.gfx.begin(this.source, this.w, this.h, { mask: this._mask, maskChanged: this._maskChanged || e.maskStale, time: this.t, detail: this.detail });
      if (this._mask) e.maskStale = false;
    }
    return e.gfx;
  }

  // 2D context in image pixels, on top of everything the GPU has drawn.
  get ctx() { this._commit(); return this.engine.out; }

  _commit() {
    if (this._committed) return;
    const { out, gfx } = this.engine;
    if (this._begun) { gfx.present(); out.drawImage(gfx.canvas, 0, 0); } else out.drawImage(this.source, 0, 0, this.w, this.h);
    this._committed = true;
  }

  pass(glsl, uniforms) { this.#g().pass(glsl, uniforms); }
  blurred(options) { return this.#g().blurred(options); }
  warp(points) { this.#g().warp(points); }
  faceMesh(face, options) { this.#g().faceMesh(face, options); }
  solid(space, geom, options) { this.#g().solid(space, geom, options, this.faces); }

  // A free-floating space for f.solid: `size` pixels per unit at image position x, y.
  worldSpace(x, y, size, { rot = [0, 0, 0], z = 0, alpha = 1, push = 0 } = {}) {
    const [cx, cy, cz] = rot.map(Math.cos), [nx, ny, nz] = rot.map(Math.sin), s = size;
    return { presence: alpha, push, head: new Float32Array([cy * cz * s, cy * nz * s, -ny * s, 0, (nx * ny * cz - cx * nz) * s, (nx * ny * nz + cx * cz) * s, nx * cy * s, 0,
      (cx * ny * cz + nx * nz) * s, (cx * ny * nz - nx * cz) * s, cx * cy * s, 0, x, y, z, 1]) };
  }

  // The person cut out of the camera picture, as a canvas of frame size (null without a mask). Works without WebGL.
  get person() {
    if (!this._mask) return null;
    if (this._person) return this._person;
    const e = this.engine, m = this._mask;
    e.maskCanvas ??= helpers.makeCanvas(1, 1);
    e.personCanvas ??= helpers.makeCanvas(1, 1);
    const mc = e.maskCanvas, pc = e.personCanvas;
    if (this._maskChanged || mc.width !== m.w || mc.height !== m.h) {
      if (mc.width !== m.w || mc.height !== m.h) { mc.width = m.w; mc.height = m.h; }
      const x = mc.getContext('2d'), img = x.createImageData(m.w, m.h);
      for (let i = 0; i < m.data.length; i++) img.data[i * 4 + 3] = Math.max(0, Math.min(255, (m.data[i] - 77) * 2.4));
      x.putImageData(img, 0, 0);
    }
    if (pc.width !== this.w || pc.height !== this.h) { pc.width = this.w; pc.height = this.h; }
    const c = pc.getContext('2d');
    c.globalCompositeOperation = 'copy';
    c.imageSmoothingQuality = 'high';
    c.drawImage(mc, 0, 0, this.w, this.h);
    c.globalCompositeOperation = 'source-in';
    c.drawImage(this.source, 0, 0, this.w, this.h);
    return (this._person = pc);
  }

  // draw(ctx) paints between the background and the person. Without a mask it paints on top.
  behindPerson(draw) {
    const c = this.ctx;
    c.save();
    try { draw(c); } finally { c.restore(); }
    if (this.person) c.drawImage(this.person, 0, 0);
  }
}

export class FilterEngine {
  // vision: injectable for tests. manual: no loop, frames come from renderManual().
  constructor({ video = null, onStatus = () => {}, vision = null, manual = false, webgl = true, level = 0, seed = 1 } = {}) {
    this.video = video;
    this.onStatus = onStatus;
    this.manual = manual;
    this.vision = vision ?? new Vision();
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640; this.canvas.height = 480;
    this.out = this.canvas.getContext('2d', { alpha: false });
    this.tracker = new FaceTracker();
    this.order = new HeadOrder();
    this.governor = new Governor(level);
    this.frame = new Frame(this);
    this.gfx = null;
    this.def = null; this.filter = null; this.filterScope = null; this.filterCanvases = [];
    this.mask = null; this.maskChanged = false; this.maskStale = true;
    this.seed = seed;
    this.errors = 0; this.strikes = 0;
    this.running = false; this.disposed = false;
    this.pick = 0;
    this.sync = false;
    this.rtt = [];
    this.token = 0;
    this.count = { frames: 0, detections: 0, watchdog: 0, drawErrors: 0, contextLost: 0, visionFailures: 0 };
    this.source = 0;
    this.out.fillRect(0, 0, 640, 480);
    if (webgl) this.#initGl();
  }

  // ---- WebGL life cycle ------------------------------------------------------------------------------------------

  #initGl() {
    try {
      this.glCanvas = document.createElement('canvas');
      this.glCanvas.addEventListener('webglcontextlost', this.#onLost);
      this.glCanvas.addEventListener('webglcontextrestored', this.#onRestored);
      this.#createGfx();
    } catch (e) {
      this.gfx = null;
      this.onStatus('no-webgl', e);
    }
  }

  #createGfx() {
    this.gfx = new Gfx(this.glCanvas);
    this.gfx.skull = this.gfx.geometry(geometry.sphere(1, 20));
    this.maskStale = true;
  }

  #onLost = (ev) => {
    ev.preventDefault(); // without this the browser never restores it
    if (this.disposed) return;
    this.count.contextLost++;
    this.glAway = true;
    clearTimeout(this.glTimer);
    this.glTimer = setTimeout(() => this.#glGone(new Error('unsupported')), GL_PATIENCE_MS);
    this.#dropFilter();
    if (this.gfx) this.gfx.dead = true;
    this.gfx = null;
    this.#createFilter();
    this.onStatus('context-lost');
  };

  #onRestored = () => {
    if (this.disposed) return;
    clearTimeout(this.glTimer);
    try { this.#createGfx(); } catch (e) { this.gfx = null; this.#glGone(e); return; }
    this.glAway = false;
    this.#dropFilter();
    this.#createFilter();
    this.onStatus('context-restored');
  };

  // It will not come back: a filter that needs it must not be shown as running.
  #glGone(e) {
    this.glAway = false;
    this.onStatus('no-webgl', e);
    if (this.def && !this.supports(this.def)) this.onStatus('filter-error', e);
  }

  // ---- choosing a filter -----------------------------------------------------------------------------------------

  // Without WebGL a filter that needs it cannot run.
  supports(def) { return !def?.needs?.gl || !!this.gfx; }

  // Loads what the filter needs, then switches. The previous filter keeps running meanwhile. Resolves to false if a
  // later choice (or the end of the call) overtook this one.
  async setFilter(def) {
    const pick = ++this.pick;
    // While the context is only lost for the moment, the choice is kept and drawn as soon as it is back.
    if (def && !this.supports(def) && !this.glAway) throw new Error('unsupported');
    if (def && (def.needs?.face || def.needs?.mask)) await this.vision.load(def.needs);
    if (pick !== this.pick || this.disposed) return false;
    this.#dropFilter();
    this.def = def;
    this.errors = 0;
    this.strikes = 0; // the detectors are loaded and working again, whatever happened before
    this.visionDead = false;
    if (!def?.needs?.face) this.tracker.reset();
    if (!def?.needs?.mask) this.mask = null;
    this.#createFilter();
    this.graceUntil = performance.now() + GRACE_MS;
    this.governor.reset();
    return true;
  }

  #dropFilter() {
    const { filter, filterScope } = this;
    this.filter = null; this.filterScope = null;
    try { filter?.dispose?.(); } catch (e) { this.onStatus('dispose-error', e); }
    if (this.gfx) this.gfx.scope = null;
    for (const free of [...(filterScope ?? [])].reverse()) free();
    for (const c of this.filterCanvases) c.width = c.height = 0;
    this.filterCanvases = [];
  }

  #createFilter() {
    const def = this.def;
    this.born = null;
    if (!def || !this.supports(def)) return;
    const scope = this.filterScope = new Set();
    const keep = (c) => { this.filterCanvases.push(c); return c; };
    const gfx = this.gfx;
    const ctx = {
      gfx: gfx && { texture: (s, o) => this.#scoped(() => gfx.texture(s, o)), geometry: (g) => this.#scoped(() => gfx.geometry(g)) },
      rand: helpers.makeRandom(this.seed), loops: LOOPS, geo: geometry, detail: this.governor.settings.detail,
      canvas: (w, h, draw) => keep(helpers.makeCanvas(w, h, draw)),
      faceCanvas: (size, draw) => keep(helpers.faceCanvas(size, draw)),
      particles: (o) => new helpers.Particles(o),
      spring: (v, o) => new helpers.Spring(v, o),
      clamp: helpers.clamp, lerp: helpers.lerp, smoothstep: helpers.smoothstep, easeOutBack: helpers.easeOutBack,
      onDispose: (fn) => scope.add(fn),
    };
    try {
      this.filter = this.#scoped(() => def.create(ctx));
    } catch (e) {
      this.#dropFilter();
      this.lastError = e;
      this.onStatus('filter-error', e);
    }
  }

  #scoped(fn) {
    if (!this.gfx) return fn();
    const before = this.gfx.scope;
    this.gfx.scope = this.filterScope;
    try { return fn(); } finally { if (this.gfx) this.gfx.scope = before; }
  }

  // ---- loop ------------------------------------------------------------------------------------------------------

  start() {
    if (this.running || this.manual || this.disposed) return;
    this.running = true;
    this.lastDraw = this.lastCallback = performance.now();
    this.watchdog = setInterval(this.#watch, 100);
    document.addEventListener('visibilitychange', this.#onVisible);
    this.#schedule();
    this.#tick(this.lastDraw + MIN_FRAME_MS, null); // a first picture right away, if the camera already has one
  }

  #schedule() {
    if (!this.running) return;
    const token = ++this.token;
    const tick = (now, meta) => {
      if (token !== this.token || !this.running) return;
      this.lastCallback = performance.now();
      this.stalled = false;
      this.#schedule();
      this.#tick(this.lastCallback, meta);
    };
    if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(tick);
    else requestAnimationFrame((now) => tick(now));
  }

  #watch = () => {
    const now = performance.now();
    if (now - this.lastDraw < (this.stalled ? 60 : STALL_MS)) return;
    this.stalled = true;
    // Hidden pages get no frame callbacks. Timers still run (throttled), so the other side keeps seeing a picture.
    if (this.video.paused && this.video.srcObject) this.video.play().catch(() => {});
    if (now - this.lastCallback > 1000) this.#schedule(); // a callback may have been lost with the old source
    this.count.watchdog++;
    this.#tick(now, null);
  };

  #onVisible = () => {
    if (document.hidden) return;
    this.governor.reset();
    this.lastPresented = undefined;
    this.video.play?.().catch(() => {});
    this.#schedule();
  };

  // After a camera switch: old positions mean nothing in the new picture.
  sourceChanged() {
    this.source++;
    this.graceUntil = performance.now() + GRACE_MS;
    this.tracker.reset();
    this.mask = null;
    this.lastPresented = undefined;
    this.governor.reset();
  }

  #size() {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const k = Math.min(1, this.governor.settings.maxSide / Math.max(vw, vh));
    return [Math.max(2, Math.round(vw * k / 2) * 2), Math.max(2, Math.round(vh * k / 2) * 2)];
  }

  #tick(now, meta) {
    if (this.video.readyState < 2 || !this.video.videoWidth) return;
    let arrived = 1;
    if (meta?.presentedFrames !== undefined) {
      if (this.lastPresented !== undefined) arrived = meta.presentedFrames - this.lastPresented;
      this.lastPresented = meta.presentedFrames;
    } else if (!meta) arrived = 0;
    this.arrived = (this.arrived ?? 0) + Math.min(10, arrived);
    if (now - (this.lastFrame ?? -1e9) < MIN_FRAME_MS - 4) return;
    if (this.gfx?.busy && now - this.lastDraw < GPU_PATIENCE_MS) return; // skipped frames make the governor step down
    const detecting = this.#detect(now);
    if (this.sync && detecting) return; // drawn when the result is there
    if (this.sync && this.vision.busy && now - this.lastDraw < 70) return;
    this.#draw(this.video, now, now);
  }

  #detect(now) {
    const needs = this.def?.needs;
    if (!needs || !(needs.face || needs.mask) || !this.filter || this.vision.busy || this.visionDead) return false;
    if (!this.vision.has(needs)) { // the worker died between two detections
      if (this.vision.idle) this.#await(Promise.reject(new Error('detector lost')), now);
      return false;
    }
    if (now - (this.lastDetect ?? -1e9) < this.governor.settings.detectGap - 6) return false;
    this.lastDetect = now;
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const side = needs.face ? this.governor.settings.detectSide : 256;
    const k = Math.min(1, side / Math.max(vw, vh)), w = Math.max(16, Math.round(vw * k)), h = Math.max(16, Math.round(vh * k));
    const c = this.small ??= typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.getContext('2d', { alpha: false }).drawImage(this.video, 0, 0, w, h);
    let held = null;
    if (this.sync) {
      const [fw, fh] = this.#size();
      held = this.held ??= helpers.makeCanvas(fw, fh);
      if (held.width !== fw || held.height !== fh) { held.width = fw; held.height = fh; }
      held.getContext('2d', { alpha: false }).drawImage(this.video, 0, 0, fw, fh);
    }
    this.#await(this.vision.run(c, { face: !!needs.face, mask: !!needs.mask }), now, vw, vh, held);
    return true;
  }

  async #await(job, t0, vw, vh, held) {
    const source = this.source;
    let r;
    try {
      r = await job;
    } catch (e) {
      if (!this.running) return;
      this.count.visionFailures++;
      this.sync = false;
      this.visionDead = true;
      if (++this.strikes > MAX_VISION_STRIKES || !this.vision.restartOnCpu) { this.onStatus('vision-dead', e); return; }
      this.onStatus('vision-restart', e);
      const { def } = this;
      try {
        await this.vision.restartOnCpu(def?.needs);
        this.visionDead = false;
      } catch (e2) {
        if (this.running && def === this.def) this.onStatus('vision-dead', e2); // otherwise switched off or replaced meanwhile
      }
      return;
    }
    if (!r || !this.running || source !== this.source) return;
    const now = performance.now();
    this.count.detections++;
    this.rtt.push(now - t0);
    if (this.rtt.length > 15) this.rtt.shift();
    if (r.notes) this.onStatus('vision', { message: r.notes.join('; ') });
    this.feed(r, t0, vw, vh);
    if (this.rtt.length === 15) {
      const m = this.medianRtt;
      this.sync = this.sync ? m < SYNC_LEAVE_MS : m < SYNC_ENTER_MS && !document.hidden && now > (this.syncAfter ?? 0) && this.governor.settings.detectGap === 0;
      if (this.governor.settings.detectGap > 0) this.sync = false;
    }
    if (held) this.#draw(held, t0, now);
  }

  get medianRtt() { return this.rtt.length ? [...this.rtt].sort((a, b) => a - b)[this.rtt.length >> 1] : null; }

  // Takes one detection result. t: capture time in ms.
  feed(result, t, w, h) {
    if (result.faces && this.def?.needs?.face) this.tracker.update(result.faces, t / 1000, w, h);
    if (result.mask && this.def?.needs?.mask) { this.mask = result.mask; this.maskChanged = true; }
  }

  #draw(source, tFrame, now) {
    const [w, h] = this.#size(), { level } = this.governor;
    const t0 = performance.now();
    this.render(source, w, h, tFrame, now);
    this.lastDraw = now;
    this.lastFrame = tFrame;
    if (now < this.graceUntil) { this.arrived = 0; return; }
    const changed = this.governor.sample(now, this.arrived ?? 1, performance.now() - t0);
    this.arrived = 0;
    if (!changed) return;
    if (this.sync && this.governor.level > level) {
      // Waiting for the detector was what cost the frames: give that up before giving up picture quality.
      this.governor.level = level;
      this.syncAfter = now + SYNC_BAN_MS;
    } else this.onStatus('quality', this.governor.level);
    this.sync = false;
  }

  render(source, w, h, tFrame, now) {
    const { out, canvas, frame } = this;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (out.reset) out.reset();
    else { out.setTransform(1, 0, 0, 1, 0, 0); out.globalAlpha = 1; out.globalCompositeOperation = 'source-over'; out.shadowBlur = 0; out.shadowColor = 'transparent'; out.filter = 'none'; }
    this.born ??= now;
    const dt = Math.min(0.1, Math.max(0, (now - (this.prevNow ?? now)) / 1000));
    this.prevNow = now;
    this.count.frames++;
    frame.faces = this.def?.needs?.face ? this.order.update(this.tracker.frame(tFrame / 1000, now / 1000, dt, w), source, w, h, now) : [];
    frame._begin(source, w, h, (now - this.born) / 1000, dt, this.mask, this.maskChanged);
    this.maskChanged = false;
    if (this.filter) {
      try {
        this.#scoped(() => this.filter.draw(frame));
        this.errors = 0;
      } catch (e) {
        this.count.drawErrors++;
        this.lastError = e;
        out.setTransform(1, 0, 0, 1, 0, 0); out.globalAlpha = 1; out.globalCompositeOperation = 'source-over';
        frame._committed = frame._begun = false; // plain camera picture instead of half a filter
        if (++this.errors >= MAX_DRAW_ERRORS) { this.#dropFilter(); this.onStatus('filter-error', e); }
      }
    }
    try { frame._commit(); } catch { out.drawImage(source, 0, 0, w, h); }
  }

  // Tests: draws one frame from any image source with given detections, on a given clock (ms).
  renderManual(source, w, h, result, t) {
    if (result) this.feed(result, t, w, h);
    this.render(source, w, h, t, t);
  }

  get stats() {
    const g = this.governor;
    return { ...this.count, level: g.level, fps: g.fps ?? null, cameraFps: g.cameraFps ?? null, drawMs: g.avgCost ?? null, detectMs: this.medianRtt, sync: this.sync,
      delegate: { ...this.vision.delegate }, worker: !!this.vision.worker, width: this.canvas.width, height: this.canvas.height,
      webgl: !!this.gfx, gpu: this.gfx ? { ...this.gfx.live } : null, faces: this.tracker.faces.length, filter: this.def?.id ?? null, active: !!this.filter };
  }

  dispose() {
    if (this.disposed) return;
    this.pick++;
    this.running = false;
    this.token++;
    clearInterval(this.watchdog);
    clearTimeout(this.glTimer);
    document.removeEventListener('visibilitychange', this.#onVisible);
    this.#dropFilter();
    this.def = null;
    this.disposed = true;
    this.glCanvas?.removeEventListener('webglcontextlost', this.#onLost);
    this.glCanvas?.removeEventListener('webglcontextrestored', this.#onRestored);
    this.gfx?.dispose();
    this.gfx = null;
    this.vision.close();
    for (const c of [this.small, this.held, this.maskCanvas, this.personCanvas, this.order.canvas, this.glCanvas]) if (c) c.width = c.height = 1;
    this.tracker.reset();
    this.video = null;
  }
}

export { LEVELS };
