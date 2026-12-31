import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, finish, perColumn } from './paint.js';

// Ball lit from the upper right. surface(u, v, x, y) gives the colour in the turned coordinates of the planet.
function* ball(c, x, y, r, tilt, surface, air) {
  const ct = Math.cos(tilt), st = Math.sin(tilt), L = [0.62, -0.5, 0.6];
  glow(c, x, y, r * 1.45, air, 0.34);
  yield* field(c, x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4, 1, (px, py, o) => {
    const dx = (px - x) / r, dy = (py - y) / r, q = dx * dx + dy * dy;
    o[3] = smoothstep(1.012, 0.985, Math.sqrt(q));
    if (o[3] <= 0) return;
    const z = Math.sqrt(Math.max(0, 1 - q)), u = dx * ct + dy * st, v = dy * ct - dx * st;
    const s = surface(Math.atan2(u, z + 0.001) / 3.1, v), day = smoothstep(-0.22, 0.95, dx * L[0] + dy * L[1] + z * L[2]);
    const lit = 0.05 + 1.05 * day, rim = (1 - z) ** 3 * (0.15 + 0.85 * day);
    for (let i = 0; i < 3; i++) o[i] = Math.min(255, s[i] * lit + air[i] * rim * 0.9);
  });
}

function* rock(c, x, y, r, seed, light, dark, grid = 1) {
  yield* field(c, x - r * 1.3, y - r * 1.3, r * 2.6, r * 2.6, grid, (px, py, o) => {
    const dx = (px - x) / r, dy = (py - y) / r, a = Math.atan2(dy, dx), d = Math.hypot(dx, dy);
    const edge = 0.82 + 0.3 * (noiseAt(Math.cos(a) * 0.13 + seed, Math.sin(a) * 0.13, 0) - 0.5) * 2;
    const h = (u, v) => noiseAt(u * 0.22 + seed, v * 0.22, 2) * 0.7 + noiseAt(u * 0.6 + seed, v * 0.6, 0) * 0.3;
    const n = clamp((dx * 0.55 - dy * 0.5) / edge * 0.8 + 0.42 + (h(dx, dy) - h(dx + 0.12, dy - 0.12)) * 2.2);
    const m = mix(dark, light, n);
    o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; o[3] = smoothstep(edge, edge - 3 / r, d);
  });
}

