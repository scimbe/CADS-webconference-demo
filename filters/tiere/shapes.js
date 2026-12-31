// Shapes for the animal filters. Head space: x right, y DOWN, z towards the camera.
const { sin, cos, PI, hypot, sqrt, min, max } = Math;
const TAU = PI * 2;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Smooth curve through [[t, value], ...].
export function curve(points) {
  return (t) => {
    let i = 0;
    while (i < points.length - 2 && t > points[i + 1][0]) i++;
    const [t0, a] = points[i], [t1, b] = points[i + 1], k = max(0, min(1, (t - t0) / (t1 - t0)));
    const before = points[i - 1], after = points[i + 2], d = t1 - t0;
    const m0 = before ? (b - before[1]) / (t1 - before[0]) * d : b - a, m1 = after ? (after[1] - a) / (after[0] - t0) * d : b - a;
    return a + k * (m0 + k * (3 * (b - a) - 2 * m0 - m1 + k * (2 * (a - b) + m0 + m1)));
  };
}

// Surface at(u, v), u running around a closed cross-section. With `fur` it is repeated in thin shells, inner to outer, each
// with its own row of a fur atlas (see fur.js): soft, hairy edges for one draw call.
// fur: {rows, use: [row, ...], length, lean (towards larger v), lengthAt(u, v)}
export function surface(at, nu, nv, fur = null, closed = true) {
  const P = [], N = [], T = [], w = nu + 1;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(at(closed && i === nu ? 0 : i / nu, j / nv));
  const get = (i, j) => P[j * w + i];
  let volume = 0;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const du = closed ? sub(get((i + 1) % nu, j), get((i - 1 + nu) % nu, j)) : sub(get(min(nu, i + 1), j), get(max(0, i - 1), j));
    const dv = sub(get(i, min(nv, j + 1)), get(i, max(0, j - 1)));
    const n = cross(du, dv);
    N.push(n); T.push(unit(dv));
    volume += dot(n, sub(get(i, j), P[(P.length >> 1)]));
  }
  // At a pole the cross-section shrinks to a point: take the normal from the next row.
  for (let i = 0; i <= nu; i++) for (const [j, k] of [[0, 1], [nv, nv - 1]]) if (hypot(...N[j * w + i]) < hypot(...N[k * w + i]) * 0.05) N[j * w + i] = N[k * w + i];
  const flip = volume < 0 ? -1 : 1;
  const out = { positions: [], normals: [], uvs: [], indices: [] };
  const { rows = 1, use = [0], length = 0, lean = 0, lengthAt = () => 1 } = fur ?? {};
  for (const row of use) {
    const h = rows > 1 ? row / (rows - 1) : 0, base = out.positions.length / 3;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const k = j * w + i, u = i / nu, v = j / nv, n = unit(N[k]).map((x) => x * flip), l = length * h * lengthAt(u, v), s = lean * length * h * h;
      out.positions.push(P[k][0] + n[0] * l + T[k][0] * s, P[k][1] + n[1] * l + T[k][1] * s, P[k][2] + n[2] * l + T[k][2] * s);
      out.normals.push(...n);
      out.uvs.push(u, (row + 0.02 + v * 0.96) / rows);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = base + j * w + i, b = a + w; out.indices.push(a, b, a + 1, a + 1, b, b + 1); }
  }
  return out;
}

// Ears, tongues, leaves: a bent, cupped blade along a centre line.
// spine: length and bend(t) = [angle to the side, angle to the front]; width(t), thick(t) half sizes; cup bends the rims forward.
// Texture: u 0..0.5 is the front (right to left), 0.5..1 the back; v runs from the base to the tip, denser near the tip.
export function blade({ length, bend = () => [0, 0], width, thick = () => 0.03, cup = 0, nu = 24, nv = 16 }, fur) {
  const M = 48, line = [[0, 0, 0]], dir = [];
  for (let i = 0; i <= M; i++) {
    const [a, b] = bend(i / M), d = [sin(a) * cos(b), -cos(a) * cos(b), sin(b)];
    dir.push([a, d]);
    if (i < M) line.push(line[i].map((v, k) => v + d[k] * length / M));
  }
  return surface((u, v) => {
    const t = sin(v * PI / 2), x = t * M, i = min(M - 1, Math.floor(x)), f = x - i, p = line[i].map((q, k) => q + (line[i + 1][k] - q) * f);
    const [a, T] = dir[min(M, Math.round(x))], S = [cos(a), sin(a), 0], F = cross(T, S), q = u * TAU, w = max(0.0008, width(t)), c = cos(q);
    const z = thick(t) * sin(q) + cup * w * c * c;
    return [0, 1, 2].map((k) => p[k] + S[k] * w * c + F[k] * z);
  }, nu, nv, fur);
}

