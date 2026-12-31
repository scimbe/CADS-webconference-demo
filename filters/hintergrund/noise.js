// One tileable 256 x 256 noise table, shared by the painters (CPU) and the shaders (texture u_noise), so that moving
// clouds, mist and water cost one or two texture reads instead of dozens of hashes per pixel.
// r, g: two independent cloud fields. b: billows (soft creases). a: cells, bright lines between them (water light).
const S = 256;
let table = null;

function lattice(seed, n) {
  const v = new Float32Array(n * n);
  let s = seed;
  for (let i = 0; i < v.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; v[i] = (s >>> 8) / 16777216; }
  return v;
}

function* octaves(seed, base, count, shape) {
  const out = new Float32Array(S * S);
  let amp = 1;
  for (let o = 0; o < count; o++) {
    const n = base << o, l = lattice(seed + o * 101, n), cell = S / n;
    for (let y = 0; y < S; y++) {
      const fy = y / cell, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty), r0 = (y0 % n) * n, r1 = ((y0 + 1) % n) * n;
      for (let x = 0; x < S; x++) {
        const fx = x / cell, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx), c0 = x0 % n, c1 = (x0 + 1) % n;
        const a = l[r0 + c0] + (l[r0 + c1] - l[r0 + c0]) * sx, b = l[r1 + c0] + (l[r1 + c1] - l[r1 + c0]) * sx;
        out[y * S + x] += amp * shape(a + (b - a) * sy);
      }
    }
    amp *= 0.52;
    yield;
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo);
  return out;
}

function* cells(seed, n) {
  const px = lattice(seed, n), py = lattice(seed + 7, n), out = new Float32Array(S * S), cell = S / n;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let d1 = 9, d2 = 9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const k = ((cy + j + n) % n) * n + ((cx + i + n) % n);
      const dx = cx + i + px[k] - x / cell, dy = cy + j + py[k] - y / cell, d = Math.sqrt(dx * dx + dy * dy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    out[y * S + x] = Math.max(0, 1 - (d2 - d1) * 1.7);
    if (x === 255 && y % 32 === 31) yield;
  }
  return out;
}

// In small steps, because it takes a phone a noticeable moment the first time.
export function* buildNoise() {
  if (table) return table;
  const parts = [yield* octaves(11, 4, 5, (v) => v), yield* octaves(77, 4, 5, (v) => v), yield* octaves(41, 4, 5, (v) => 1 - Math.abs(v * 2 - 1)), yield* cells(5, 7)];
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) for (let k = 0; k < 4; k++) data[i * 4 + k] = parts[k][i] * 255;
  return (table = { width: S, height: S, data });
}

export function noiseTable() { const steps = buildNoise(); while (!table) if (steps.next().done) break; return table; }

// The same lookup as texture(u_noise, vec2(x, y)) in a shader; 0..1.
export function noiseAt(x, y, channel = 0) {
  const d = (table ?? noiseTable()).data;
  x = (x - Math.floor(x)) * S; y = (y - Math.floor(y)) * S;
  const x0 = x | 0, y0 = y | 0, tx = x - x0, ty = y - y0, x1 = (x0 + 1) & 255, y1 = (y0 + 1) & 255;
  const at = (i, j) => d[((j & 255) * S + (i & 255)) * 4 + channel];
  const a = at(x0, y0), b = at(x1, y0), c = at(x0, y1), e = at(x1, y1);
  return (a + (b - a) * tx + (c + (e - c) * tx - a - (b - a) * tx) * ty) / 255;
}
