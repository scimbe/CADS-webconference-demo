// Small procedural 3D shapes for ctx.gfx.geometry(). Head space axes: x right, y DOWN, z towards the camera.
const { sin, cos, PI, hypot } = Math;

function build(positions, uvs, indices, normals) {
  if (indices.some((i) => i > 65535)) throw new Error('geometry too large');
  return { positions, uvs, indices, normals: normals ?? smooth(positions, indices) };
}
function smooth(p, idx) {
  const n = new Array(p.length).fill(0);
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3];
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const j of [a, b, c]) for (let d = 0; d < 3; d++) n[j + d] += x[d];
  }
  for (let i = 0; i < n.length; i += 3) { const l = hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}
function grid(nu, nv, at, normalAt) {
  const p = [], t = [], i = [], n = [];
  for (let v = 0; v <= nv; v++) for (let u = 0; u <= nu; u++) {
    p.push(...at(u / nu, v / nv)); t.push(u / nu, v / nv);
    if (normalAt) { const q = normalAt(u / nu, v / nv), l = hypot(...q) || 1; n.push(q[0] / l, q[1] / l, q[2] / l); }
  }
  for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) { const a = v * (nu + 1) + u, b = a + nu + 1; i.push(a, b, a + 1, a + 1, b, b + 1); }
  return build(p, t, i, normalAt ? n : undefined);
}

export const sphere = (r = 1, seg = 24) => grid(seg, Math.ceil(seg / 2),
  (u, v) => { const a = u * 2 * PI, b = v * PI; return [r * cos(a) * sin(b), -r * cos(b), r * sin(a) * sin(b)]; },
  (u, v) => { const a = u * 2 * PI, b = v * PI; return [cos(a) * sin(b), -cos(b), sin(a) * sin(b)]; });

// Body of revolution around the y axis. profile: [[radius, y], ...] from top (small y) to bottom.
export function lathe(profile, seg = 28) {
  const m = profile.length - 1;
  const at = (k) => profile[Math.max(0, Math.min(m, k))];
  return grid(seg, m, (u, v) => { const [r, y] = at(Math.round(v * m)), a = u * 2 * PI; return [r * cos(a), y, r * sin(a)]; },
    (u, v) => { const k = Math.round(v * m), [r0, y0] = at(k - 1), [r1, y1] = at(k + 1), a = u * 2 * PI, nr = y1 - y0, ny = r0 - r1; return [nr * cos(a), ny, nr * sin(a)]; });
}
export const cone = (r = 1, h = 1, seg = 24) => merge(lathe([[0.0001, -h], [r * 0.5, -h / 2], [r, 0]], seg), disc(r, seg));
export const cylinder = (rTop = 1, rBottom = 1, h = 1, seg = 24) => merge(lathe([[rTop, -h], [rBottom, 0]], seg), disc(rBottom, seg), transform(disc(rTop, seg), { at: [0, -h, 0] }));
export function disc(r = 1, seg = 24) {
  const p = [0, 0, 0], t = [0.5, 0.5], i = [], n = [0, 1, 0];
  for (let k = 0; k <= seg; k++) { const a = k / seg * 2 * PI; p.push(r * cos(a), 0, r * sin(a)); t.push(0.5 + cos(a) / 2, 0.5 + sin(a) / 2); n.push(0, 1, 0); if (k) i.push(0, k, k + 1); }
  return build(p, t, i, n);
}
// Ring in the x-y plane.
export const torus = (R = 1, r = 0.2, seg = 32, sides = 12) => grid(seg, sides,
  (u, v) => { const a = u * 2 * PI, b = v * 2 * PI; return [(R + r * cos(b)) * cos(a), (R + r * cos(b)) * sin(a), r * sin(b)]; },
  (u, v) => { const a = u * 2 * PI, b = v * 2 * PI; return [cos(b) * cos(a), cos(b) * sin(a), sin(b)]; });

