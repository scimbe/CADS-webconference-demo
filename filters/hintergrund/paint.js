// Brushes for the painted layers. Everything is drawn once per activation (and again when the phone is turned).
import { makeCanvas, makeRandom, clamp, lerp, smoothstep } from '../helpers.js';
import { noiseAt } from './noise.js';
export { makeCanvas, makeRandom, clamp, lerp, smoothstep, noiseAt };

export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const css = ([r, g, b], a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

export function sky(c, W, H, stops) {
  const g = c.createLinearGradient(0, 0, 0, H);
  for (const [at, color] of stops) g.addColorStop(at, color);
  c.fillStyle = g; c.fillRect(0, 0, W, H);
}

// Soft round light.
export function glow(c, x, y, r, color, alpha = 1, mode = 'lighter') {
  c.save();
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  for (const [at, a] of [[0, 1], [0.15, 0.72], [0.35, 0.36], [0.6, 0.11], [1, 0]]) g.addColorStop(at, css(color, a * alpha));
  c.globalCompositeOperation = mode; c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2);
  c.restore();
}

// The painters are generators: they yield now and then so that the work can be spread over several frames.
// finish() runs one to its end at once.
export const finish = (steps) => { while (!steps.next().done); };

// Remembers a function of x per half pixel. Outlines are asked for once per pixel of a column.
export function perColumn(fn, W) {
  const pad = 200, seen = new Float32Array((W + pad * 2) * 2 + 2).fill(NaN);
  return (x) => { const i = Math.round((x + pad) * 2), v = seen[i]; if (v === v && v !== undefined) return v; return (seen[i] = fn(i / 2 - pad)); };
}

// Per-pixel painting on a coarser grid: fn(x, y, out) with x, y in canvas pixels fills out = [r, g, b, a] (0..255, a 0..1).
export function* field(c, x, y, w, h, grid, fn, mode = 'source-over') {
  const gw = Math.max(2, Math.round(w / grid)), gh = Math.max(2, Math.round(h / grid)), out = [0, 0, 0, 1];
  const t = makeCanvas(gw, gh), g = t.getContext('2d'), img = g.createImageData(gw, gh), d = img.data;
  for (let j = 0, k = 0; j < gh; j++) for (let i = 0; i < gw; i++, k += 4) {
    out[3] = 1;
    fn(x + (i + 0.5) / gw * w, y + (j + 0.5) / gh * h, out);
    d[k] = out[0]; d[k + 1] = out[1]; d[k + 2] = out[2]; d[k + 3] = clamp(out[3]) * 255;
    if (i === gw - 1 && j % 12 === 11) yield;
  }
  g.putImageData(img, 0, 0);
  c.save(); c.globalCompositeOperation = mode; c.imageSmoothingQuality = 'high'; c.drawImage(t, x, y, w, h); c.restore();
  t.width = t.height = 0;
}

// Heap cloud lit from one side. bumps: [[x, y, r], ...] in canvas pixels.
export function* cumulus(c, bumps, { light, shade, sun = [0.5, -0.8], rough = 1, alpha = 1, grid = 2, flat = null, seed = 0 }) {
  const R = Math.max(...bumps.map((b) => b[2])), pad = R * 0.6;
  const x0 = Math.min(...bumps.map((b) => b[0] - b[2])) - pad, x1 = Math.max(...bumps.map((b) => b[0] + b[2])) + pad;
  const y0 = Math.min(...bumps.map((b) => b[1] - b[2])) - pad, y1 = Math.max(...bumps.map((b) => b[1] + b[2])) + pad;
  const f = 0.28 / R;
  const dens = (x, y) => {
    let s = -3;
    for (const [bx, by, r] of bumps) { const dx = (x - bx) / r, dy = (y - by) / r, q = 1 - dx * dx - dy * dy; s = q > 0 ? Math.max(s, Math.sqrt(q)) + q * 0.12 : Math.max(s, q * 1.2); }
    s += (noiseAt(x * f + seed, y * f + seed * 0.37, 2) - 0.62) * 0.75 * rough + (noiseAt(x * f * 2.7 + seed, y * f * 2.7, 0) - 0.5) * 0.4 * rough;
    if (flat !== null) s -= smoothstep(flat, flat + R * 0.5, y) * 1.6;
    return s;
  };
  yield* field(c, x0, y0, x1 - x0, y1 - y0, grid, (x, y, o) => {
    const d = dens(x, y);
    if (d < 0.02) { o[0] = light[0]; o[1] = light[1]; o[2] = light[2]; o[3] = 0; return; }
    const e = dens(x + sun[0] * R * 0.32, y + sun[1] * R * 0.32), l = clamp(0.62 + (d - e) * 0.75 - smoothstep(y0, y1, y) * 0.25);
    const m = mix(shade, light, smoothstep(0.08, 0.95, l));
    o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; o[3] = smoothstep(0.02, 0.42, d) * alpha;
  });
}

// Average of shifted copies: a blur without ctx.filter, which Safari lacks. For things close to the lens.
export function soften(canvas, r, n = 12) {
  const t = makeCanvas(canvas.width, canvas.height), g = t.getContext('2d'), c = canvas.getContext('2d');
  g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 / n;
  for (let i = 0; i < n; i++) { const a = i * 2.39996, d = r * Math.sqrt((i + 0.5) / n); g.drawImage(canvas, Math.cos(a) * d, Math.sin(a) * d); }
  c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = 'copy'; c.globalAlpha = 1; c.drawImage(t, 0, 0); c.restore();
  t.width = t.height = 0;
}

// Curved blade or leaf from its foot to its tip.
export function blade(c, x, y, tipX, tipY, width, bend) {
  const mx = (x + tipX) / 2 + bend, my = (y + tipY) / 2;
  c.beginPath(); c.moveTo(x - width / 2, y);
  c.quadraticCurveTo(mx - width * 0.35, my, tipX, tipY);
  c.quadraticCurveTo(mx + width * 0.35, my, x + width / 2, y);
  c.closePath(); c.fill();
}
