import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, cumulus, blade, perColumn } from './paint.js';

// Palm leaf: a bent rib with narrow leaflets hanging from it.
export function frond(c, x, y, len, angle, droop, w, tones, rand) {
  const p = (t) => [x + Math.cos(angle) * len * t, y + Math.sin(angle) * len * t + droop * len * t * t], n = 34;
  for (const s of [-1, 1]) for (let i = 2; i < n; i++) {
    const t = i / n, [px, py] = p(t), [qx, qy] = p(t + 0.02), dir = Math.atan2(qy - py, qx - px), l = w * Math.sin(Math.PI * (0.12 + 0.86 * t)) ** 0.7 * rand(0.86, 1.08), a = dir + s * (1.05 - t * 0.45);
    c.fillStyle = css(mix(tones[0], tones[1], clamp((s < 0 ? 0.68 : 0.22) + rand(-0.18, 0.18))));
    blade(c, px, py, px + Math.cos(a) * l, py + Math.sin(a) * l + l * 0.3, w * 0.13, 0);
  }
  c.strokeStyle = css(mix(tones[1], [255, 240, 170], 0.35)); c.lineWidth = w * 0.05; c.beginPath(); for (let i = 0; i <= 12; i++) c.lineTo(...p(i / 12)); c.stroke();
}

function palm(c, rand, x, y, h, lean) {
  const p = (t) => [x + lean * h * t * t, y - h * t];
  for (let i = 0; i < 90; i++) {
    const t = i / 90, [px, py] = p(t), w = h * (0.05 - 0.024 * t), g = c.createLinearGradient(px - w / 2, 0, px + w / 2, 0);
    g.addColorStop(0, '#6d4a33'); g.addColorStop(0.65, '#c0916a'); g.addColorStop(1, '#8f6647'); c.fillStyle = g;
    c.beginPath(); c.ellipse(px, py, w / 2 * (i % 4 ? 1 : 1.05), h * 0.012, lean * t * 0.8, 0, 7); c.fill();
  }
  const [tx, ty] = p(1);
  for (const [a, d] of [[-2.7, 0.5], [-0.45, 0.5], [-2.2, 0.62], [-0.95, 0.62], [-1.57, 0.4], [-3.05, 0.42], [-0.08, 0.42], [-1.9, 0.8], [-1.25, 0.8]]) frond(c, tx, ty, h * rand(0.46, 0.58), a, d, h * 0.13, [[22, 92, 58], [134, 196, 74]], rand);
  for (const [dx, dy] of [[-0.03, 0.03], [0.025, 0.035], [0, 0.05]]) { const g = c.createRadialGradient(tx + h * (dx + 0.008), ty + h * (dy - 0.01), 0, tx + h * dx, ty + h * dy, h * 0.028); g.addColorStop(0, '#b88a5a'); g.addColorStop(1, '#5a3a24'); c.fillStyle = g; c.beginPath(); c.arc(tx + h * dx, ty + h * dy, h * 0.026, 0, 7); c.fill(); }
}

