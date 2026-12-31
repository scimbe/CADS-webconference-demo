import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, cumulus, perColumn } from './paint.js';

// Evening light comes from the right: every body is bright there and violet on the other side.
const STONE = [[112, 92, 156], [226, 190, 200], [255, 228, 206]], ROOF = [[58, 58, 132], [96, 112, 196], [176, 184, 238]];
const across = (c, x, w, [a, b, d]) => { const g = c.createLinearGradient(x - w / 2, 0, x + w / 2, 0); g.addColorStop(0, css(a)); g.addColorStop(0.55, css(b)); g.addColorStop(0.85, css(d)); g.addColorStop(1, css(b)); return g; };

function windowLight(c, x, y, w, h) {
  glow(c, x, y, h * 2.0, [255, 176, 84], 0.42);
  const g = c.createLinearGradient(0, y - h / 2, 0, y + h / 2); g.addColorStop(0, '#fff3c4'); g.addColorStop(1, '#ffb24a');
  c.fillStyle = g; c.beginPath(); c.moveTo(x - w / 2, y + h / 2); c.lineTo(x - w / 2, y - h * 0.1); c.quadraticCurveTo(x - w / 2, y - h / 2, x, y - h * 0.58); c.quadraticCurveTo(x + w / 2, y - h / 2, x + w / 2, y - h * 0.1); c.lineTo(x + w / 2, y + h / 2); c.fill();
  c.strokeStyle = 'rgba(92,58,84,0.8)'; c.lineWidth = w * 0.12; c.beginPath(); c.moveTo(x, y - h * 0.55); c.lineTo(x, y + h / 2); c.moveTo(x - w / 2, y + h * 0.08); c.lineTo(x + w / 2, y + h * 0.08); c.stroke();
}

function stones(c, x, y, w, h, s, rand) {
  c.save(); c.beginPath(); c.rect(x - w / 2, y - h, w, h); c.clip();
  for (let i = 0; i < w * h / (s * s) * 0.09; i++) { c.fillStyle = rand() < 0.5 ? 'rgba(84,60,120,0.16)' : 'rgba(255,240,225,0.16)'; c.fillRect(x - w / 2 + rand(w), y - rand(h), s * rand(0.7, 1.3), s * 0.45); }
  c.restore();
}

function tower(c, rand, x, y, w, h, roof, { flag = null, windows = 2, merlons = true } = {}) {
  c.fillStyle = across(c, x, w, STONE); c.fillRect(x - w / 2, y - h, w, h); stones(c, x, y, w, h, w * 0.16, rand);
  const g = c.createLinearGradient(0, y - h, 0, y - h * 0.82); g.addColorStop(0, 'rgba(70,46,110,0.55)'); g.addColorStop(1, 'rgba(70,46,110,0)'); c.fillStyle = g; c.fillRect(x - w / 2, y - h, w, h * 0.2);
  const cw = w * 1.24, top = y - h;
  c.fillStyle = across(c, x, cw, STONE); c.beginPath(); c.moveTo(x - w / 2, top + w * 0.2); c.lineTo(x - cw / 2, top); c.lineTo(x - cw / 2, top - w * 0.14); c.lineTo(x + cw / 2, top - w * 0.14); c.lineTo(x + cw / 2, top); c.lineTo(x + w / 2, top + w * 0.2); c.fill();
  if (merlons) for (let i = 0; i < 5; i++) c.fillRect(x - cw / 2 + i * cw * 0.2125, top - w * 0.3, cw * 0.15, w * 0.2);
  if (roof) {
    const rw = cw * (merlons ? 0.84 : 1.08), by = top - w * 0.12, ty = by - roof;
    c.fillStyle = across(c, x, rw, ROOF); c.beginPath(); c.moveTo(x - rw / 2, by); c.quadraticCurveTo(x - rw * 0.16, by - roof * 0.42, x, ty); c.quadraticCurveTo(x + rw * 0.16, by - roof * 0.42, x + rw / 2, by); c.quadraticCurveTo(x, by + w * 0.14, x - rw / 2, by); c.fill();
    c.save(); c.clip(); c.strokeStyle = 'rgba(36,34,98,0.3)'; c.lineWidth = w * 0.025; for (let i = 1; i < 11; i++) { const ry = by - roof * i / 12; c.beginPath(); c.ellipse(x, ry, rw / 2, w * 0.09, 0, 0, Math.PI); c.stroke(); } c.restore();
    c.fillStyle = '#ffd88a'; c.beginPath(); c.arc(x, ty, w * 0.05, 0, 7); c.fill();
    if (flag) { const f = w * 0.62; c.strokeStyle = '#7a5a8a'; c.lineWidth = w * 0.045; c.beginPath(); c.moveTo(x, ty); c.lineTo(x, ty - f); c.stroke(); c.fillStyle = flag; c.beginPath(); c.moveTo(x, ty - f); c.quadraticCurveTo(x + f * 0.35, ty - f * 1.12, x + f * 0.85, ty - f * 0.72); c.quadraticCurveTo(x + f * 0.4, ty - f * 0.8, x, ty - f * 0.5); c.fill(); }
  }
  for (let i = 0; i < windows; i++) windowLight(c, x + w * 0.02, y - h * (0.8 - i * 0.3), w * 0.24, w * 0.44);
}

