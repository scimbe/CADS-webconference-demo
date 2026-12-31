// Deterministic synthetic people: a procedurally drawn head with matching landmarks, blendshapes and person mask.
// Drawn with plain Canvas2D, independent of the engine's own GPU code. No photograph is involved.
import { CANONICAL, UV, TRIANGLES, LOOPS } from '/filters/face-topology.js';
import { BLEND_NAMES } from '/filters/face.js';

const V = 468;
const gauss = (dx, dy, r) => Math.exp(-(dx * dx + dy * dy) / (r * r));
const step = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const LIDS = [[[246, 161, 160, 159, 158, 157, 173], [7, 163, 144, 145, 153, 154, 155]], [[466, 388, 387, 386, 385, 384, 398], [249, 390, 373, 374, 380, 381, 382]]];
const LOOKS = [
  { skin: ['#efc4a4', '#dfa482', '#b87a5c'], lip: '#c0625c', hair: '#4a2f22', iris: '#5b7f9a', shirt: '#3d6fa5' },
  { skin: ['#a8734f', '#8f5d3e', '#5f3a26'], lip: '#8c4741', hair: '#1d1715', iris: '#3b2618', shirt: '#c8803a' },
];

// Vertices in head space, deformed by expression e = {jaw, smile, brow, blinkL, blinkR} (0..1).
function shape(e) {
  const p = Float32Array.from(CANONICAL);
  for (let i = 0; i < V; i++) {
    const k = i * 3, x = CANONICAL[k], y = CANONICAL[k + 1], ax = Math.abs(x);
    const jaw = Math.max(step(0.318, 0.34, y) * (1 - step(0.1, 0.2, ax)), step(0.32, 0.62, y)) * (1 - 0.6 * step(0.3, 0.5, ax));
    p[k + 1] += 0.2 * e.jaw * jaw; p[k + 2] -= 0.05 * e.jaw * jaw;
    p[k + 1] += 0.02 * (1 - e.jaw) * (y < 0.322 ? 1 : -1) * gauss(x, y - 0.322, 0.09) * (ax < 0.15 ? 1 : 0); // the canonical mouth is slightly open
    for (const s of [-1, 1]) {
      const g = gauss(x - s * 0.16, y - 0.327, 0.12) * e.smile;
      p[k] += s * 0.05 * g; p[k + 1] -= 0.055 * g;
      p[k + 1] -= 0.07 * e.brow * gauss((x - s * 0.2) * 0.6, y + 0.29, 0.09);
    }
  }
  [e.blinkL, e.blinkR].forEach((b, side) => LIDS[side][0].forEach((u, j) => {
    const l = LIDS[side][1][j];
    for (let d = 0; d < 3; d++) p[u * 3 + d] += (p[l * 3 + d] - p[u * 3 + d]) * b * 0.95;
  }));
  return p;
}