// Round tube through 3D points; radius is a number or a function of 0..1 along the tube.
export function tube(points, radius = 0.05, sides = 10) {
  const m = points.length - 1, rad = typeof radius === 'function' ? radius : () => radius;
  const frames = [];
  let ref = [0, 0, 1];
  for (let k = 0; k <= m; k++) {
    const a = points[Math.max(0, k - 1)], b = points[Math.min(m, k + 1)];
    const l = hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1, d = [0, 1, 2].map((i) => (b[i] - a[i]) / l);
    let dp = ref[0] * d[0] + ref[1] * d[1] + ref[2] * d[2];
    if (Math.abs(dp) > 0.98) { ref = Math.abs(d[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]; dp = ref[0] * d[0] + ref[1] * d[1] + ref[2] * d[2]; }
    const nl = [0, 1, 2].map((i) => ref[i] - dp * d[i]), q = hypot(...nl) || 1, n = nl.map((v) => v / q);
    frames.push([n, [d[1] * n[2] - d[2] * n[1], d[2] * n[0] - d[0] * n[2], d[0] * n[1] - d[1] * n[0]]]);
    ref = n;
  }
  const dir = (u, v) => { const [n, b] = frames[Math.round(v * m)], a = u * 2 * PI; return [0, 1, 2].map((i) => n[i] * cos(a) + b[i] * sin(a)); };
  return grid(sides, m, (u, v) => { const k = Math.round(v * m), r = Math.max(0.0001, rad(v)), q = dir(u, v); return [0, 1, 2].map((i) => points[k][i] + q[i] * r); }, dir);
}

// Flat outline [[x, y], ...] with thickness and a slightly rounded look. The outline must be star-shaped around its
// centre (hearts, stars, ears, leaves work).
export function extrude(outline, depth = 0.1, bevel = 0.12) {
  const n = outline.length;
  let cx = 0, cy = 0;
  for (const [x, y] of outline) { cx += x / n; cy += y / n; }
  const p = [], t = [], i = [];
  const xs = outline.map((q) => q[0]), ys = outline.map((q) => q[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
  const ring = (k, z) => outline.forEach(([x, y]) => { const X = cx + (x - cx) * k, Y = cy + (y - cy) * k; p.push(X, Y, z); t.push((X - x0) / w, (Y - y0) / h); });
  p.push(cx, cy, depth / 2); t.push((cx - x0) / w, (cy - y0) / h);
  ring(1 - bevel, depth / 2); ring(1, 0); ring(1 - bevel, -depth / 2);
  p.push(cx, cy, -depth / 2); t.push((cx - x0) / w, (cy - y0) / h);
  const last = 1 + 3 * n;
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    i.push(0, 1 + k, 1 + j, last, 1 + 2 * n + j, 1 + 2 * n + k);
    for (const o of [0, n]) i.push(1 + o + k, 1 + o + n + k, 1 + o + j, 1 + o + j, 1 + o + n + k, 1 + o + n + j);
  }
  const g = build(p, t, i);
  if (g.normals[2] < 0) g.normals = g.normals.map((v) => -v); // outline given the other way round
  return g;
}

export function transform(g, { at = [0, 0, 0], rot = [0, 0, 0], scale = 1 } = {}) {
  const s = typeof scale === 'number' ? [scale, scale, scale] : scale;
  const [cx, cy, cz] = rot.map(cos), [nx, ny, nz] = rot.map(sin);
  const R = ([x, y, z]) => [cy * cz * x + (nx * ny * cz - cx * nz) * y + (cx * ny * cz + nx * nz) * z,
    cy * nz * x + (nx * ny * nz + cx * cz) * y + (cx * ny * nz - nx * cz) * z, -ny * x + nx * cy * y + cx * cy * z];
  const positions = [], normals = [];
  for (let i = 0; i < g.positions.length; i += 3) {
    const p = R([g.positions[i] * s[0], g.positions[i + 1] * s[1], g.positions[i + 2] * s[2]]);
    positions.push(p[0] + at[0], p[1] + at[1], p[2] + at[2]);
    const n = R([g.normals[i] / s[0], g.normals[i + 1] / s[1], g.normals[i + 2] / s[2]]), l = hypot(...n) || 1;
    normals.push(n[0] / l, n[1] / l, n[2] / l);
  }
  return { positions, normals, uvs: [...g.uvs], indices: [...g.indices] };
}
export function merge(...parts) {
  const out = { positions: [], normals: [], uvs: [], indices: [] };
  for (const g of parts) {
    const base = out.positions.length / 3;
    for (const k of ['positions', 'normals', 'uvs']) for (const v of g[k]) out[k].push(v);
    for (const i of g.indices) out.indices.push(i + base);
  }
  return out;
}