function castle(c, rand, x, y, s) {
  const T = (dx, dy, w, h, r, o) => tower(c, rand, x + dx * s, y - dy * s, w * s, h * s, r * s, o);
  T(-0.2, 0.1, 0.09, 0.62, 0.24, { flag: '#ff7aa8', merlons: false }); T(0.2, 0.1, 0.085, 0.52, 0.22, { flag: '#ffd36a', merlons: false });
  T(0.03, 0.12, 0.15, 0.74, 0.32, { flag: '#ff7aa8', windows: 3 });
  c.fillStyle = across(c, x, s * 0.46, STONE); c.fillRect(x - s * 0.23, y - s * 0.42, s * 0.46, s * 0.42); stones(c, x, y, s * 0.46, s * 0.42, s * 0.022, rand);
  c.fillStyle = across(c, x, s * 0.5, ROOF); c.beginPath(); c.moveTo(x - s * 0.25, y - s * 0.41); c.lineTo(x - s * 0.15, y - s * 0.55); c.lineTo(x + s * 0.15, y - s * 0.55); c.lineTo(x + s * 0.25, y - s * 0.41); c.fill();
  for (const dx of [-0.13, 0, 0.13]) windowLight(c, x + dx * s, y - s * 0.33, s * 0.035, s * 0.07);
  T(-0.12, 0.38, 0.055, 0.24, 0.15, { windows: 1, merlons: false }); T(0.13, 0.38, 0.055, 0.19, 0.14, { windows: 1, merlons: false });
  c.fillStyle = across(c, x, s * 0.86, STONE); c.fillRect(x - s * 0.42, y - s * 0.17, s * 0.84, s * 0.2); stones(c, x, y + s * 0.03, s * 0.84, s * 0.2, s * 0.022, rand);
  for (let i = 0; i < 22; i++) c.fillRect(x - s * 0.42 + i * s * 0.0388, y - s * 0.196, s * 0.024, s * 0.03);
  T(-0.4, -0.03, 0.12, 0.35, 0.21, { windows: 1, flag: '#ffd36a' }); T(0.4, -0.03, 0.12, 0.31, 0.2, { windows: 1, flag: '#ff7aa8' });
  T(-0.09, -0.03, 0.08, 0.24, 0.13, { windows: 0, merlons: false }); T(0.09, -0.03, 0.08, 0.24, 0.13, { windows: 0, merlons: false });
  glow(c, x, y - s * 0.03, s * 0.16, [255, 176, 84], 0.45); const g = c.createLinearGradient(0, y - s * 0.12, 0, y + s * 0.03); g.addColorStop(0, '#8a4a4a'); g.addColorStop(1, '#ffc268'); c.fillStyle = g; c.beginPath(); c.moveTo(x - s * 0.04, y + s * 0.03); c.lineTo(x - s * 0.04, y - s * 0.06); c.arc(x, y - s * 0.06, s * 0.04, Math.PI, 0); c.lineTo(x + s * 0.04, y + s * 0.03); c.fill();
}

