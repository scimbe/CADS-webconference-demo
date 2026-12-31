// Turns raw detections into steady faces: identity, One-Euro smoothing, prediction, head pose, anchors, expressions.
import { CANONICAL, LOOPS } from './face-topology.js';

const N = 478;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export const BLEND_NAMES = [
  '_neutral', 'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff',
  'cheekSquintLeft', 'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight',
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight',
  'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight',
  'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel', 'mouthLeft',
  'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight',
  'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight',
];
const BI = Object.fromEntries(BLEND_NAMES.map((n, i) => [n, i]));

// Points that hardly move with expressions: forehead, temples, nose bridge, eye corners, upper cheeks.
const RIGID = [10, 151, 9, 8, 168, 6, 197, 195, 67, 297, 103, 332, 54, 284, 21, 251, 162, 389, 127, 356, 234, 454, 33, 263, 133, 362, 93, 323, 50, 280, 2, 98, 327];

// 4xN pseudo inverse of the canonical rigid points, so the head fit is one small matrix product per frame.
const PINV = (() => {
  const rows = RIGID.map((i) => [CANONICAL[i * 3], CANONICAL[i * 3 + 1], CANONICAL[i * 3 + 2], 1]);
  const m = Array.from({ length: 4 }, (_, a) => [...Array.from({ length: 4 }, (_, b) => rows.reduce((s, r) => s + r[a] * r[b], 0)),
    ...[0, 1, 2, 3].map((b) => (a === b ? 1 : 0))]);
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    const d = m[c][c];
    m[c] = m[c].map((v) => v / d);
    for (let r = 0; r < 4; r++) if (r !== c) { const k = m[r][c]; m[r] = m[r].map((v, i) => v - k * m[c][i]); }
  }
  return [0, 1, 2, 3].map((a) => rows.map((r) => r.reduce((s, v, b) => s + m[a][4 + b] * v, 0)));
})();

// Neutral-corrected value 0..1: `lo` is the dead zone above this person's own neutral face, `hi` the full expression.
const EXPR = {
  smile: { raw: (b) => (b[BI.mouthSmileLeft] + b[BI.mouthSmileRight]) / 2, lo: 0.12, hi: 0.6 },
  browUp: { raw: (b) => Math.max(b[BI.browInnerUp], (b[BI.browOuterUpLeft] + b[BI.browOuterUpRight]) / 2), lo: 0.14, hi: 0.55 },
  browDown: { raw: (b) => (b[BI.browDownLeft] + b[BI.browDownRight]) / 2, lo: 0.12, hi: 0.5 },
  pucker: { raw: (b) => b[BI.mouthPucker], lo: 0.25, hi: 0.8 },
  cheekPuff: { raw: (b) => b[BI.cheekPuff], lo: 0.08, hi: 0.4 },
  // The model names sides from the person's view: its Right eye is on the left of the unmirrored image.
  blinkL: { raw: (b) => b[BI.eyeBlinkRight], lo: 0.22, hi: 0.55 },
  blinkR: { raw: (b) => b[BI.eyeBlinkLeft], lo: 0.22, hi: 0.55 },
};
const TRIGGER_ON = 0.5;
const TRIGGER_OFF = 0.3;

const ANCHORS = {
  forehead: 151, hairline: 10, browL: 105, browR: 334, noseBridge: 168, noseTip: 4, noseBase: 2,
  cheekL: 50, cheekR: 280, templeL: 234, templeR: 454, mouthL: 61, mouthR: 291, mouthTop: 0, mouthBottom: 17,
  lipTop: 13, lipBottom: 14, chin: 152, jawL: 172, jawR: 397,
};

export class Face {
  constructor(id, slot) {
    this.id = id;
    this.slot = slot;
    this.presence = 0;      // 0..1, eases in when found and out when lost
    this.points = new Float32Array(N * 3);
    this.blendshapes = new Float32Array(52);
    this.matrix = null;     // MediaPipe facial transformation matrix (4x4, column major), or null
    this.expr = { mouthOpen: 0, blink: 0 };
    this.trigger = {};
    for (const k of Object.keys(EXPR)) this.expr[k] = 0;
    for (const k of Object.keys(this.expr)) this.trigger[k] = { active: false, justOn: false, justOff: false, heldFor: 0 };
    this.age = 0;           // seconds since found
    this.head = new Float32Array(16); // head space -> image pixels, column major
    this.push = 0; this.hiddenBy = null; // set by order.js when two heads are in the picture
    this.size = 1; this.roll = 0; this.yaw = 0; this.pitch = 0;
    this._neutral = {};
    this._anchors = {};
    // Tracker state in units of the frame width, so a resolution change does not disturb it.
    this._s = new Float32Array(N * 3);
    this._d = new Float32Array(N * 3);
    this._vx = 0; this._vy = 0; this._cx = 0; this._cy = 0; this._unit = 0.2;
    this._t = 0; this._seen = 0; this._fresh = true;
  }

  p(i) { return { x: this.points[i * 3], y: this.points[i * 3 + 1], z: this.points[i * 3 + 2] }; }

