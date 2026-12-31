// Page side of the detectors: lazy loading, one detection in flight, worker first, page thread as fallback.
// The files are downloaded here, outside the worker: a slow connection must not hold up the detections of the filter that
// is still running, and only a download that has really stopped counts as failed.
const STALL_MS = 40000;          // no byte for this long
const BUILD_TIMEOUT_MS = 90000;  // compiling and warming up a model that is already here
const RUN_TIMEOUT_MS = 6000;

const VENDOR = '../vendor/mediapipe/';
const MODELS = { face: `${VENDOR}face_landmarker.task`, mask: `${VENDOR}selfie_segmenter.tflite` };
// Fetched ahead into the browser's cache. The loader requests them itself, but reports neither progress nor a clean error.
const RUNTIME = ['./vision-core.js', './vision-worker.js', `${VENDOR}vision_bundle.mjs`, `${VENDOR}vision_wasm_internal.js`, `${VENDOR}vision_wasm_internal.wasm`];

export async function download(url, { signal, stallMs = STALL_MS, keep = true } = {}) {
  const abort = new AbortController(), stop = () => abort.abort(signal.reason);
  let timer = 0;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(new Error(`download stalled: ${url}`)), stallMs); };
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop);
  try {
    alive();
    const r = await fetch(url, { signal: abort.signal });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const parts = [], reader = r.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      size += value.length;
      if (keep) parts.push(value);
    }
    if (!keep) return null;
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return all;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

export class Vision {
  constructor() {
    this.worker = null;
    this.core = null;
    this.loaded = { face: false, mask: false };
    this.pending = new Map();
    this.nextId = 1;
    this.busy = false;
    this.closed = false;
    this.delegate = {};
    this.loading = Promise.resolve();
    this.forceCpu = false;
    this.loads = 0;
    this.files = {};      // running and finished downloads
    this.models = {};     // the model files, kept for a restart
    this.abort = new AbortController();
    this.building = 0;    // the worker prepares a model, detections have to wait
    this.builtAt = -Infinity;
  }

  // Nothing is being loaded: what is missing now stays missing without a restart.
  get idle() { return !this.loads && !this.closed; }

  has(needs) { return (!needs.face || this.loaded.face) && (!needs.mask || this.loaded.mask); }

