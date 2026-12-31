// Page side of the test bench, driven by run.mjs through window.bench. No inline code: it runs under the app's CSP.
import { FilterEngine } from '/filters/engine.js';
import { register, checkFilter, getFilter, listFilters, problems } from '/filters/registry.js';
import { filters as reference } from '/filters/reference.js';
import { filters as classic } from '/filters/classic.js';
import { filters as demos } from './demos.js';
import { LOOPS, UV, TRIANGLES } from '/filters/face-topology.js';
import { Face, FaceTracker } from '/filters/face.js';
import { makePerson, drawScene, makeMask, POSES } from './synth.js';

register(reference);
register(demos);
const out = document.getElementById('out');
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const CPU = { willReadFrequently: true }; // the scene is drawn by the CPU, so it does not compete with what is measured
const fakeVision = () => ({ has: () => true, load: async () => {}, close() {}, delegate: {}, worker: null });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function resolve(names) {
  if (!names.length || names[0] === 'all') return listFilters().filter((d) => !/^(ref|demo)-/.test(d.id));
  return names.flatMap((n) => {
    if (n === 'ref') return reference;
    if (n === 'demo') return demos;
    if (n === 'classic') return classic;
    if (n.startsWith('group:')) return listFilters().filter((d) => d.category === n.slice(6) && !/^(ref|demo)-/.test(d.id));
    const d = getFilter(n);
    if (!d) throw new Error(`unknown filter "${n}"`);
    return [d];
  });
}

async function renderPose(def, pose, { w = 640, h = 480, seconds = 1.6, webgl = true, detail = 2, onFrame } = {}) {
  const engine = new FilterEngine({ manual: true, vision: fakeVision(), webgl, level: [3, 2, 0][detail] });
  const scene = canvas(w, h), g = scene.getContext('2d', CPU);
  const errors = [];
  engine.onStatus = (what, e) => { if (/error/.test(what)) errors.push(`${what}: ${e?.message}`); };
  try {
    if (!engine.supports(def)) return { image: null, errors: [], unsupported: true };
    await engine.setFilter(def);
    const steps = Math.round(seconds * 30);
    let key = null, result = null, people = null;
    for (let i = 0; i <= steps; i++) {
      const t = i / 30, poses = POSES[pose](t);
      if (JSON.stringify(poses) !== key) { // drawing the person is the slow part, a still pose needs it once
        key = JSON.stringify(poses);
        people = poses.map((p) => makePerson(p, w, h));
        drawScene(g, w, h, people);
        result = { faces: people.map((p) => p.face), mask: makeMask(w, h, people) };
      }
      engine.renderManual(scene, w, h, result, 1000 + t * 1000);
      onFrame?.(engine, people, t);
    }
    if (engine.count.drawErrors && !errors.length) errors.push(`draw error: ${engine.lastError?.message}`);
    const image = canvas(w, h);
    image.getContext('2d').drawImage(engine.canvas, 0, 0);
    return { image, errors, stats: engine.stats };
  } finally { engine.dispose(); }
}