  mean(ids) {
    let x = 0, y = 0, z = 0;
    for (const i of ids) { x += this.points[i * 3]; y += this.points[i * 3 + 1]; z += this.points[i * 3 + 2]; }
    return { x: x / ids.length, y: y / ids.length, z: z / ids.length };
  }

  // Named image positions, computed on first use in a frame.
  get anchor() {
    const self = this;
    return this._anchorProxy ??= new Proxy({}, {
      get(_, name) {
        const c = self._anchors;
        if (c[name]) return c[name];
        if (name === 'eyeL') return (c[name] = self.mean(LOOPS.eyeL));
        if (name === 'eyeR') return (c[name] = self.mean(LOOPS.eyeR));
        if (name === 'irisL') return (c[name] = self.p(468));
        if (name === 'irisR') return (c[name] = self.p(473));
        if (name === 'mouth') return (c[name] = self.mean([13, 14, 61, 291]));
        if (name === 'center') return (c[name] = self.at(0, 0.05, 0.3));
        if (name === 'crown') return (c[name] = self.at(0, -0.8, 0.05));
        if (name in ANCHORS) return (c[name] = self.p(ANCHORS[name]));
        if (typeof name === 'string') throw new Error(`unknown face anchor "${name}"`);
        return undefined;
      },
    });
  }

  // Head space point -> image pixels. The point moves and turns with the head.
  at(x, y, z = 0) {
    const m = this.head;
    return {
      x: m[0] * x + m[4] * y + m[8] * z + m[12],
      y: m[1] * x + m[5] * y + m[9] * z + m[13],
      z: m[2] * x + m[6] * y + m[10] * z + m[14],
    };
  }

  // Draws in a flat plane that is fixed to the head at (x, y, z) and foreshortens with it. One unit = face width.
  local(ctx, x, y, z, draw) {
    const o = this.at(x, y, z);
    const m = this.head;
    ctx.save();
    ctx.transform(m[0], m[1], m[4], m[5], o.x, o.y);
    try { draw(ctx); } finally { ctx.restore(); }
  }

  path(ctx, ids, close = true) {
    ctx.beginPath();
    ids.forEach((i, k) => ctx[k ? 'lineTo' : 'moveTo'](this.points[i * 3], this.points[i * 3 + 1]));
    if (close) ctx.closePath();
  }

  blend(name) {
    if (!(name in BI)) throw new Error(`unknown blendshape "${name}"`);
    return this.blendshapes[BI[name]];
  }

  _fitHead() {
    const a = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const row = PINV[c];
      for (let k = 0; k < RIGID.length; k++) {
        const i = RIGID[k] * 3;
        for (let d = 0; d < 3; d++) a[c * 3 + d] += row[k] * this.points[i + d];
      }
    }
    const sx = Math.hypot(a[0], a[1], a[2]) || 1;
    const X = [a[0] / sx, a[1] / sx, a[2] / sx];
    const dot = a[3] * X[0] + a[4] * X[1] + a[5] * X[2];
    let Y = [a[3] - dot * X[0], a[4] - dot * X[1], a[5] - dot * X[2]];
    const sy = Math.hypot(...Y) || 1;
    Y = Y.map((v) => v / sy);
    const Z = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
    const s = (sx + sy) / 2;
    this.head.set([X[0] * sx, X[1] * sx, X[2] * sx, 0, Y[0] * sy, Y[1] * sy, Y[2] * sy, 0, Z[0] * s, Z[1] * s, Z[2] * s, 0, a[9], a[10], a[11], 1]);
    this.size = s;
    this.roll = Math.atan2(X[1], X[0]);
    this.yaw = Math.atan2(Z[0], Z[2]);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, Z[1])));
    this._anchors = {};
  }

  _express(dt) {
    const b = this.blendshapes;
    for (const [k, e] of Object.entries(EXPR)) {
      const raw = e.raw(b);
      // Neutral follows downwards quickly and upwards very slowly, so a held smile does not become the new neutral.
      const n = this._neutral[k] ?? Math.min(raw, 0.3);
      this._neutral[k] = Math.min(0.35, n + (raw - n) * Math.min(1, dt * (raw < n ? 1.5 : 0.02)));
      this.expr[k] = clamp01((raw - this._neutral[k] - e.lo) / (e.hi - e.lo));
    }
    // Measured on the lips themselves: works for every face and does not depend on the blendshape model.
    const gap = Math.hypot(this.points[42] - this.points[39], this.points[43] - this.points[40], this.points[44] - this.points[41]);
    this.expr.mouthOpen = clamp01((gap / this.size - 0.05) / 0.22);
    this.expr.blink = Math.min(this.expr.blinkL, this.expr.blinkR);
    for (const [k, t] of Object.entries(this.trigger)) {
      const on = this.expr[k] > (t.active ? TRIGGER_OFF : TRIGGER_ON);
      t.justOn = on && !t.active;
      t.justOff = !on && t.active;
      t.heldFor = on ? (t.active ? t.heldFor + dt : 0) : 0;
      t.active = on;
    }
  }
}