function* hill(c, W, H, k, y0, height, a, b, seed) {
  const top = perColumn(height, W);
  yield* field(c, 0, y0, W, H - y0, 2, (x, y, o) => {
  const d = y - top(x); o[3] = smoothstep(-k * 0.004, k * 0.004, d + (noiseAt(x / k * 5, seed, 2) - 0.5) * k * 0.012); if (o[3] <= 0) return;
  const n = noiseAt(x / k * 1.3 + seed, y / k * 2.2, 2), slope = (top(x - k * 0.03) - top(x + k * 0.03)) / k * 5;
  const m = mix(a, b, clamp(0.42 - slope * 0.7 + (n - 0.62) * 1.1 - d / k * 0.5 + Math.exp(-d / (k * 0.03)) * 0.3)); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
  });
}

function rose(c, x, y, r, col, rand) {
  const d = mix(col, [70, 10, 60], 0.5), l = mix(col, [255, 240, 235], 0.5);
  for (let ring = 0; ring < 4; ring++) { const q = r * (1 - ring * 0.24), n = 6 - ring; for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + ring * 0.7 + rand(0.2), px = x + Math.cos(a) * q * 0.45, py = y + Math.sin(a) * q * 0.45; const g = c.createRadialGradient(px + q * 0.18, py - q * 0.22, 0, px, py, q * 0.62); g.addColorStop(0, css(l)); g.addColorStop(0.55, css(col)); g.addColorStop(1, css(d)); c.fillStyle = g; c.beginPath(); c.ellipse(px, py, q * 0.56, q * 0.48, a, 0, 7); c.fill(); } }
}