export const space = world({
  id: 'space', icon: '🚀', name: { de: 'Weltall', en: 'Space' },
  light: { ambient: [0.92, 0.9, 1.04], key: [0.62, 0.72, 1.0], dir: [0.8, -0.6], rim: 0.75, wrap: 0.4 },
  layers: {
    *far(c, W, H, k) {
      const rand = makeRandom(5);
      sky(c, W, H, [[0, '#070a24'], [0.5, '#141040'], [1, '#2a1250']]);
      const band = (x, y) => (y / H - 0.62 + (x / W - 0.5) * 0.7);
      yield* field(c, 0, 0, W, H, 3, (x, y, o) => {
        const u = x / k * 0.32, v = y / k * 0.32, w = noiseAt(u * 0.8, v * 0.8, 1) - 0.5;
        const n = noiseAt(u + w * 0.45, v + w * 0.3, 0), b = Math.exp(-(band(x, y) ** 2) * 9), dust = smoothstep(0.35, 0.8, noiseAt(u * 1.7 + w * 0.3, v * 1.7 + 0.4, 2) * 0.7 + noiseAt(u * 4 + w, v * 4, 0) * 0.3);
        const g = smoothstep(0.28, 0.9, n) * (0.35 + 0.6 * b), t = smoothstep(0.3, 0.7, noiseAt(u * 0.6 + 0.3, v * 0.6, 1));
        const col = mix([42, 104, 214], [232, 74, 168], t), hot = g * g * b * (1 - dust * 0.75) * 0.55;
        o[0] = col[0] * g * (1 - dust * 0.6) + hot * 150; o[1] = col[1] * g * (1 - dust * 0.7) + hot * 110; o[2] = col[2] * g * (1 - dust * 0.4) + hot * 90;
      }, 'lighter');
      for (let i = 0; i < 900; i++) {
        const x = rand(W), y = rand(H); if (rand() > 0.35 + Math.exp(-(band(x, y) ** 2) * 14)) continue;
        c.fillStyle = css(rand.pick([[255, 255, 255], [190, 212, 255], [255, 226, 196]]), rand(0.25, 0.85)); c.beginPath(); c.arc(x, y, k * rand(0.0007, 0.0017), 0, 7); c.fill();
      }
      for (let i = 0; i < 26; i++) {
        const x = rand(W), y = rand(H), s = k * rand(0.006, 0.016), col = rand.pick([[200, 220, 255], [255, 224, 190], [226, 200, 255]]);
        glow(c, x, y, s * 2.2, col, 0.7); c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, s * 0.16, 0, 7); c.fill();
      }
    },
    *mid(c, W, H, k, wide) {
      // Ringed planet: back half of the ring, ball, front half.
      const x = W * (wide ? 0.17 : 0.27), y = H * (wide ? 0.3 : 0.17), r = k * (wide ? 0.155 : 0.17), tilt = -0.36;
      const ring = (from, to) => {
        c.save(); c.translate(x, y); c.rotate(tilt);
        for (let i = 0; i < 46; i++) {
          const t = i / 45, q = r * (1.32 + 0.72 * t), a = (0.25 + 0.75 * noiseAt(t * 0.9, 0.3, 0)) * smoothstep(0, 0.08, t) * smoothstep(1, 0.85, t) * (Math.abs(t - 0.62) < 0.035 ? 0.12 : 1);
          c.strokeStyle = css(mix([255, 214, 170], [214, 168, 226], t), a * 0.85); c.lineWidth = r * 0.0175;
          c.beginPath(); c.ellipse(0, 0, q, q * 0.26, 0, from, to); c.stroke();
        }
        c.restore();
      };
      ring(Math.PI, Math.PI * 2);
      yield* ball(c, x, y, r, tilt, (u, v) => {
        const w = noiseAt(u * 0.5, v * 0.5, 1) - 0.5, s = noiseAt(0.1 + w * 0.03, v * 0.55 + w * 0.16, 0), t = noiseAt(u * 0.35, v * 1.3 + w * 0.2, 1);
        return mix(mix([255, 196, 128], [214, 108, 92], smoothstep(0.3, 0.68, s)), [255, 236, 204], smoothstep(0.5, 0.85, t) * 0.6);
      }, [255, 176, 140]);
      ring(0, Math.PI);
      const mx = W * (wide ? 0.86 : 0.83), my = H * (wide ? 0.2 : 0.3), mr = k * 0.052;
      yield* ball(c, mx, my, mr, 0, (u, v) => { const n = noiseAt(u * 0.6 + 0.2, v * 0.3, 0); return mix([120, 176, 226], [236, 246, 255], smoothstep(0.35, 0.7, n)); }, [130, 200, 255]);
      // Surface of a small moon at the bottom.
      const top = perColumn((px) => H * 0.86 + ((px / W - 0.5) ** 2) * H * 0.16 + (noiseAt(px / k * 0.25, 0.2, 0) - 0.5) * k * 0.05, W);
      const craters = Array.from({ length: 16 }, (_, i) => { const n = makeRandom(40 + i); return [n(W), H * n(0.9, 1.02), k * n(0.02, 0.07)]; });
      yield* field(c, 0, H * 0.78, W, H * 0.22, 2, (px, py, o) => {
        const d = py - top(px); o[3] = smoothstep(-1.5, 1.5, d); if (o[3] <= 0) return;
        const h = (a, b) => noiseAt(a / k * 0.4, b / k * 1.1, 0) + noiseAt(a / k * 1.3, b / k * 3, 2) * 0.4;
        let l = 0.44 + (h(px, py) - h(px + k * 0.012, py - k * 0.01)) * 2.4 + 0.5 * Math.exp(-d / (k * 0.012));
        for (const [cx, cy, cr] of craters) { const ex = (px - cx) / cr, ey = (py - cy) / (cr * 0.34), e = Math.hypot(ex, ey); if (e < 1.25) l += (e < 1 ? -0.22 + ex * -0.25 : 0.12) * smoothstep(1.25, 0.95, e); }
        const m = mix([38, 30, 78], [184, 172, 226], clamp(l)); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
      });
    },
    *near(c, W, H, k, wide, sheet) {
      yield* rock(c, W * 0.03, H * 0.98, k * 0.17, 0.2, [150, 136, 196], [16, 12, 40], 2.5);
      yield* rock(c, W * 0.17, H * 1.02, k * 0.09, 0.5, [140, 128, 190], [16, 12, 40], 2.5);
      yield* rock(c, W * 0.98, H * 1.0, k * 0.2, 0.8, [150, 136, 196], [14, 10, 36], 2.5);
      soften(sheet, k * 0.006);
    },
  },
  sprites: [0.15, 0.62].map((seed) => (c) => finish(rock(c, 0, 0, 0.36, seed, [186, 170, 214], [30, 22, 58], 1 / 256))),
  scene: `vec3 scene(vec2 uv, vec4 cst) {
    vec2 p = at(uv, 0.25); vec3 c = layer(u_far, p).rgb; float star = max(0.0, luma(c) - luma(textureLod(u_far, p, 4.0).rgb) - 0.06);
    vec4 n = noiseTex(p * 2.6 + u_time * vec2(0.05, 0.031));
    c += star * (n.r - 0.45) * 2.4;                                    // twinkling
    if (u_detail > 0.5) c += vec3(0.20, 0.10, 0.34) * smoothstep(0.55, 0.95, noiseTex(p * 0.32 + vec2(u_time * 0.004, 0.0)).g) * (0.6 + 0.4 * sin(u_time * 0.3));
    float t = u_extra.z; vec2 q = aspect(uv) - u_extra.xy, d = normalize(vec2(-0.86, 0.42));   // shooting star
    if (t > 0.0) { float s = dot(q, d) - t * 0.9, h = length(q - d * dot(q, d)); c += vec3(0.8, 0.9, 1.0) * smoothstep(0.006, 0.0, h * (1.0 - s)) * smoothstep(-0.28, 0.0, s) * step(s, 0.0) * sin(t * PI); }
    c = over(layer(u_mid, at(uv, 0.55)), vec4(c, 1.0)).rgb;
    return over(cst, vec4(c, 1.0)).rgb; }`,
  front: `vec4 front(vec2 uv, float a) { vec4 r = layer(u_near, at(uv, 1.0) + vec2(0.0, 0.008 * sin(u_time * 0.4)));
    float d = flakes(aspect(uv) * 0.7, 5.0, 0.05, 0.035, 0.9, 3.0) * 0.32 * (1.0 - 0.9 * a); return over(r, vec4(vec3(0.75, 0.85, 1.0) * d, d * 0.4)); }`,
  stage: (ctx) => {
    const start = [0.3, -0.3]; let round = -1;
    return { act(f, s) {
      const k = Math.floor((f.t + 5) / 7), t = (f.t + 5) % 7 / 0.9;
      if (k !== round) { round = k; start[0] = ctx.rand(-0.1, 0.6); start[1] = ctx.rand(-0.5, -0.25); }
      const drift = (i, v, y, size, front) => { const span = s.w + 0.5, x = (i * 0.41 * span + f.t * v) % span - 0.25; return { x, y: s.h * y + 0.02 * Math.sin(f.t * 0.5 + i), size, rot: f.t * 0.12 * (i % 2 ? -1 : 1) + i, cell: i % 2, front }; };
      return { extra: [start[0], start[1], t < 1 ? t : 0, 0], actors: [drift(1, 0.012, 0.6, 0.07), drift(2, 0.017, 0.12, 0.045), drift(3, 0.009, 0.44, 0.035), drift(0, 0.03, 0.72, 0.1, true)] };
    } };
  },
});
