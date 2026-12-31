// Shapes, sprites and small state helpers shared by the filters of the group "mimik". All art is procedural.
export const TAU = Math.PI * 2;

// ---- outlines and geometry -----------------------------------------------------------------------------------------

export const heartOutline = (n = 44) => Array.from({ length: n }, (_, i) => {
  const t = i / n * TAU;
  return [Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16];
});
export const starOutline = (points = 5, inner = 0.52, n = 50) => Array.from({ length: n }, (_, i) => {
  const a = i / n * TAU, k = 0.5 + 0.5 * Math.cos(a * points), r = inner + (1 - inner) * k ** 1.25;
  return [Math.sin(a) * r, -Math.cos(a) * r];
});
export const ellipseOutline = (rx, ry, n = 32) => Array.from({ length: n }, (_, i) => [rx * Math.cos(i / n * TAU), ry * Math.sin(i / n * TAU)]);
// Superellipse: a rounded box for power > 2.
export const boxOutline = (rx, ry, power = 4, n = 48) => Array.from({ length: n }, (_, i) => {
  const c = Math.cos(i / n * TAU), s = Math.sin(i / n * TAU), e = 2 / power;
  return [Math.sign(c) * Math.abs(c) ** e * rx, Math.sign(s) * Math.abs(s) ** e * ry];
});

// Inflated outline, like a foil balloon. ctx.geo.extrude only bevels, which looks cut out of cardboard.
export function puff(outline, depth = 0.35, rings = 6) {
  const n = outline.length, positions = [], uvs = [], indices = [];
  const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  const cx = xs.reduce((a, b) => a + b) / n, cy = ys.reduce((a, b) => a + b) / n;
  const add = (x, y, z) => { positions.push(x, y, z); uvs.push((x - x0) / w, (y - y0) / h); };
  for (const side of [1, -1]) {
    const base = positions.length / 3;
    add(cx, cy, side * depth);
    for (let r = 1; r <= rings; r++) {
      const k = Math.sin(r / rings * Math.PI / 2), z = side * depth * Math.sqrt(Math.max(0, 1 - k ** 2.4));
      for (const [x, y] of outline) add(cx + (x - cx) * k, cy + (y - cy) * k, z);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      indices.push(base, base + 1 + i, base + 1 + j);
      for (let r = 0; r < rings - 1; r++) { const a = base + 1 + r * n, b = a + n; indices.push(a + i, b + i, a + j, a + j, b + i, b + j); }
    }
  }
  return { positions, uvs, indices, normals: normals(positions, indices, (i) => positions[i + 2]) };
}

// Piece of an upright cylinder that bulges towards the camera: visors, displays. uv 0..1 across.
export function panel(halfW, halfH, radius, z, nx = 24) {
  const positions = [], uvs = [], indices = [], nrm = [], max = Math.asin(halfW / radius);
  for (let j = 0; j <= 1; j++) for (let i = 0; i <= nx; i++) {
    const a = (i / nx * 2 - 1) * max;
    positions.push(radius * Math.sin(a), (j * 2 - 1) * halfH, z - radius + radius * Math.cos(a));
    nrm.push(Math.sin(a), 0, Math.cos(a)); uvs.push(i / nx, j);
  }
  for (let i = 0; i < nx; i++) { const a = i, b = i + nx + 1; indices.push(a, b, a + 1, a + 1, b, b + 1); }
  return { positions, uvs, indices, normals: nrm };
}
// The same outline as a closed 3D line on that cylinder, for tube().
export const onPanel = (outline, radius, z) => [...outline, outline[0], outline[1]].map(([x, y]) => [x, y, z - radius + Math.sqrt(Math.max(0, radius * radius - x * x))]);

function normals(p, idx, outward) {
  const n = new Float32Array(p.length);
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    if (z * (outward(a) + outward(b) + outward(c)) < 0) { x = -x; y = -y; z = -z; }
    for (const j of [a, b, c]) { n[j] += x; n[j + 1] += y; n[j + 2] += z; }
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return Array.from(n);
}

// ---- sprites -------------------------------------------------------------------------------------------------------

export function radial(c, x, y, r, stops) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  stops.forEach(([o, color]) => g.addColorStop(o, color));
  return g;
}
export const trace = (c, points, scale = 1) => { c.beginPath(); points.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x * scale, y * scale)); c.closePath(); };

export const glowSprite = (ctx, rgb, size = 96) => ctx.canvas(size, size, (c, w) => {
  c.fillStyle = radial(c, w / 2, w / 2, w / 2, [[0, `rgba(${rgb},0.9)`], [0.3, `rgba(${rgb},0.42)`], [0.65, `rgba(${rgb},0.1)`], [1, `rgba(${rgb},0)`]]);
  c.fillRect(0, 0, w, w);
});