const textures = new Map();
function skinTexture(look) {
  if (textures.has(look)) return textures.get(look);
  const S = 1024, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d'), uv = (i) => [UV[i * 2] * S, UV[i * 2 + 1] * S];
  const path = (ids) => { g.beginPath(); ids.forEach((i, k) => g[k ? 'lineTo' : 'moveTo'](...uv(i))); g.closePath(); };
  const blob = (x, y, rx, ry, color, a) => {
    g.save(); g.translate(x * S, y * S); g.scale(rx * S, ry * S);
    const r = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    r.addColorStop(0, color); r.addColorStop(1, 'transparent');
    g.globalAlpha = a; g.fillStyle = r; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill(); g.restore();
  };
  const base = g.createRadialGradient(S / 2, S * 0.42, S * 0.1, S / 2, S * 0.48, S * 0.62);
  look.skin.forEach((s, i) => base.addColorStop([0, 0.55, 1][i], s));
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  for (const s of [-1, 1]) {
    blob(0.5 + s * 0.15, 0.375, 0.13, 0.075, '#5a3324', 0.5);   // eye sockets
    blob(0.5 + s * 0.25, 0.56, 0.13, 0.1, '#d8634f', 0.28);     // cheeks
    blob(0.5 + s * 0.055, 0.5, 0.03, 0.13, '#5a3324', 0.3);     // sides of the nose
    blob(0.5 + s * 0.09, 0.62, 0.03, 0.08, '#5a3324', 0.28);    // folds beside the mouth
    blob(0.5 + s * 0.033, 0.585, 0.022, 0.012, '#2a120c', 0.9); // nostrils
  }
  blob(0.5, 0.605, 0.075, 0.022, '#4a261a', 0.5);
  blob(0.5, 0.49, 0.022, 0.12, '#fff3e4', 0.5);
  blob(0.5, 0.25, 0.22, 0.09, '#fff3e4', 0.25);
  blob(0.5, 0.79, 0.12, 0.03, '#4a261a', 0.35);
  for (const loop of [LOOPS.eyeL, LOOPS.eyeR]) {
    g.save(); path(loop); g.fillStyle = '#f4f1ec'; g.fill(); g.clip();
    const pts = loop.map(uv), cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    g.fillStyle = look.iris; g.beginPath(); g.arc(cx, cy, S * 0.03, 0, 7); g.fill();
    g.fillStyle = '#0c0a0a'; g.beginPath(); g.arc(cx, cy, S * 0.014, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(cx + S * 0.008, cy - S * 0.009, S * 0.005, 0, 7); g.fill();
    g.restore();
    g.strokeStyle = '#2b1a14'; g.lineWidth = S * 0.007; path(loop); g.stroke();
  }
  g.fillStyle = look.hair; g.globalAlpha = 0.85;
  for (const loop of [LOOPS.browL, LOOPS.browR]) { path(loop); g.fill(); }
  g.globalAlpha = 1;
  g.fillStyle = look.lip; path(LOOPS.lipsOuter); g.fill();
  g.fillStyle = '#2a0d10'; path(LOOPS.lipsInner); g.fill();
  g.strokeStyle = '#6d2f2f'; g.lineWidth = S * 0.005; g.stroke();
  textures.set(look, c);
  return c;
}

// pose: {x, y (0..1 of the frame), size (face width / min side), yaw, pitch, roll, look, jaw, smile, brow, blinkL, blinkR}
export function makePerson(pose, w, h) {
  const q = { x: 0.5, y: 0.47, size: 0.34, yaw: 0, pitch: 0, roll: 0, look: 0, jaw: 0, smile: 0, brow: 0, blinkL: 0, blinkR: 0, ...pose };
  const s = q.size * Math.min(w, h), P = shape(q);
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(q.yaw), Math.sin(q.yaw), Math.cos(q.pitch), Math.sin(q.pitch), Math.cos(q.roll), Math.sin(q.roll)];
  const project = (X, Y, Z) => {
    Z -= 0.1; // turn around the middle of the head
    const x1 = X * cy + Z * sy, z1 = -X * sy + Z * cy;       // yaw > 0: towards the image right
    const y2 = Y * cp + z1 * sp, z2 = -Y * sp + z1 * cp;     // pitch > 0: down
    return [q.x * w + (x1 * cr - y2 * sr) * s, q.y * h + (x1 * sr + y2 * cr) * s, z2 * s];
  };
  const px = new Float32Array(478 * 3);
  for (let i = 0; i < V; i++) px.set(project(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), i * 3);
  [LOOPS.eyeL, LOOPS.eyeR].forEach((loop, e) => {
    const m = [0, 1, 2].map((d) => loop.reduce((a, i) => a + P[i * 3 + d], 0) / loop.length), r = 0.038;
    [[0, 0], [r, 0], [0, -r], [-r, 0], [0, r]].forEach(([dx, dy], j) => px.set(project(m[0] + dx, m[1] + dy, m[2] + 0.01), (468 + e * 5 + j) * 3));
  });
  const points = new Float32Array(478 * 3);
  for (let i = 0; i < 478; i++) { points[i * 3] = px[i * 3] / w; points[i * 3 + 1] = px[i * 3 + 1] / h; points[i * 3 + 2] = -px[i * 3 + 2] / w; }
  const blend = new Float32Array(52), set = (n, v) => { blend[BLEND_NAMES.indexOf(n)] = v; };
  set('jawOpen', q.jaw * 0.7); set('browInnerUp', 0.03 + q.brow * 0.8); set('browOuterUpLeft', q.brow * 0.7); set('browOuterUpRight', q.brow * 0.7);
  set('mouthSmileLeft', 0.02 + q.smile * 0.8); set('mouthSmileRight', 0.02 + q.smile * 0.8);
  set('eyeBlinkRight', 0.06 + q.blinkL * 0.7); set('eyeBlinkLeft', 0.06 + q.blinkR * 0.7);
  return { q, s, px, project, face: { points, blend, matrix: null } };
}