export const castleWorld = world({
  id: 'fairy-castle', icon: '🏰', name: { de: 'Märchenschloss', en: 'Fairy castle' },
  light: { ambient: [1.02, 0.96, 1.01], key: [1.0, 0.72, 0.58], dir: [0.88, -0.45], rim: 0.7, wrap: 0.35 },
  layers: {
    *far(c, W, H, k) {
      const rand = makeRandom(21);
      sky(c, W, H, [[0, '#3a3a94'], [0.25, '#7a5cc0'], [0.45, '#d984c0'], [0.6, '#ffb29a'], [0.72, '#ffdca6'], [1, '#ffe6c0']]);
      glow(c, W * 0.92, H * 0.6, k * 0.8, [255, 206, 140], 0.5);
      for (let i = 0; i < 130; i++) { const y = H * 0.42 * rand() ** 1.6; c.fillStyle = css([255, 250, 240], rand(0.25, 0.95) * (1 - y / (H * 0.45))); c.beginPath(); c.arc(rand(W), y, k * rand(0.0009, 0.0024), 0, 7); c.fill(); }
      const cloud = (x, y, s, seed, a) => cumulus(c, [[-2.1, 0.2, 0.45], [-1.2, 0.02, 0.72], [-0.3, -0.24, 0.95], [0.6, -0.1, 0.8], [1.5, 0.12, 0.55]].map(([p, q, r]) => [x + p * s, y + q * s, r * s]), { light: [255, 226, 206], shade: [168, 116, 190], sun: [0.8, 0.1], flat: y + s * 0.2, seed, alpha: a, rough: 0.7 });
      yield* cloud(W * 0.78, H * 0.3, k * 0.1, 0.35, 0.95); yield* cloud(W * 0.42, H * 0.17, k * 0.055, 0.6, 0.75); yield* cloud(W * 0.98, H * 0.45, k * 0.07, 0.15, 0.85);
      yield* hill(c, W, H, k, H * 0.45, (x) => H * 0.67 - k * 0.2 * noiseAt(x / k * 0.18 + 0.25, 0.65, 2), [148, 108, 184], [255, 190, 184], 0.1);
      yield* hill(c, W, H, k, H * 0.55, (x) => H * 0.77 - k * 0.12 * noiseAt(x / k * 0.22 + 0.6, 0.15, 0), [108, 92, 164], [230, 160, 170], 0.4);
      yield* field(c, 0, H * 0.5, W, H * 0.4, 4, (x, y, o) => { o[0] = 255; o[1] = 214; o[2] = 196; o[3] = 0.6 * noiseAt(x / k * 0.15, y / k * 0.6, 1) * Math.exp(-(((y - H * 0.73) / (k * 0.09)) ** 2)); });
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(31), x = W * (wide ? 0.19 : 0.27), y = H * (wide ? 0.72 : 0.47), s = k * (wide ? 0.54 : 0.48);
      const top = (px) => { const u = (px - x) / (k * 0.42); return Math.min(H * 0.86 - k * 0.05 * noiseAt(px / k * 0.25, 0.3, 0), y + s * 0.01 + Math.max(0, Math.abs(u) - 0.62) ** 1.3 * k * 0.5); };
      castle(c, rand, x, y, s); yield;
      yield* hill(c, W, H, k, H * 0.3, top, [44, 72, 92], [150, 176, 118], 0.7);
      // Path up to the gate.
      c.save(); c.beginPath(); const py = top(x) + 2; c.moveTo(x - s * 0.035, py); c.bezierCurveTo(x + s * 0.2, py + k * 0.1, x - s * 0.12, py + k * 0.16, x + s * 0.25, H); c.lineTo(x + s * 0.5, H); c.bezierCurveTo(x + s * 0.02, py + k * 0.17, x + s * 0.32, py + k * 0.1, x + s * 0.035, py); c.closePath(); c.fillStyle = 'rgba(255,224,190,0.7)'; c.fill(); c.restore();
      // Bushes: many small leaves, bright towards the evening sun.
      for (let i = 0; i < 40; i++) {
        const px = rand(W), base = top(px) + k * rand(0.0, 0.1), r = k * rand(0.025, 0.05); if (Math.abs(px - x) < s * 0.32) continue;
        for (let j = 0; j < 90; j++) { const a = rand(Math.PI * 2), d = Math.sqrt(rand()), lx = Math.cos(a) * d, ly = Math.sin(a) * d * 0.72, l = clamp(0.38 + lx * 0.3 - ly * 0.5 + rand(-0.14, 0.14)); c.fillStyle = css(mix([30, 54, 78], [186, 200, 128], l)); c.beginPath(); c.ellipse(px + lx * r, base + ly * r, k * 0.0055, k * 0.0035, a, 0, 7); c.fill(); }
      }
    },
    *near(c, W, H, k, wide, sheet) {
      const rand = makeRandom(14), cols = [[240, 78, 130], [255, 150, 170], [255, 206, 150]];
      for (const side of [0, 1]) {
        const X = (v) => (side ? W - v * k : v * k), edge = (v) => H - k * (0.17 * smoothstep(0.42, 0.0, v) + 0.015), rise = side ? 1 : 0.8;
        for (let i = 0; i < 240; i++) { const v = rand(-0.03, 0.4), y = H - (H - edge(v)) * rand(0, 1.08) * rise, a = rand(-Math.PI, 0), l = k * rand(0.02, 0.04); c.fillStyle = css(mix([18, 48, 56], [104, 152, 84], rand() ** 1.5)); c.save(); c.translate(X(v), y); c.rotate(a); c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(l * 0.5, -l * 0.42, l, 0); c.quadraticCurveTo(l * 0.5, l * 0.42, 0, 0); c.fill(); c.restore(); }
        for (let i = 0; i < 15; i++) { const v = rand(-0.02, 0.36); rose(c, X(v), H - (H - edge(v)) * rand(0.15, 1) * rise, k * rand(0.018, 0.033), cols[rand.int(0, 2)], rand); }
      }
      soften(sheet, k * 0.003);
    },
  },
  scene: `vec3 scene(vec2 uv, vec4 cst) {
      vec2 p = at(uv, 0.22); vec3 c = layer(u_far, p).rgb;
      float star = max(0.0, luma(c) - luma(textureLod(u_far, p, 4.0).rgb) - 0.05) * step(p.y, 0.4); c += star * (noiseTex(p * 2.3 + u_time * vec2(0.05, 0.03)).r - 0.4) * 2.5;
      vec4 m = layer(u_mid, at(uv, 0.55));
      float lamp = smoothstep(0.30, 0.65, m.r - m.b) * step(0.9, m.r); m.rgb *= 1.0 + lamp * 0.22 * (noiseTex(uv * 0.9 + vec2(u_time * 0.09, 0.0)).g - 0.5);   // candles flicker
      c = over(m, vec4(c, 1.0)).rgb;
      float fog = noiseTex(vec2(aspect(uv).x * 0.16 + u_time * 0.006, uv.y * 0.6)).r * exp(-pow((uv.y - 0.82) * 6.0, 2.0)); return mix(c, vec3(1.0, 0.82, 0.78), fog * 0.5); }`,
  front: 'vec4 front(vec2 uv, float a) { vec2 p = at(uv, 1.0); p.x += sin(u_time * 0.7 + p.y * 4.0) * 0.003 * smoothstep(1.0, 0.8, p.y); return layer(u_near, p); }',
  stage: (ctx) => {
    const star = ctx.canvas(64, 64, (c) => {
      glow(c, 32, 32, 30, [255, 214, 150], 0.7); c.fillStyle = '#fffbe8'; c.beginPath();
      for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, r = i % 2 ? 3 : 25; c.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); } c.fill();
    });
    const petal = ctx.canvas(48, 48, (c) => { const g = c.createLinearGradient(8, 8, 40, 40); g.addColorStop(0, '#ffe3e6'); g.addColorStop(1, '#f77fa4'); c.fillStyle = g; c.beginPath(); c.moveTo(24, 5); c.bezierCurveTo(48, 12, 42, 40, 24, 44); c.bezierCurveTo(8, 38, 4, 14, 24, 5); c.fill(); });
    const stars = ctx.particles({ max: 26 }), petals = ctx.particles({ max: 14 }); let a = 0, b = 0;
    return { over(f, c) {
      const u = f.unit;
      if (f.t > a) { a = f.t + ctx.rand(0.08, 0.2); const side = ctx.rand() < 0.5 ? ctx.rand(0, 0.27) : ctx.rand(0.73, 1); stars.emit({ x: side * f.w, y: ctx.rand(0.12, 0.95) * f.h, vy: -u * 0.03, size: u * ctx.rand(0.015, 0.05), life: ctx.rand(0.9, 1.8), rot: ctx.rand(0.6), alpha: 0.9 }); }
      if (f.t > b) { b = f.t + ctx.rand(0.5, 1.1); petals.emit({ x: ctx.rand(-0.1, 0.9) * f.w, y: -u * 0.03, vx: u * ctx.rand(0.03, 0.09), vy: u * ctx.rand(0.1, 0.17), size: u * ctx.rand(0.018, 0.034), life: 8, rot: ctx.rand(6), spin: ctx.rand(-1.6, 1.6), alpha: 0.9 }); }
      petals.step(f.dt, f.detail); petals.draw(c, petal);
      stars.step(f.dt, f.detail); c.globalCompositeOperation = 'lighter'; stars.draw(c, star);
    } };
  },
});