const bench = window.bench = {
  problems, POSES: Object.keys(POSES),
  list: () => listFilters().map((d) => d.id),

  // Contact sheet: one row per filter, one column per pose. Leaves a <canvas id="sheet"> in the page.
  async sheet(names, poses, { w = 640, h = 480, scale = 0.5, ...opts } = {}) {
    const defs = resolve(names), cw = Math.round(w * scale), ch = Math.round(h * scale), head = 20;
    const sheet = canvas(cw * poses.length, (ch + head) * defs.length), g = sheet.getContext('2d');
    sheet.id = 'sheet';
    g.fillStyle = '#222'; g.fillRect(0, 0, sheet.width, sheet.height); g.font = '13px sans-serif'; g.imageSmoothingQuality = 'high';
    const report = [];
    for (const [row, def] of defs.entries()) for (const [col, pose] of poses.entries()) {
      const t0 = performance.now();
      const r = await renderPose(def, pose, { w, h, ...opts });
      report.push({ id: def.id, pose, errors: r.errors, unsupported: !!r.unsupported, ms: Math.round(performance.now() - t0), problem: checkFilter(def) });
      g.fillStyle = r.errors.length ? '#f66' : '#ddd';
      g.fillText(`${def.id} - ${pose}${r.unsupported ? ' (unsupported)' : ''}${r.errors.length ? ' ERROR' : ''}`, col * cw + 6, row * (ch + head) + 14);
      if (r.image) g.drawImage(r.image, col * cw, row * (ch + head) + head, cw, ch);
    }
    out.replaceChildren(sheet);
    return report;
  },

  // One picture per filter in menu order, in the pose that shows what it does.
  async overview({ cols = 8, w = 640, h = 480, cw = 216 } = {}) {
    const poses = { pup: 'mouth', 'rainbow-mouth': 'mouth', 'snack-catch': 'mouth', 'soap-bubbles': 'mouth', 'magic-hat': 'mouth', 'big-mouth': 'mouth', 'big-eyes': 'mouth', 'balloon-head': 'mouth', 'heart-smile': 'smile', 'head-ball': 'two' };
    const defs = resolve([]), ch = Math.round(cw * h / w), head = 18, rows = Math.ceil(defs.length / cols);
    const sheet = canvas(cw * cols, (ch + head) * rows), g = sheet.getContext('2d'), errors = [];
    sheet.id = 'sheet';
    g.fillStyle = '#222'; g.fillRect(0, 0, sheet.width, sheet.height); g.font = '12px sans-serif'; g.imageSmoothingQuality = 'high'; g.fillStyle = '#eee';
    for (const [i, def] of defs.entries()) {
      const r = await renderPose(def, poses[def.id] ?? 'frontal', { w, h, seconds: 2.2 }), x = (i % cols) * cw, y = Math.floor(i / cols) * (ch + head);
      errors.push(...r.errors.map((e) => `${def.id}: ${e}`));
      g.fillText(`${def.name.de} (${def.id})`, x + 5, y + 13);
      if (r.image) g.drawImage(r.image, x, y + head, cw - 2, ch);
    }
    out.replaceChildren(sheet);
    return { count: defs.length, errors };
  },

  // Map of the face texture with landmark numbers, for painting on it.
  uv(size = 1600) {
    const c = canvas(size, size), g = c.getContext('2d'), p = (i) => [UV[i * 2] * size, UV[i * 2 + 1] * size];
    c.id = 'sheet'; g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.strokeStyle = '#ccd';
    for (let i = 0; i < TRIANGLES.length; i += 3) { g.beginPath(); for (let k = 0; k < 3; k++) g.lineTo(...p(TRIANGLES[i + k])); g.closePath(); g.stroke(); }
    g.lineWidth = 3;
    Object.values(LOOPS).forEach((l, i) => { g.strokeStyle = `hsl(${i * 50},70%,45%)`; g.beginPath(); l.forEach((v) => g.lineTo(...p(v))); g.closePath(); g.stroke(); });
    g.fillStyle = '#000'; g.font = '10px sans-serif'; g.textAlign = 'center';
    for (let i = 0; i < 468; i++) g.fillText(i, ...p(i));
    out.replaceChildren(c);
  },

  // Head pose, anchors and expressions against the known truth of the synthetic head.
  math() {
    const res = {};
    const settle = (pose, w = 640, h = 480) => {
      const tr = new FaceTracker(), person = makePerson(pose, w, h), n = makePerson({ ...pose, jaw: 0, smile: 0, brow: 0, blinkL: 0, blinkR: 0 }, w, h);
      let f;
      for (let i = 0; i < 60; i++) { const t = i / 30; tr.update([i < 20 ? n.face : person.face], t, w, h); [f] = tr.frame(t, t, 1 / 30, w); }
      return { f, person };
    };
    for (const [name, pose] of Object.entries({ frontal: {}, yaw: { yaw: 0.5 }, yawLeft: { yaw: -0.5 }, pitch: { pitch: 0.35 }, roll: { roll: 0.6 }, portrait: { roll: -0.3, yaw: 0.3 } })) {
      const { f, person } = settle(pose, ...(name === 'portrait' ? [480, 640] : [640, 480])), at = f.at(0, 0.0741, 0.6538), nose = person.px;
      res[name] = { yaw: f.yaw, pitch: f.pitch, roll: f.roll, size: f.size / person.s, noseError: Math.hypot(at.x - nose[12], at.y - nose[13]) / person.s, want: pose };
    }
    for (const e of ['jaw', 'smile', 'brow', 'blinkL', 'blinkR']) {
      const { f } = settle({ [e]: 1 });
      res[`expr:${e}`] = Object.fromEntries(Object.entries(f.expr).filter(([, v]) => v > 0.05).map(([k, v]) => [k, +v.toFixed(2)]));
    }
    // Jitter at rest and lag in motion, in units of the face width.
    let seed = 7; const noise = () => { let s = 0; for (let k = 0; k < 6; k++) { seed = (seed * 16807) % 2147483647; s += seed / 2147483647 - 0.5; } return s; };
    const track = (path) => {
      const tr = new FaceTracker(), err = [], raw = [];
      let held = null, prev = null, jitter = 0, rawJitter = 0, n = 0, prevRaw = 0;
      for (let i = 0; i < 180; i++) {
        const t = i / 30, truth = makePerson({ x: path(t) }, 640, 480);
        if (i % 2 === 0) { // detection at 15 Hz, result one frame late, about 0.4 % landmark noise
          const r = truth.face; for (let k = 0; k < r.points.length; k++) r.points[k] += noise() * 0.004 * truth.s / 640 / 0.7;
          if (held) tr.update([held.r], held.t, 640, 480);
          held = { r, t }; prevRaw = r.points[12] * 640 - truth.px[12];
        }
        const [f] = tr.frame(t, t, 1 / 30, 640);
        if (!f || i < 40) continue;
        const e = (f.points[12] - truth.px[12]) / truth.s;
        err.push(Math.abs(e)); raw.push(Math.abs(prevRaw / truth.s));
        if (prev !== null) { jitter += (e - prev) ** 2; n++; }
        prev = e;
      }
      return { meanError: err.reduce((a, b) => a + b) / err.length, maxError: Math.max(...err), stepJitter: Math.sqrt(jitter / n), rawNoise: raw.reduce((a, b) => a + b) / raw.length };
    };
    res.still = track(() => 0.5);
    res.moving = track((t) => 0.5 + 0.12 * Math.sin(t * 2.5)); // peak speed about 0.9 face widths per second
    return res;
  },

  // Everything the engine holds must go back to the starting level.
  async leak(names, rounds = 100) {
    const defs = resolve(names), w = 320, h = 240, scene = canvas(w, h), g = scene.getContext('2d', CPU);
    const engine = new FilterEngine({ manual: true, vision: fakeVision() }), problems = [];
    const people = [makePerson({ jaw: 1, brow: 1 }, w, h)], result = { faces: [people[0].face], mask: makeMask(w, h, people) };
    drawScene(g, w, h, people);
    const cycle = async (i) => {
      const def = defs[i % defs.length];
      await engine.setFilter(def);
      // long enough for backgrounds that paint themselves over several frames
      for (let k = 0; k < 15; k++) engine.renderManual(scene, w, h, result, 1000 + i * 600 + k * 33);
      if (engine.count.drawErrors) problems.push(`${def.id}: ${engine.lastError?.message}`), engine.count.drawErrors = 0;
    };
    let i = 0;
    for (; i < defs.length; i++) await cycle(i); // built-in shaders and targets are created once
    await engine.setFilter(null);
    const before = { ...engine.gfx.live };
    for (const end = i + rounds; i < end; i++) await cycle(i);
    await engine.setFilter(null);
    const after = { ...engine.gfx.live };
    const glError = engine.gfx.gl.getError();
    engine.dispose();
    return { before, after, glError, problems, rounds };
  },

  // Lose the WebGL context in the middle, draw without it, get it back.
  async contextLoss(id) {
    const def = getFilter(id), w = 640, h = 480, scene = canvas(w, h), g = scene.getContext('2d', CPU);
    const seen = [], engine = new FilterEngine({ manual: true, vision: fakeVision(), onStatus: (s) => seen.push(s) });
    const people = [makePerson({}, w, h)], result = { faces: [people[0].face], mask: makeMask(w, h, people) };
    drawScene(g, w, h, people);
    const sum = () => { const c = canvas(32, 24), x = c.getContext('2d'); x.drawImage(engine.canvas, 0, 0, 32, 24); return x.getImageData(0, 0, 32, 24).data; };
    const diff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; };
    let t = 1000; const run = () => { for (let i = 0; i < 10; i++) engine.renderManual(scene, w, h, result, t += 33); return sum(); };
    await engine.setFilter(def);
    const first = run(), ext = engine.gfx.gl.getExtension('WEBGL_lose_context');
    ext.loseContext(); await wait(200);
    const lost = run(), plain = (() => { const c = canvas(32, 24), x = c.getContext('2d'); x.drawImage(scene, 0, 0, 32, 24); return x.getImageData(0, 0, 32, 24).data; })();
    ext.restoreContext(); await wait(400);
    const back = run();
    const r = { seen, lostVsCamera: diff(lost, plain), backVsFirst: diff(back, first), filterVsCamera: diff(first, plain), errors: engine.count.drawErrors, active: engine.stats.active };
    engine.dispose();
    return r;
  },

  // Synthetic camera. `script(t)` returns poses.
  camera(pose = 'frontal', { w = 640, h = 480, fps = 30 } = {}) {
    const c = canvas(w, h), g = c.getContext('2d', CPU), cam = { pose, canvas: c, people: [], frames: 0 };
    const t0 = performance.now();
    const paint = () => {
      const t = (performance.now() - t0) / 1000;
      cam.people = (typeof cam.pose === 'string' ? POSES[cam.pose](t % 4) : cam.pose(t)).map((p) => makePerson(p, c.width, c.height));
      drawScene(g, c.width, c.height, cam.people); cam.frames++;
    };
    paint();
    const timer = setInterval(paint, 1000 / fps);
    cam.stream = c.captureStream(fps);
    cam.stop = () => { clearInterval(timer); cam.stream.getTracks().forEach((x) => x.stop()); };
    return cam;
  },

  // The real models through the whole engine, on the synthetic camera.
  async real(id, pose = 'frontal', { seconds = 5, w = 640, h = 480, webgl = true, fps = 30 } = {}) {
    const cam = bench.camera(pose, { w, h, fps }), video = document.createElement('video'), status = [];
    video.muted = true; video.playsInline = true; video.srcObject = cam.stream;
    await video.play();
    const engine = new FilterEngine({ video, webgl, onStatus: (s, e) => status.push(`${s}${e?.message ? `: ${e.message}` : ''}`) });
    const t0 = performance.now();
    await engine.setFilter(getFilter(id));
    const loadMs = Math.round(performance.now() - t0);
    let raw = null;
    const feed = engine.feed.bind(engine);
    engine.feed = (r, ...a) => { raw = r; feed(r, ...a); };
    engine.start();
    await wait(seconds * 1000);
    const truth = cam.people, found = engine.tracker.faces;
    const errors = truth.map((p) => {
      let best = null;
      for (const f of found) {
        const ids = [33, 263, 133, 362, 4, 61, 291, 152, 10, 234, 454], e = ids.map((i) => Math.hypot(f.points[i * 3] - p.px[i * 3], f.points[i * 3 + 1] - p.px[i * 3 + 1]) / p.s);
        const m = e.reduce((a, b) => a + b) / e.length;
        if (!best || m < best.meanError) best = { meanError: +m.toFixed(3), yaw: +f.yaw.toFixed(2), wantYaw: p.q.yaw, roll: +f.roll.toFixed(2), wantRoll: p.q.roll, expr: Object.fromEntries(Object.entries(f.expr).map(([k, v]) => [k, +v.toFixed(2)])), matrix: f.matrix ? [...f.matrix].map((v) => +v.toFixed(2)) : null };
      }
      return best;
    });
    let maskIoU = null;
    if (raw?.mask) {
      const want = makeMask(w, h, truth), m = raw.mask; let a = 0, b = 0;
      for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
        const p = m.data[Math.floor(y * m.h / 256) * m.w + Math.floor(x * m.w / 256)] > 127, q = want.data[y * 256 + x] > 127;
        if (p && q) a++; if (p || q) b++;
      }
      maskIoU = +(a / b).toFixed(3);
    }
    const shot = canvas(w, h); shot.id = 'sheet'; shot.getContext('2d').drawImage(engine.canvas, 0, 0, w, h); out.replaceChildren(shot);
    const stats = engine.stats;
    engine.dispose(); cam.stop();
    return { id, pose, detects: !!(getFilter(id).needs?.face || getFilter(id).needs?.mask), loadMs, truth: truth.length, found: found.length, faces: errors, maskIoU, mask: raw?.mask && [raw.mask.w, raw.mask.h], status, stats, error: engine.lastError?.message };
  },
  Face,
};