export const roundTip = (t, part = 0.3) => (t > 1 - part ? sqrt(max(0, 1 - ((t - 1 + part) / part) ** 2)) : 1);

// u = 0.25 is the front, v runs from top to bottom.
export const ellipsoid = ([rx, ry, rz], fur, nu = 24, nv = 14, shape = (p) => p) => surface((u, v) => {
  const a = u * TAU, b = 0.002 + v * (PI - 0.004);
  return shape([rx * cos(a) * sin(b), -ry * cos(b), rz * sin(a) * sin(b)]);
}, nu, nv, fur);

// An animal's nose: wide on top, narrow below.
export const snout = (rx, ry, rz) => ellipsoid([rx, ry, rz], null, 28, 18, ([x, y, z]) => {
  const t = y / ry;
  return [x * (1 - 0.42 * max(-0.4, t)) * (1 + 0.12 * (1 - t * t)), y - 0.18 * ry * (x / rx) ** 2, z];
});

// Cap over the hair: an ellipsoid open below. brim(a) is the height (y) of its edge, a = angle around the head, PI/2 = front.
export function cap({ centre: [cx, cy, cz], radius: [rx, ry, rz], brim, nu = 40, nv = 18 }, fur) {
  return surface((u, v) => {
    const a = u * TAU, end = Math.acos(max(-0.95, min(0.95, (cy - brim(a)) / ry)));
    const k = min(1, v / 0.88), curl = max(0, (v - 0.88) / 0.12), b = 0.004 + (end - 0.004) * k;
    const s = sin(b) ** 0.86 * (1 - 0.1 * curl); // a little rounder than an ellipsoid, the rim turned in
    return [cx + rx * cos(a) * s, cy - ry * cos(b) + 0.02 * sin(curl * PI), cz + rz * sin(a) * s];
  }, nu, nv, fur);
}

// Part of a ring around the head with a height that changes along it (crowns). v runs along the ring from left to right;
// u 0..0.5 is the outer side from the bottom to the top edge, 0.5..1 the inner side from the top to the bottom.
export function band({ rx, rz, arc = PI, height, thick = 0.012, flare = 0, nv = 160 }) {
  return surface((u, v) => {
    const a = (v - 0.5) * arc, up = u < 0.5 ? u * 2 : 2 - u * 2, r = thick * (u < 0.5 ? 1 : -1) * sin(up * PI) ** 0.5, y = height(v) * up, k = 1 + flare * y;
    return [sin(a) * (rx * k + r), -y, cos(a) * (rz * k + r)];
  }, 12, nv);
}

// Flat facets for gems and ice. The shape has to be convex around its middle.
export function facets(g) {
  const o = { positions: [], normals: [], uvs: [], indices: [] }, c = [0, 0, 0], n = g.positions.length / 3;
  for (let i = 0; i < n * 3; i++) c[i % 3] += g.positions[i] / n;
  for (let i = 0; i < g.indices.length; i += 3) {
    const p = [0, 1, 2].map((k) => g.indices[i + k]).map((k) => g.positions.slice(k * 3, k * 3 + 3));
    let q = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    if (hypot(...q) < 1e-9) continue;
    q = unit(q);
    if (dot(q, sub(p[0], c)) < 0) q = q.map((x) => -x);
    for (const x of p) { o.indices.push(o.positions.length / 3); o.positions.push(...x); o.normals.push(...q); o.uvs.push(0.5, 0.5); }
  }
  return o;
}

// Three strands plaited along a path. path(t) gives {p, side, out}: position, width direction, direction to the viewer.
export function plait(geo, path, { turns, width, depth, strand, taper = () => 1, points = 96, sides = 8 }) {
  return geo.merge(...[0, 1, 2].map((k) => {
    const line = [];
    for (let i = 0; i <= points; i++) {
      const t = i / points, a = t * turns * TAU + k * TAU / 3, { p, side, out } = path(t), s = taper(t), x = width * s * sin(a), z = depth * s * sin(2 * a);
      line.push([0, 1, 2].map((d) => p[d] + side[d] * x + out[d] * z));
    }
    return geo.tube(line, (t) => strand * taper(t), sides);
  }));
}