function ellipse3(g, person, [x, y, z], [rx, ry, rz], fill) {
  const o = person.project(x, y, z), pts = [];
  for (let k = 0; k < 48; k++) { // outline of an ellipsoid: its support points in the image plane
    const a = k / 48 * Math.PI * 2, c = person.project(x + rx, y, z), d = person.project(x, y + ry, z), e = person.project(x, y, z + rz);
    const ax = [c, d, e].map((v) => [v[0] - o[0], v[1] - o[1]]), dot = ax.map((v) => v[0] * Math.cos(a) + v[1] * Math.sin(a)), l = Math.hypot(...dot);
    pts.push([o[0] + ax.reduce((t, v, i) => t + v[0] * dot[i], 0) / l, o[1] + ax.reduce((t, v, i) => t + v[1] * dot[i], 0) / l]);
  }
  g.beginPath(); pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...p)); g.closePath(); g.fillStyle = fill; g.fill();
}

function body(g, person, h, neck, shirt) {
  const { q, s } = person, x = person.project(0, 0.5, -0.1)[0], y = person.project(0, 0.5, -0.1)[1];
  g.fillStyle = neck; g.beginPath(); g.roundRect(x - s * 0.24, y - s * 0.1, s * 0.48, s * 0.62, s * 0.1); g.fill();
  g.fillStyle = shirt; g.beginPath();
  g.moveTo(x - s * 1.05, h + 2); g.bezierCurveTo(x - s * 1.05, y + s * 0.55, x - s * 0.7, y + s * 0.42, x - s * 0.25, y + s * 0.32);
  g.quadraticCurveTo(x, y + s * 0.55, x + s * 0.25, y + s * 0.32);
  g.bezierCurveTo(x + s * 0.7, y + s * 0.42, x + s * 1.05, y + s * 0.55, x + s * 1.05, h + 2); g.fill();
  return q;
}