// Four-pointed light glint with a soft core.
export const glintSprite = (ctx, rgb = '255,255,255', size = 128) => ctx.canvas(size, size, (c, w) => {
  const m = w / 2;
  c.fillStyle = radial(c, m, m, m * 0.6, [[0, `rgba(${rgb},0.75)`], [0.4, `rgba(${rgb},0.2)`], [1, `rgba(${rgb},0)`]]);
  c.fillRect(0, 0, w, w);
  c.translate(m, m); c.fillStyle = '#fff';
  for (const [len, k] of [[0.96, 0], [0.45, Math.PI / 4]]) {
    c.save(); c.rotate(k); c.beginPath();
    for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2; c.lineTo(Math.cos(a) * m * len, Math.sin(a) * m * len); c.quadraticCurveTo(0, 0, Math.cos(a + Math.PI / 2) * m * len, Math.sin(a + Math.PI / 2) * m * len); }
    c.fill(); c.restore();
  }
});

// Glossy inflated shape: base colour, light from the upper left, dark lower edge, highlight.
export const glossySprite = (ctx, outline, [light, base, dark], size = 128) => ctx.canvas(size, size, (c, w) => {
  const r = w * 0.44;
  c.translate(w / 2, w / 2);
  trace(c, outline, r);
  c.fillStyle = radial(c, -r * 0.35, -r * 0.45, r * 1.7, [[0, light], [0.45, base], [1, dark]]);
  c.fill(); c.save(); c.clip();
  c.lineWidth = r * 0.16; c.strokeStyle = dark; c.globalAlpha = 0.35; trace(c, outline.map(([x, y]) => [x - 0.03, y - 0.05]), r); c.stroke();
  c.globalAlpha = 1;
  c.translate(-r * 0.42, -r * 0.42); c.rotate(-0.7); c.scale(1, 0.55);
  c.fillStyle = radial(c, 0, 0, r * 0.34, [[0, 'rgba(255,255,255,0.95)'], [0.55, 'rgba(255,255,255,0.6)'], [1, 'rgba(255,255,255,0)']]);
  c.beginPath(); c.arc(0, 0, r * 0.34, 0, TAU); c.fill();
  c.restore();
});

// ---- drawing and state ---------------------------------------------------------------------------------------------

export function stamp(c, sprite, x, y, size, alpha = 1, rot = 0) {
  if (alpha <= 0.003 || size < 0.5) return;
  const h = size * sprite.height / sprite.width, before = c.globalAlpha;
  c.globalAlpha = before * Math.min(1, alpha);
  if (rot) { c.save(); c.translate(x, y); c.rotate(rot); c.drawImage(sprite, -size / 2, -h / 2, size, h); c.restore(); } else c.drawImage(sprite, x - size / 2, y - h / 2, size, h);
  c.globalAlpha = before;
}

// State that belongs to one person: starts afresh when somebody else takes the slot.
export function perFace(make) {
  const slots = [null, null];
  return (face) => {
    let s = slots[face.slot];
    if (!s || s.faceId !== face.id) { s = slots[face.slot] = make(face); s.faceId = face.id; }
    return s;
  };
}
// Free-flying things live in pixels: a quality step or a rotated phone changes the frame under them. Returns true then.
export function resizer() {
  let w = 0, h = 0;
  return (f, items, lengths) => {
    const kx = f.w / w, ky = f.h / h, k = f.unit / Math.min(w, h), changed = w > 0 && (kx !== 1 || ky !== 1);
    w = f.w; h = f.h;
    if (changed) for (const p of items) { p.x *= kx; p.vx *= kx; p.y *= ky; p.vy *= ky; for (const l of lengths) p[l] *= k; }
    return changed;
  };
}
// Emission by time: how many things are due in this frame at `rate` per second.
export function due(state, key, dt, rate) {
  const v = (state[key] ?? 0) + dt * rate, n = Math.floor(v);
  state[key] = v - n;
  return Math.min(n, 6);
}
export const ease = (value, target, speed, dt) => value + (target - value) * (1 - Math.exp(-speed * dt));

// Offset of a part inside a group that is itself turned: same order as the engine's rot (x, then y, then z).
export function turn({ at, rot }, [x, y, z]) {
  const [cx, cy, cz] = rot.map(Math.cos), [nx, ny, nz] = rot.map(Math.sin);
  const y1 = cx * y - nx * z, z1 = nx * y + cx * z, x2 = cy * x + ny * z1, z2 = -ny * x + cy * z1;
  return [at[0] + cz * x2 - nz * y1, at[1] + nz * x2 + cz * y1, at[2] + z2];
}
