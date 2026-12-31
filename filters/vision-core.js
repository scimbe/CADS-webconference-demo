// Runs the MediaPipe models. Used inside vision-worker.js, and directly on the page where workers or OffscreenCanvas
// are missing. Nothing here talks to the network except for the same-origin files under vendor/mediapipe.
import { FaceLandmarker, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';

const BASE = new URL('../vendor/mediapipe/', import.meta.url).href;
const FILESET = { wasmLoaderPath: `${BASE}vision_wasm_internal.js`, wasmBinaryPath: `${BASE}vision_wasm_internal.wasm` };
// Up to this the GPU is fast enough. Above it the CPU is measured too and the faster one stays: weak phone GPUs and
// software rendering lose against it.
const GPU_FINE_MS = 30;

// `model`: the downloaded model file as Uint8Array. `canvas`: where MediaPipe opens its WebGL context.
const TASKS = {
  face: (delegate, model, canvas) => FaceLandmarker.createFromOptions(FILESET, {
    canvas,
    baseOptions: { modelAssetBuffer: model, delegate },
    runningMode: 'VIDEO',
    numFaces: 2,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  }),
  mask: (delegate, model, canvas) => ImageSegmenter.createFromOptions(FILESET, {
    canvas,
    baseOptions: { modelAssetBuffer: model, delegate },
    runningMode: 'VIDEO',
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  }),
};

// The GPU compiles its programs during the first real detection, which can take seconds. The landmark model only runs
// when a face is found, so the warm-up picture is a simple drawn face. If it is not recognised nothing is lost.
function warmupPicture() {
  const S = 256, c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(S, S) : Object.assign(document.createElement('canvas'), { width: S, height: S });
  const g = c.getContext('2d');
  const oval = (x, y, rx, ry, color) => { g.fillStyle = color; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, 7); g.fill(); };
  g.fillStyle = '#a9b8b3'; g.fillRect(0, 0, S, S);
  oval(128, 118, 62, 78, '#4a2f22');
  g.fillStyle = '#c08a6a'; g.fillRect(104, 180, 48, 50);
  const skin = g.createRadialGradient(128, 118, 10, 128, 125, 75);
  skin.addColorStop(0, '#efc4a4'); skin.addColorStop(1, '#c08a6a');
  oval(128, 130, 52, 68, skin);
  for (const s of [-1, 1]) {
    oval(128 + s * 21, 113, 15, 9, 'rgba(90,51,36,0.35)');
    oval(128 + s * 21, 115, 10, 5, '#f4f1ec'); oval(128 + s * 21, 115, 4.5, 4.8, '#3b2618');
    g.strokeStyle = '#4a2f22'; g.lineWidth = 4; g.beginPath(); g.ellipse(128 + s * 21, 108, 14, 8, 0, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    oval(128 + s * 5, 145, 3, 2, '#5a2f22');
  }
  oval(128, 147, 11, 3, 'rgba(74,38,26,0.45)');
  oval(128, 165, 17, 5, '#b85a55');
  return c;
}

// Computers without a usable graphics card emulate WebGL. Compiling the models for that takes many seconds.
function gpuName() {
  try {
    const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const gl = c.getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch { return ''; }
}
const EMULATED = /swiftshader|llvmpipe|softpipe|basic render|software/i;

// One frame of the event loop: detections for the running filter get their turn while the next model is prepared.
const breathe = () => new Promise((r) => setTimeout(r));
const MAX_GPU_LOSSES = 2;
// Some phone GPUs calculate wrongly without any error: the detector runs and never finds a face. The drawn face shows
// that at the start. In case it does not, the CPU looks at the same camera pictures for a while when nobody is found.
const EMPTY_BEFORE_DOUBT = 25;
const DOUBT_PICTURES = 20;

export class VisionCore {
  // onBuild(true | false): a model is being prepared, which may take many seconds.
  constructor({ onBuild = () => {} } = {}) {
    this.onBuild = onBuild;
    this.tasks = {};
    this.models = {};
    this.delegate = {};
    this.lost = {};        // the browser dropped this task's WebGL context
    this.losses = 0;
    this.making = Promise.resolve();
    this.lastTs = 0;
    this.prevMask = null;
    this.closed = false;
    this.notes = [];       // what was measured and decided, for the log and the error reports
    this.empty = 0;        // GPU detections in a row without a face
    this.doubt = null;     // {task, left}: the CPU detector looking at the same pictures
    this.doubted = false;
  }

  async load(needs, delegate = 'GPU', models = {}) {
    Object.assign(this.models, models);
    if (delegate === 'GPU' && (this.software ??= this.#emulated())) delegate = 'CPU';
    for (const kind of ['face', 'mask']) {
      if (needs[kind] && !this.tasks[kind]) await this.#create(kind, delegate);
    }
  }

  #emulated() {
    const name = gpuName();
    this.notes.push(`graphics: ${name || 'none'}`);
    return EMULATED.test(name);
  }

  // The MediaPipe loader hands its module over in a global variable, so only one task may be made at a time.
  #make(kind, delegate) {
    const job = this.making.catch(() => {}).then(async () => {
      const canvas = typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
      const task = await TASKS[kind](delegate, this.models[kind], canvas);
      // A detector without its context finds nothing and says nothing.
      canvas.addEventListener('webglcontextlost', () => { if (this.tasks[kind] === task) this.lost[kind] = true; });
      return task;
    });
    this.making = job;
    return job;
  }

  async #create(kind, delegate) {
    this.onBuild(true);
    try {
      let task;
      try {
        task = await this.#make(kind, delegate);
      } catch (e) {
        if (delegate !== 'GPU') throw e;
        delegate = 'CPU';
        task = await this.#make(kind, 'CPU');
      }
      if (this.closed) { task.close(); throw new Error('vision closed'); }
      this.tasks[kind] = task;
      this.lost[kind] = false;
      this.delegate[kind] = delegate;
      const first = await this.#warmUp(kind);
      this.notes.push(`${kind} on ${this.delegate[kind]}: ${Math.round(first.ms)} ms${kind === 'face' ? `, test face ${first.seen ? 'found' : 'NOT found'}` : ''}`);
      const blind = kind === 'face' && !first.seen;
      if (delegate === 'GPU' && this.delegate[kind] === 'GPU' && (blind || first.ms > GPU_FINE_MS)) await this.#tryCpu(kind, first);
      if (kind === 'mask') this.prevMask = null;
    } finally { this.onBuild(false); }
  }

  // Milliseconds per detection once everything is compiled.
  async #warmUp(kind) {
    this.warm ??= warmupPicture();
    const ms = [];
    let seen = false;
    for (let i = 0; i < 5; i++) {
      const r = await this.run(this.warm, { [kind]: true }, true);
      ms.push(r.ms[kind]);
      seen ||= !!r.faces?.length;
      await breathe();
    }
    return { ms: Math.min(...ms.slice(2)), seen };
  }

  async #tryCpu(kind, onGpu) {
    const gpu = this.tasks[kind];
    let cpu = null;
    try {
      cpu = await this.#make(kind, 'CPU');
      this.tasks[kind] = cpu;
      this.delegate[kind] = 'CPU';
      const onCpu = await this.#warmUp(kind);
      // Finding the face counts more than speed.
      const better = kind === 'face' && onCpu.seen !== onGpu.seen ? onCpu.seen : onCpu.ms < onGpu.ms;
      this.notes.push(`${kind} on CPU: ${Math.round(onCpu.ms)} ms${kind === 'face' ? `, test face ${onCpu.seen ? 'found' : 'NOT found'}` : ''} -> ${better ? 'CPU' : 'GPU'}`);
      if (better) { gpu.close(); return; }
    } catch { /* stay on the GPU */ }
    try { cpu?.close(); } catch { /* already gone */ }
    this.tasks[kind] = gpu;
    this.delegate[kind] = 'GPU';
  }

  async #rebuild(kind, delegate) {
    const old = this.tasks[kind];
    this.tasks[kind] = null;
    try { old?.close(); } catch { /* a broken GPU task may not close cleanly */ }
    await this.#create(kind, delegate);
  }

  async #doubtGpu(image, ts, found) {
    if (found) { this.empty = 0; this.#endDoubt(); return null; }
    if (this.doubted) return null;
    if (!this.doubt) {
      if (++this.empty < EMPTY_BEFORE_DOUBT) return null;
      this.onBuild(true);
      try { this.doubt = { task: await this.#make('face', 'CPU'), left: DOUBT_PICTURES }; } catch { this.doubted = true; } finally { this.onBuild(false); }
      if (this.closed) this.#endDoubt();
      return null; // `image` is old by now
    }
    const faces = this.#face(image, ts, this.doubt.task);
    if (faces.length) {
      const gpu = this.tasks.face;
      this.tasks.face = this.doubt.task;
      this.delegate.face = 'CPU';
      this.doubt = null;
      this.doubted = true;
      try { gpu.close(); } catch { /* broken anyway */ }
      this.notes.push('GPU found nobody, CPU did in the same picture -> CPU');
      return faces;
    }
    if (--this.doubt.left <= 0) this.#endDoubt();
    return null;
  }

  // Nobody there for both of them, or the GPU is fine.
  #endDoubt() {
    if (!this.doubt) return;
    try { this.doubt.task.close(); } catch { /* already gone */ }
    this.doubt = null;
    this.doubted = true;
  }

  async run(image, needs, test = false) {
    const ts = this.lastTs = Math.max(this.lastTs + 1, Math.round(performance.now()));
    const out = { faces: null, mask: null, ms: {} };
    for (const kind of ['face', 'mask']) {
      if (!needs[kind] || !this.tasks[kind]) continue;
      const step = () => { out[kind === 'face' ? 'faces' : 'mask'] = kind === 'face' ? this.#face(image, ts) : this.#mask(image, ts); };
      const t0 = performance.now();
      try {
        if (this.lost[kind]) throw new Error('detector context lost');
        step();
        if (kind === 'face' && !test && this.delegate.face === 'GPU') out.faces = await this.#doubtGpu(image, ts, out.faces.length > 0) ?? out.faces;
      } catch (e) {
        const lost = this.lost[kind];
        if (!lost && this.delegate[kind] !== 'GPU') throw e;
        // Phones drop contexts when the app was in the background: then the GPU is fine again afterwards.
        await this.#rebuild(kind, lost && this.delegate[kind] === 'GPU' && ++this.losses <= MAX_GPU_LOSSES ? 'GPU' : 'CPU');
        break; // `image` is old by now: no result this time
      }
      out.ms[kind] = performance.now() - t0;
    }
    out.delegate = { ...this.delegate };
    if (!test && this.notes.length) out.notes = this.notes.splice(0);
    return out;
  }

  #face(image, ts, task = this.tasks.face) {
    const r = task.detectForVideo(image, ts);
    return r.faceLandmarks.map((lm, f) => {
      const points = new Float32Array(478 * 3);
      for (let i = 0; i < lm.length && i < 478; i++) {
        points[i * 3] = lm[i].x; points[i * 3 + 1] = lm[i].y; points[i * 3 + 2] = lm[i].z;
      }
      const blend = new Float32Array(52);
      for (const c of r.faceBlendshapes[f]?.categories ?? []) if (c.index < 52) blend[c.index] = c.score;
      const m = r.facialTransformationMatrixes[f]?.data;
      return { points, blend, matrix: m ? Float32Array.from(m) : null };
    });
  }

  #mask(image, ts) {
    let out = null;
    this.tasks.mask.segmentForVideo(image, ts, (r) => {
      const m = r.confidenceMasks[0];
      const src = m.getAsFloat32Array();
      const n = src.length;
      let prev = this.prevMask;
      if (!prev || prev.length !== n) prev = this.prevMask = Float32Array.from(src);
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        // Small changes are flicker and get averaged, big changes are motion and pass through.
        const d = src[i] - prev[i];
        const k = 0.35 + 1.3 * (d < 0 ? -d : d);
        prev[i] += d * (k > 1 ? 1 : k);
        data[i] = prev[i] * 255 + 0.5;
      }
      out = { w: m.width, h: m.height, data };
    });
    return out;
  }

  close() {
    this.closed = true;
    this.#endDoubt();
    for (const t of Object.values(this.tasks)) { try { t?.close(); } catch { /* already gone */ } }
    this.tasks = {};
    this.models = {};
  }
}
