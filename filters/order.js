// Which of two heads is in front. The detector does not say, and size alone is wrong for a child on a parent's lap.
//   seen: where the heads overlap, the skin of the front one looks like the other half of the same face, that of the rear
//         one is covered by foreign hair or skin.
//   guess: who sits in front usually has the lower chin, and appears larger.
import { CANONICAL } from './face-topology.js';
import { makeCanvas } from './helpers.js';

const SAMPLE_MS = 250;
const SIDE = 128;          // longest side of the small copy that is read back
const NEAR = 1.6;          // distance in face widths below which hair and hats can touch
const FLIP = 0.12;         // hysteresis: a tie never makes the heads swap back and forth

// Front vertices with their mirror image on the other half of the face.
const PAIRS = (() => {
  const out = [];
  for (let i = 0; i < 468; i += 2) {
    const x = CANONICAL[i * 3], y = CANONICAL[i * 3 + 1], z = CANONICAL[i * 3 + 2];
    if (Math.abs(x) < 0.12 || Math.abs(x) > 0.46) continue;
    let best = 0, d = Infinity;
    for (let j = 0; j < 468; j++) {
      const e = Math.hypot(CANONICAL[j * 3] + x, CANONICAL[j * 3 + 1] - y, CANONICAL[j * 3 + 2] - z);
      if (e < d) { d = e; best = j; }
    }
    if (d < 0.03) out.push([i, best]);
  }
  return out;
})();

const chin = (f) => f.at(0, 0.62, 0).y;
export function guess(a, b) {
  const s = (a.size + b.size) / 2;
  return Math.max(-1, Math.min(1, 1.6 * (chin(a) - chin(b)) / s + 0.5 * Math.log(a.size / b.size)));
}

const headOf = (f) => { const c = f.at(0, -0.08, 0), k = Math.cos(f.roll), s = Math.sin(f.roll); return (x, y) => { const dx = x - c.x, dy = y - c.y; return Math.hypot((dx * k + dy * s) / (0.5 * f.size), (dy * k - dx * s) / (0.68 * f.size)) < 1; }; };

// How much the part of face `a` that lies inside head `b` looks like its own mirror image, 0..1, or null.
function visible(a, b, pixels, w, h) {
  const inside = headOf(b), P = a.points, rgb = (i) => {
    const x = Math.floor(P[i * 3] / w * pixels.width), y = Math.floor(P[i * 3 + 1] / h * pixels.height);
    return x < 0 || y < 0 || x >= pixels.width || y >= pixels.height ? -1 : (y * pixels.width + x) * 4;
  };
  let n = 0, sum = 0;
  for (const [i, j] of PAIRS) {
    if (!inside(P[i * 3], P[i * 3 + 1]) || inside(P[j * 3], P[j * 3 + 1])) continue;
    const p = rgb(i), q = rgb(j), D = pixels.data;
    if (p < 0 || q < 0) continue;
    const d = Math.hypot(D[p] - D[q], D[p + 1] - D[q + 1], D[p + 2] - D[q + 2]) / 255;
    n++; sum += Math.exp(-((d / 0.2) ** 2));
  }
  return n < 4 ? null : sum / n;
}

export class HeadOrder {
  constructor() { this.key = null; this.score = 0; this.front = null; this.next = 0; this.canvas = null; }

  // Sets face.push (pixels to move everything of that head back) and face.hiddenBy. Returns the faces, rear one first.
  update(faces, source, w, h, now) {
    for (const f of faces) { f.push = 0; f.hiddenBy = null; }
    if (faces.length < 2) { this.key = null; return faces; }
    const [a, b] = faces, key = `${a.id}/${b.id}`, fresh = key !== this.key;
    const p = a.at(0, 0, 0), q = b.at(0, 0, 0), near = Math.hypot(p.x - q.x, p.y - q.y) < NEAR * (a.size + b.size) / 2;
    if (fresh || now >= this.next || now < this.next - SAMPLE_MS) {
      this.next = now + SAMPLE_MS;
      let total = 0.35 * guess(a, b);
      if (near) {
        const k = SIDE / Math.max(w, h), c = this.canvas ??= makeCanvas(1, 1), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
        if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(source, 0, 0, cw, ch);
        const pixels = g.getImageData(0, 0, cw, ch), va = visible(a, b, pixels, w, h), vb = visible(b, a, pixels, w, h);
        if (va !== null || vb !== null) total += (va ?? 1 - vb) - (vb ?? 1 - va);
      }
      this.score = fresh ? total : this.score + (total - this.score) * 0.35;
      if (fresh || Math.abs(this.score) > FLIP) this.front = this.score >= 0 ? a.id : b.id;
      this.key = key;
    }
    const front = this.front === b.id ? b : a, rear = front === a ? b : a;
    rear.push = 2.4 * Math.max(a.size, b.size);
    if (near) rear.hiddenBy = front;
    return [rear, front];
  }
}