  // Downloads run side by side, so that a later choice does not wait for the model of an earlier one. Building is
  // serialised. A failure does not block a later retry.
  async load(needs) {
    if (this.closed) throw new Error('vision closed');
    const kinds = ['face', 'mask'].filter((k) => needs[k]);
    this.loads++;
    try {
      if (!this.has(needs)) await Promise.all([this.#file('runtime', () => Promise.all(RUNTIME.map((f) => this.#get(f, false)))),
        ...kinds.map((k) => this.#file(k, async () => { this.models[k] = await this.#get(MODELS[k]); }))]);
      const job = this.loading.catch(() => {}).then(() => this.#build(needs));
      this.loading = job;
      return await job;
    } finally { this.loads--; }
  }

  #get(file, keep = true) { return download(new URL(file, import.meta.url), { signal: this.abort.signal, keep }); }

  #file(name, start) { return (this.files[name] ??= start().catch((e) => { delete this.files[name]; throw e; })); }

  async #build(needs) {
    if (this.closed) throw new Error('vision closed');
    if (this.has(needs)) return;
    // If the worker dies here, the filter that is still running loses its detector too: `had` brings that back as well.
    const had = { ...this.loaded };
    const all = { face: !!needs.face || had.face, mask: !!needs.mask || had.mask };
    const canWork = !this.core && typeof Worker === 'function' && typeof OffscreenCanvas === 'function';
    let result = null;
    for (let attempt = 0; canWork && attempt < 2 && !result; attempt++) {
      const want = { face: all.face && !this.loaded.face, mask: all.mask && !this.loaded.mask };
      const models = {};
      for (const k of ['face', 'mask']) if (want[k]) models[k] = this.models[k];
      try {
        if (!this.worker) this.#startWorker();
        // The second try is for a worker that hung or crashed: the CPU is the safer choice then.
        result = await this.#call({ op: 'load', needs: want, delegate: this.forceCpu || attempt ? 'CPU' : 'GPU', models }, [], BUILD_TIMEOUT_MS);
      } catch (e) {
        if (this.closed) throw e;
        if (e.reported && this.has(had) && (had.face || had.mask)) throw e; // alive, it only could not do this one
        this.#stopWorker(e);
        if (e.reported) break; // a new worker would say the same
      }
    }
    if (!result) {
      const { VisionCore } = await import('./vision-core.js');
      if (this.closed) throw new Error('vision closed');
      const core = this.core ?? new VisionCore();
      try { await core.load(all, this.forceCpu ? 'CPU' : 'GPU', this.models); } catch (e) { if (!this.core) core.close(); throw e; }
      this.core = core;
      result = { delegate: { ...this.core.delegate } };
    }
    if (this.closed) { this.core?.close(); throw new Error('vision closed'); }
    this.delegate = result.delegate;
    this.loaded = all;
  }

  #startWorker() {
    const w = this.worker = new Worker(new URL('./vision-worker.js', import.meta.url));
    this.building = 0;
    w.onmessage = ({ data }) => {
      if (w !== this.worker) return;
      if (data.building !== undefined) {
        this.building += data.building ? 1 : -1;
        this.builtAt = performance.now();
        return;
      }
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) p.reject(Object.assign(new Error(data.error), { reported: true })); else p.resolve(data.result);
    };
    w.onerror = (e) => { e.preventDefault?.(); if (w === this.worker) this.#stopWorker(new Error(e.message || 'vision worker failed')); };
  }

  #stopWorker(reason) {
    this.worker?.terminate();
    this.worker = null;
    this.building = 0;
    this.loaded = { face: false, mask: false };
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(reason); }
    this.pending.clear();
  }

  #call(msg, transfer, timeout) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++, p = { resolve, reject, timer: 0 }, sent = performance.now();
      // A detection only counts as hung if the worker had the time for it. `sent` bounds a rebuild that never ends.
      const check = () => {
        const now = performance.now(), wait = this.building ? timeout : this.builtAt + timeout - now;
        if (msg.op === 'run' && wait > 0 && now - sent < BUILD_TIMEOUT_MS) { p.timer = setTimeout(check, Math.min(wait, timeout)); return; }
        this.#stopWorker(new Error(`vision ${msg.op} timed out`));
      };
      p.timer = setTimeout(check, timeout);
      this.pending.set(id, p);
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  // `canvas` is a small canvas holding the frame. Resolves to the raw result, or null if a detection is still running.
  async run(canvas, needs) {
    if (this.busy || this.closed) return null;
    this.busy = true;
    try {
      let result;
      if (this.worker) {
        const bitmap = canvas.transferToImageBitmap ? canvas.transferToImageBitmap() : await createImageBitmap(canvas);
        if (!this.worker) { bitmap.close(); throw new Error('vision closed'); }
        result = await this.#call({ op: 'run', bitmap, needs }, [bitmap], RUN_TIMEOUT_MS);
      } else if (this.core) {
        result = await this.core.run(canvas, needs);
      } else {
        throw new Error('vision not loaded');
      }
      this.delegate = result.delegate;
      return result;
    } finally {
      this.busy = false;
    }
  }

  // After a failed or hung detection: one clean restart on the CPU, with what the running filter needs.
  async restartOnCpu(needs = this.loaded) {
    needs = { ...needs };
    this.#stopWorker(new Error('vision restarting'));
    this.core?.close();
    this.core = null;
    this.forceCpu = true;
    await this.load(needs);
  }

  close() {
    this.closed = true;
    this.abort.abort(new Error('vision closed'));
    this.#stopWorker(new Error('vision closed'));
    this.core?.close();
    this.core = null;
    this.models = {};
  }
}