function drawHead(g, person, look) {
  const tex = skinTexture(look), T = tex.width, { px } = person, order = [];
  for (let i = 0; i < TRIANGLES.length; i += 3) {
    const [a, b, c] = [TRIANGLES[i], TRIANGLES[i + 1], TRIANGLES[i + 2]];
    const area = (px[b * 3] - px[a * 3]) * (px[c * 3 + 1] - px[a * 3 + 1]) - (px[b * 3 + 1] - px[a * 3 + 1]) * (px[c * 3] - px[a * 3]);
    if (area < 0) order.push([px[a * 3 + 2] + px[b * 3 + 2] + px[c * 3 + 2], a, b, c]);
  }
  order.sort((m, n) => m[0] - n[0]);
  for (const [, ...t] of order) {
    const [A, B, C] = t.map((i) => [px[i * 3], px[i * 3 + 1]]), [p, q, r] = t.map((i) => [UV[i * 2] * T, UV[i * 2 + 1] * T]);
    const d = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
    if (Math.abs(d) < 1e-6) continue;
    const m = [0, 1].map((k) => [((B[k] - A[k]) * (r[1] - p[1]) - (C[k] - A[k]) * (q[1] - p[1])) / d, ((C[k] - A[k]) * (q[0] - p[0]) - (B[k] - A[k]) * (r[0] - p[0])) / d]);
    const mx = (A[0] + B[0] + C[0]) / 3, my = (A[1] + B[1] + C[1]) / 3;
    g.save(); g.beginPath();
    for (const [x, y] of [A, B, C]) { const l = Math.hypot(x - mx, y - my) || 1, k = 1 + 0.8 / l; g.lineTo(mx + (x - mx) * k, my + (y - my) * k); }
    g.clip();
    g.transform(m[0][0], m[1][0], m[0][1], m[1][1], A[0] - m[0][0] * p[0] - m[0][1] * p[1], A[1] - m[1][0] * p[0] - m[1][1] * p[1]);
    // Only the part this triangle needs, a full 1024 px draw per triangle is slow.
    const x0 = Math.max(0, Math.min(p[0], q[0], r[0]) - 4), y0 = Math.max(0, Math.min(p[1], q[1], r[1]) - 4);
    const x1 = Math.min(T, Math.max(p[0], q[0], r[0]) + 4), y1 = Math.min(T, Math.max(p[1], q[1], r[1]) + 4);
    g.drawImage(tex, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    g.restore();
  }
}

const HAIR = [[0, -0.2, -0.12], [0.59, 0.72, 0.6]];

export function drawScene(g, w, h, people) {
  const wall = g.createLinearGradient(0, 0, w, h);
  wall.addColorStop(0, '#c9d3cf'); wall.addColorStop(1, '#8fa09b');
  g.fillStyle = wall; g.fillRect(0, 0, w, h);
  g.fillStyle = '#7a5b43'; g.fillRect(w * 0.04, h * 0.08, w * 0.2, h * 0.3);
  g.fillStyle = '#dfe9ee'; g.fillRect(w * 0.055, h * 0.1, w * 0.17, h * 0.26);
  g.fillStyle = '#4f7a4a'; for (let i = 0; i < 5; i++) { g.beginPath(); g.ellipse(w * (0.86 + 0.02 * i), h * (0.5 - 0.03 * (i % 3)), w * 0.018, h * 0.14, (i - 2) * 0.35, 0, 7); g.fill(); }
  g.fillStyle = '#b5643c'; g.fillRect(w * 0.85, h * 0.58, w * 0.1, h * 0.14);
  for (const p of people) {
    const look = LOOKS[p.q.look];
    ellipse3(g, p, ...HAIR, look.hair);
    body(g, p, h, look.skin[2], look.shirt);
    for (const s of [-1, 1]) if (s * p.q.yaw < 0.35) ellipse3(g, p, [s * 0.52, -0.02, -0.08], [0.06, 0.14, 0.09], look.skin[1]);
    ellipse3(g, p, [0, 0.02, 0], [0.5, 0.6, 0.42], look.skin[2]);
    drawHead(g, p, look);
    // Fringe above the forehead.
    g.save(); g.beginPath();
    const hl = [127, 162, 21, 54, 103, 67, 109, 10, 338, 297, 332, 284, 251, 389, 356].map((i) => [p.px[i * 3], p.px[i * 3 + 1]]);
    hl.forEach((q, i) => g[i ? 'lineTo' : 'moveTo'](...q));
    for (const a of [0.5, 0.35, 0, -0.35, -0.5]) { const o = p.project(a, -0.62 + a * a * 0.9, 0.12); g.lineTo(o[0], o[1]); }
    g.closePath(); g.fillStyle = look.hair; g.fill(); g.lineWidth = p.s * 0.03; g.strokeStyle = look.hair; g.lineJoin = 'round'; g.stroke(); g.restore();
  }
}

let maskCanvas = null;
export function makeMask(w, h, people) {
  const c = maskCanvas ??= document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.save(); g.scale(256 / w, 256 / h);
  for (const p of people) { ellipse3(g, p, ...HAIR, '#fff'); body(g, p, h, '#fff', '#fff'); ellipse3(g, p, [0, 0.02, 0], [0.52, 0.64, 0.42], '#fff'); }
  g.restore();
  const src = g.getImageData(0, 0, 256, 256).data, data = new Uint8Array(65536);
  // 3x3 blur, the real model has soft edges too.
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += src[(Math.min(255, Math.max(0, y + j)) * 256 + Math.min(255, Math.max(0, x + i))) * 4 + 3];
    data[y * 256 + x] = s / 9;
  }
  return { w: 256, h: 256, data };
}

export const POSES = {
  frontal: () => [{}],
  turned: () => [{ yaw: 0.6, pitch: 0.08 }],
  tilted: () => [{ roll: 0.42, yaw: -0.2, pitch: -0.12 }],
  // Starts neutral, so that triggers see an edge like in real life.
  mouth: (t) => { const k = step(0.5, 0.7, t); return [{ jaw: k, brow: k, smile: 0.4 * k }]; },
  smile: (t) => [{ smile: step(0.4, 0.6, t), x: 0.5 + 0.05 * Math.sin(t * 3) }],
  blink: (t) => [{ blinkL: step(0.5, 0.6, t), blinkR: step(0.5, 0.6, t) }],
  two: () => [{ x: 0.28, size: 0.27, yaw: 0.2 }, { x: 0.72, y: 0.5, size: 0.25, roll: -0.15, look: 1 }],
  // Parent and child, close together. Drawn in this order: the last one is in front.
  bigfront: () => [{ x: 0.36, size: 0.28, y: 0.42 }, { x: 0.6, size: 0.36, y: 0.52, look: 1 }],
  bigback: () => [{ x: 0.6, size: 0.36, y: 0.45 }, { x: 0.4, size: 0.28, y: 0.55, look: 1 }],
  left: () => [{ yaw: -0.6 }],
  up: () => [{ pitch: -0.4 }],
  down: () => [{ pitch: 0.4 }],
  none: () => [],
  close: () => [{ size: 0.62, y: 0.5 }],
  far: () => [{ size: 0.14, x: 0.6, y: 0.4 }],
};