const gull = (up) => (c) => {
  c.strokeStyle = '#f7fafc'; c.fillStyle = '#f7fafc';
  c.beginPath(); c.ellipse(0, 0.03, 0.11, 0.035, 0.1, 0, 7); c.fill();
  for (const s of [-1, 1]) { const g = c.createLinearGradient(0, 0, s * 0.42, 0); g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#c3ced9'); g.addColorStop(1, '#5b6876'); c.fillStyle = g; c.beginPath(); c.moveTo(s * 0.02, 0); c.quadraticCurveTo(s * 0.2, -0.24 * up, s * 0.44, -0.1 * up + 0.02); c.quadraticCurveTo(s * 0.2, -0.13 * up + 0.02, s * 0.03, 0.05); c.fill(); }
  c.fillStyle = '#f2a93c'; c.beginPath(); c.moveTo(0.1, 0.03); c.lineTo(0.15, 0.045); c.lineTo(0.1, 0.055); c.fill();
};

export const beach = world({
  id: 'beach', icon: '🏝️', name: { de: 'Strand', en: 'Beach' },
  light: { ambient: [1.03, 1.0, 0.95], key: [1.0, 0.90, 0.66], dir: [0.72, -0.7], rim: 0.55, wrap: 0.3 },
  layers: {
    *far(c, W, H, k) {
      sky(c, W, H, [[0, '#1f86dc'], [0.28, '#5cb8f0'], [0.5, '#c4ecf8'], [0.54, '#e6f6f4'], [1, '#e6f6f4']]);
      glow(c, W * 0.86, H * 0.1, k * 0.7, [255, 244, 214], 0.6, 'screen'); glow(c, W * 0.86, H * 0.1, k * 0.13, [255, 255, 244], 1, 'screen');
      const cloud = (x, y, s, seed) => cumulus(c, [[-1.5, 0.15, 0.55], [-0.8, -0.1, 0.8], [0, -0.38, 1], [0.8, -0.08, 0.78], [1.5, 0.18, 0.5]].map(([a, b, r]) => [x + a * s, y + b * s, r * s]), { light: [255, 255, 255], shade: [160, 196, 228], flat: y + s * 0.25, seed, sun: [0.5, -0.8], alpha: 0.96 });
      yield* cloud(W * 0.22, H * 0.36, k * 0.09, 0.3); yield* cloud(W * 0.72, H * 0.4, k * 0.07, 0.6); yield* cloud(W * 0.48, H * 0.2, k * 0.055, 0.1);
      const top = perColumn((x) => { const u = (x / W - 0.77) / 0.17; return H * 0.52 - Math.max(0, 1 - u * u) ** 0.8 * k * 0.085 * (0.75 + 0.5 * noiseAt(x / k * 0.5, 0.4, 0)); }, W);
      yield* field(c, W * 0.55, H * 0.36, W * 0.45, H * 0.18, 1.5, (x, y, o) => { const d = y - top(x); o[3] = smoothstep(-1, 2, d) * (y < H * 0.52 ? 1 : 0); const n = noiseAt(x / k * 1.7, y / k * 2.4, 2), m = mix(mix([60, 128, 120], [148, 196, 140], clamp((n - 0.35) * 1.6)), [178, 218, 230], 0.35); o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; });
      yield* field(c, 0, H * 0.515, W, H * 0.485, 2, (x, y, o) => { // sea
        const t = (y / H - 0.515) / 0.33, n = noiseAt(x / k * 0.16, y / k * 1.4, 0);
        const m = t < 0.45 ? mix([22, 110, 176], [30, 168, 200], t / 0.45) : mix([30, 168, 200], [150, 232, 218], smoothstep(0.45, 1, t)); const q = (n - 0.5) * 34; o[0] = m[0] + q; o[1] = m[1] + q; o[2] = m[2] + q; });
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(6);
      palm(c, rand, W * (wide ? 0.05 : 0.02), H * 0.9, k * (wide ? 0.66 : 0.62), wide ? 0.2 : 0.22);
      yield; if (wide) palm(c, rand, W * 0.985, H * 0.88, k * 0.45, -0.14);
    },
    *near(c, W, H, k, wide, sheet) {
      const rand = makeRandom(2), tones = [[10, 62, 44], [92, 168, 66]];
      for (const [a, d, l] of [[2.55, 0.2, 0.46], [2.05, 0.1, 0.4], [2.95, 0.25, 0.4]]) frond(c, W + k * 0.04, -k * 0.05, k * l, a, d, k * 0.12, tones, rand);
      // Beach ball and a starfish in the sand.
      const x = W * 0.07 + k * 0.04, y = H - k * 0.1, r = k * 0.095, cols = ['#ff5a5f', '#ffffff', '#ffc93c', '#ffffff', '#2fa8e0', '#ffffff'];
      c.fillStyle = 'rgba(90,60,40,0.35)'; c.beginPath(); c.ellipse(x - r * 0.35, y + r * 0.88, r * 1.15, r * 0.24, 0, 0, 7); c.fill();
      c.save(); c.beginPath(); c.arc(x, y, r, 0, 7); c.clip(); cols.forEach((col, i) => { const a = i / 6 * Math.PI * 2 - 0.4; c.fillStyle = col; c.beginPath(); c.moveTo(x - r * 0.25, y - r * 0.35); c.quadraticCurveTo(x + Math.cos(a - 0.2) * r * 0.6, y + Math.sin(a - 0.2) * r * 0.6, x + Math.cos(a) * r * 2, y + Math.sin(a) * r * 2); c.lineTo(x + Math.cos(a + 1.05) * r * 2, y + Math.sin(a + 1.05) * r * 2); c.quadraticCurveTo(x + Math.cos(a + 0.85) * r * 0.6, y + Math.sin(a + 0.85) * r * 0.6, x - r * 0.25, y - r * 0.35); c.fill(); });
      const s = c.createRadialGradient(x + r * 0.35, y - r * 0.45, r * 0.1, x, y, r); s.addColorStop(0, 'rgba(255,255,255,0.55)'); s.addColorStop(0.35, 'rgba(255,255,255,0)'); s.addColorStop(0.7, 'rgba(60,30,60,0.08)'); s.addColorStop(1, 'rgba(60,30,60,0.42)'); c.fillStyle = s; c.fillRect(x - r, y - r, r * 2, r * 2); c.restore();
      const sx = W * 0.92, sy = H - k * 0.045, q = k * 0.055; c.save(); c.translate(sx, sy); c.scale(1, 0.72); c.fillStyle = 'rgba(90,60,40,0.3)'; c.beginPath(); c.ellipse(-q * 0.12, q * 0.2, q, q * 0.8, 0, 0, 7); c.fill();
      c.lineWidth = q * 0.42; for (const [o, col] of [[0, '#d9653b'], [-q * 0.06, '#ff9360']]) { c.strokeStyle = col; c.lineWidth *= o ? 0.72 : 1; for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2 - 1.4; c.beginPath(); c.moveTo(0, o); c.lineTo(Math.cos(a) * q * 0.85, Math.sin(a) * q * 0.85 + o); c.stroke(); } } c.restore();
      soften(sheet, k * 0.004);
    },
  },
  sprites: [gull(1), gull(0.1), gull(-0.8)],
  scene: `vec3 scene(vec2 uv, vec4 cst) {
      vec2 p = at(uv, 0.25); float hz = 0.515, t = p.y - hz, x = (p.x - 0.5) * u_res.x / u_unit;
      if (t > 0.0 && t < 0.36) p.x += (noiseTex(vec2(x * 0.3, 0.09 / (t + 0.02) + u_time * 0.02)).r - 0.5) * 0.02 * smoothstep(0.0, 0.1, t);
      vec3 c = layer(u_far, p).rgb;
      if (t > 0.0) {
        float z = 0.06 / (t + 0.012);                                                      // distance on the water
        float w = noiseTex(vec2(x * z * 0.32 + u_time * 0.006, z * 1.1 + u_time * 0.035)).r, v = noiseTex(vec2(x * z * 0.5 - u_time * 0.01, z * 1.7 + u_time * 0.05)).g;
        c += (w - 0.5) * vec3(0.10, 0.16, 0.16); float glit = smoothstep(0.60, 0.80, (w + v) * 0.62) * exp(-pow((x - 0.42) * 2.4, 2.0) - t * 5.0); c += vec3(1.0, 0.96, 0.82) * glit * 0.9;
        float shore = 0.285 + 0.018 * sin(u_time * 0.55) + (noiseTex(vec2(x * 0.17, u_time * 0.004)).r - 0.5) * 0.06, s = t - shore;
        for (int i = 0; i < 2; i++) { float q = fract(u_time * 0.07 + float(i) * 0.5), line = shore - 0.12 + q * 0.12, d = t - line - (noiseTex(vec2(x * 0.28 + float(i) * 0.4, 0.3)).g - 0.5) * 0.03;     // rolling waves
          float foam = smoothstep(-0.022, 0.0, d) * smoothstep(0.006, 0.0, d) * smoothstep(0.35, 0.6, v + 0.12); c = mix(c, vec3(1.0), foam * sin(q * PI) * 0.85); c *= 1.0 - 0.12 * smoothstep(0.02, 0.0, abs(d - 0.012)) * sin(q * PI); }
        vec2 g = vec2(x, p.y) * vec2(1.0, 2.6); float grain = noiseTex(g * 1.9).r * 0.5 + noiseTex(g * 7.0).g * 0.5;
        vec3 sand = mix(vec3(0.80, 0.64, 0.44), vec3(1.0, 0.90, 0.70), 0.25 + 0.75 * grain); sand = mix(vec3(0.66, 0.53, 0.40), sand, smoothstep(0.0, 0.055, s));   // wet edge
        float lace = smoothstep(0.016, 0.0, abs(s + 0.004)) * smoothstep(0.25, 0.6, v + 0.2);
        c = mix(c, sand, smoothstep(-0.02, 0.012, s)); c = mix(c, vec3(1.0, 0.99, 0.96), lace * 0.9); }
      c = over(cst, vec4(c, 1.0)).rgb;
      vec2 m = at(uv, 0.6); float h = smoothstep(0.55, 0.0, m.y); m.x += sin(u_time * 0.9 + m.x * 5.0) * 0.004 * h; m.y += sin(u_time * 1.3 + m.x * 11.0) * 0.003 * h;
      return over(layer(u_mid, m), vec4(c, 1.0)).rgb; }`,
  front: `vec4 front(vec2 uv, float a) { vec2 p = at(uv, 1.0); if (p.y < 0.6) p += vec2(sin(u_time * 0.8 + p.y * 4.0), sin(u_time * 1.1 + p.x * 6.0)) * 0.006 * smoothstep(1.05, 0.6, p.x); return layer(u_near, p); }`,
  stage: () => ({
    act: (f, s) => ({ actors: [0, 1, 2].map((i) => { const span = s.w + 0.4, v = 0.035 + i * 0.008, flap = Math.sin(f.t * (4.2 + i) + i), glide = Math.sin(f.t * 0.6 + i * 2) > 0.2;
      return { x: (0.25 * s.w + i * 0.19 + f.t * v) % span - 0.2, y: s.h * (0.13 + i * 0.045) + 0.012 * Math.sin(f.t * 0.9 + i), size: 0.1 - i * 0.018, rot: 0.06 * Math.sin(f.t + i), cell: glide ? 0 : flap > 0.35 ? 0 : flap > -0.35 ? 1 : 2, alpha: 0.95 }; }) }),
  }),
});