const MIN_CUTOFF = 1.7;
const BETA = 12;
const D_CUTOFF = 4;
const HOLD_S = 0.3;     // keep a lost face this long, detections drop out for single frames
const MAX_PREDICT_S = 0.1;
const alpha = (fc, dt) => { const r = 2 * Math.PI * fc * dt; return r / (r + 1); };

export class FaceTracker {
  constructor() { this.faces = []; this.nextId = 1; }

  reset() { this.faces = []; }

  // raw: [{points (normalised), blend, matrix}], t: capture time in seconds, w/h: frame size.
  update(raw, t, w, h) {
    const ratio = h / w;
    const found = [];
    for (const r of raw) {
      let cx = 0, cy = 0;
      for (const i of RIGID) { cx += r.points[i * 3]; cy += r.points[i * 3 + 1] * ratio; }
      cx /= RIGID.length; cy /= RIGID.length;
      const a = 234 * 3, b = 454 * 3, p = r.points;
      const unit = Math.hypot(p[a] - p[b], (p[a + 1] - p[b + 1]) * ratio, p[a + 2] - p[b + 2]);
      if (!(unit > 0.01)) continue;
      if (found.some((f) => Math.hypot(f.cx - cx, f.cy - cy) < 0.4 * unit)) continue; // the same face twice
      found.push({ r, cx, cy, unit });
    }
    const pairs = [];
    for (const f of this.faces) for (const n of found) pairs.push([Math.hypot(f._cx - n.cx, f._cy - n.cy) / f._unit, f, n]);
    pairs.sort((x, y) => x[0] - y[0]);
    const usedF = new Set(), usedN = new Set();
    for (const [d, f, n] of pairs) {
      if (d > 1.3 || usedF.has(f) || usedN.has(n)) continue;
      usedF.add(f); usedN.add(n);
      this.#feed(f, n, t, ratio);
    }
    for (const n of found) {
      if (usedN.has(n)) continue;
      let slot = [0, 1].find((s) => !this.faces.some((f) => f.slot === s));
      if (slot === undefined) {
        const lost = this.faces.find((f) => !usedF.has(f));
        if (!lost) continue;
        this.faces.splice(this.faces.indexOf(lost), 1);
        slot = lost.slot;
      }
      const f = new Face(this.nextId++, slot);
      this.#feed(f, n, t, ratio);
      usedF.add(f);
      this.faces.push(f);
    }
    this.faces.sort((x, y) => x.slot - y.slot);
  }

  #feed(f, { r, cx, cy, unit }, t, ratio) {
    const dt = Math.min(0.5, Math.max(0.005, t - f._t));
    const jump = Math.hypot(cx - f._cx, cy - f._cy) / unit;
    const s = f._s, d = f._d, p = r.points;
    if (f._fresh || jump > 0.9 || t - f._t > 0.6) {
      for (let i = 0; i < N * 3; i += 3) { s[i] = p[i]; s[i + 1] = p[i + 1] * ratio; s[i + 2] = p[i + 2]; }
      d.fill(0);
      f._vx = f._vy = 0;
      f._fresh = false;
    } else {
      const ad = alpha(D_CUTOFF, dt), k = 1 / (dt * unit);
      for (let i = 0; i < N * 3; i++) {
        const x = i % 3 === 1 ? p[i] * ratio : p[i];
        const dx = x - s[i];
        d[i] += ad * (dx * k - d[i]);
        s[i] += alpha(MIN_CUTOFF + BETA * Math.abs(d[i]), dt) * dx;
      }
      const av = alpha(5, dt);
      f._vx += av * ((cx - f._cx) / dt - f._vx);
      f._vy += av * ((cy - f._cy) / dt - f._vy);
    }
    f._cx = cx; f._cy = cy; f._unit = unit; f._t = t; f._seen = t;
    f.blendshapes.set(r.blend);
    f.matrix = r.matrix;
  }

  // Positions for drawing a frame captured at `tFrame`; `now` drives fading. Returns the visible faces.
  frame(tFrame, now, dt, w) {
    for (let k = this.faces.length - 1; k >= 0; k--) {
      const f = this.faces[k];
      const lost = now - f._seen > HOLD_S;
      f.presence = clamp01(f.presence + dt * (lost ? -5 : 7));
      if (lost && f.presence === 0) { this.faces.splice(k, 1); continue; }
      f.age += dt;
      const ahead = Math.max(0, Math.min(MAX_PREDICT_S, tFrame - f._t));
      const speed = Math.hypot(f._vx, f._vy) / f._unit;
      const g = lost ? 0 : clamp01((speed - 0.15) / 0.4) * ahead * 0.9;
      const ox = f._vx * g, oy = f._vy * g;
      const s = f._s, q = f.points;
      // MediaPipe z grows away from the camera, ours towards it.
      for (let i = 0; i < N * 3; i += 3) { q[i] = (s[i] + ox) * w; q[i + 1] = (s[i + 1] + oy) * w; q[i + 2] = -s[i + 2] * w; }
      f._fitHead();
      f._express(dt);
    }
    return this.faces;
  }
}
