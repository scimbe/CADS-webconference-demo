import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, blade, perColumn } from './paint.js';

function* broadleaf(c, rand, x, y, h, rim) {
  const bark = c.createLinearGradient(x - h * 0.03, 0, x + h * 0.03, 0); bark.addColorStop(0, '#0a1430'); bark.addColorStop(0.6, '#1c3350'); bark.addColorStop(1, '#4a7290'); c.strokeStyle = bark; c.lineWidth = h * 0.055; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + h * 0.02, y - h * 0.3, x - h * 0.01, y - h * 0.6); c.stroke();
  const puffs = Array.from({ length: 15 }, () => { const a = rand(Math.PI * 2), d = Math.sqrt(rand()) * h * 0.3; return [x + Math.cos(a) * d, y - h * 0.68 + Math.sin(a) * d * 0.78, h * rand(0.1, 0.17)]; });
  yield* field(c, x - h * 0.55, y - h * 1.12, h * 1.1, h * 0.85, 2, (px, py, o) => {
    let q = -1, l = 0; for (let i = 0; i < puffs.length; i++) { const [bx, by, r] = puffs[i], dx = (px - bx) / r, dy = (py - by) / r, e = 1 - dx * dx - dy * dy; if (e > q) { q = e; l = clamp(0.35 + rim * dx * 0.5 - dy * 0.55); } }
    if (q < -0.75) { o[3] = 0; return; } const n = noiseAt(px / h * 2.6, py / h * 2.6, 2), m = noiseAt(px / h * 7, py / h * 7, 0); o[3] = smoothstep(-0.05, 0.12, q + (n - 0.6) * 1.1 + (m - 0.5) * 0.7);
    const k = mix([8, 18, 38], [58, 98, 128], clamp(l * 0.8 + (n - 0.6) * 0.9 + (m - 0.5) * 0.6)); o[0] = k[0]; o[1] = k[1]; o[2] = k[2];
  });
}

export const fireflies = world({
  id: 'fireflies', icon: '🌙', name: { de: 'Glühwürmchen', en: 'Fireflies' },
  light: { ambient: [0.84, 0.88, 1.02], key: [0.60, 0.74, 1.0], dir: [0.72, -0.7], rim: 0.75, wrap: 0.2 },
  layers: {
    *far(c, W, H, k, wide) {
      const rand = makeRandom(17);
      sky(c, W, H, [[0, '#0a1238'], [0.35, '#152a66'], [0.6, '#2c5590'], [0.76, '#5f93ae'], [1, '#22485c']]);
      const band = (x, y) => (x / W - 0.42) * 0.9 + (y / H - 0.3) * 0.75;
      yield* field(c, 0, 0, W, H * 0.8, 3, (x, y, o) => { // Milky Way
        const u = x / k * 0.4, v = y / k * 0.4, n = noiseAt(u, v, 0), d = noiseAt(u * 1.8 + 0.3, v * 1.8, 2), b = Math.exp(-(band(x, y) ** 2) * 46) * smoothstep(H * 0.72, H * 0.3, y), a = b * (0.35 + n) * (0.4 + 0.6 * smoothstep(0.75, 0.45, d));
        o[0] = 120 * a; o[1] = 128 * a; o[2] = 190 * a; }, 'lighter');
      for (let i = 0; i < 620; i++) { const x = rand(W), y = rand(H * 0.68); if (rand() > 0.35 + Math.exp(-(band(x, y) ** 2) * 40)) continue; c.fillStyle = css(rand.pick([[255, 255, 255], [196, 216, 255], [255, 232, 206]]), rand(0.25, 0.95) * smoothstep(H * 0.7, H * 0.35, y)); c.beginPath(); c.arc(x, y, k * rand(0.0007, 0.0019), 0, 7); c.fill(); }
      const mx = W * (wide ? 0.84 : 0.8), my = H * (wide ? 0.2 : 0.13), r = k * 0.075;
      glow(c, mx, my, k * 0.5, [150, 190, 255], 0.4); glow(c, mx, my, r * 1.9, [236, 242, 255], 0.55);
      yield* field(c, mx - r - 2, my - r - 2, r * 2 + 4, r * 2 + 4, 1, (x, y, o) => { const dx = (x - mx) / r, dy = (y - my) / r, q = Math.hypot(dx, dy), n = noiseAt(dx * 0.17 + 0.2, dy * 0.17 + 0.6, 0) * 0.7 + noiseAt(dx * 0.5, dy * 0.5, 2) * 0.3; const m = mix([196, 206, 226], [255, 253, 240], smoothstep(0.38, 0.66, n)); o[3] = smoothstep(1.01, 0.97, q); const e = 1 - 0.16 * q * q; o[0] = m[0] * e; o[1] = m[1] * e; o[2] = m[2] * e; });
      for (const [base, amp, col, seed] of [[0.7, 0.13, [46, 88, 122], 0.2], [0.77, 0.1, [28, 62, 92], 0.6]]) {
        const smooth = perColumn((x) => H * base - k * amp * noiseAt(x / k * 0.18 + seed, seed, 0), W);
        const top = perColumn((x) => smooth(x) - k * 0.03 * noiseAt(x / k * 2.4, seed, 2) - k * 0.018 * noiseAt(x / k * 9, seed, 0), W);
        yield* field(c, 0, H * 0.5, W, H * 0.5, 1.5, (x, y, o) => { const d = y - top(x); o[3] = smoothstep(-1, 1.5, d); const m = mix(col, [112, 160, 180], smoothstep(k * 0.02, k * 0.16, y - smooth(x)) * 0.6); o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; });
      }
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(5), top = perColumn((x) => H * 0.86 - k * 0.07 * noiseAt(x / k * 0.2 + 0.4, 0.8, 0), W);
      yield* broadleaf(c, rand, W * (wide ? 0.1 : 0.04), H * 0.88, k * (wide ? 0.72 : 0.62), 1);
      if (wide) yield* broadleaf(c, rand, W * 0.96, H * 0.88, k * 0.46, 1);
      yield* field(c, 0, H * 0.68, W, H * 0.32, 1.5, (x, y, o) => { const d = y - top(x), n = noiseAt(x / k * 1.4, y / k * 0.9, 0); o[3] = smoothstep(-1, 2, d); const m = mix([10, 32, 40], [70, 122, 112], clamp(0.75 * Math.exp(-d / (k * 0.05)) + (n - 0.5) * 0.7)); o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; });
      for (let i = 0; i < 420; i++) { const x = rand(W), y = top(x) + k * rand(0, 0.12), l = k * rand(0.02, 0.05); c.fillStyle = css(mix([14, 40, 46], [92, 148, 126], rand()), 0.9); blade(c, x, y + 2, x + rand(-0.5, 0.5) * l, y - l, k * 0.005, 0); }
    },
    *near(c, W, H, k, wide, sheet) {
      const rand = makeRandom(23);
      const grass = (n, far) => { for (let i = 0; i < n; i++) { const v = rand(), side = rand() < 0.5 ? 0 : 1, x = side ? W - v * v * W * 0.5 : v * v * W * 0.5, h = k * (0.07 + 0.3 * smoothstep(0.62, 0, v)) * rand(0.6, 1.15), tip = x + rand(-0.32, 0.32) * h, g = c.createLinearGradient(0, H - h, 0, H); g.addColorStop(0, css(mix([48, 96, 88], [118, 170, 132], far ? rand(0.3) : rand()))); g.addColorStop(1, '#04101a'); c.fillStyle = g; blade(c, x, H + 4, tip, H - h, k * rand(0.007, 0.014), (tip - x) * -0.3); } };
      grass(120, true); grass(110, false);
      for (let i = 0; i < 13; i++) { // daisies and bellflowers
        const side = i % 2, v = rand(0, 0.3), x = side ? W - v * k : v * k, h = k * rand(0.13, 0.29), y = H - h, r = k * rand(0.016, 0.025), tilt = rand(-0.4, 0.4);
        c.strokeStyle = '#2d5a50'; c.lineWidth = k * 0.005; c.beginPath(); c.moveTo(x - tilt * h * 0.3, H); c.quadraticCurveTo(x - tilt * h * 0.2, y + h * 0.4, x, y); c.stroke();
        c.save(); c.translate(x, y); c.rotate(tilt); c.scale(1, 0.72);
        if (i % 3) { for (let p = 0; p < 12; p++) { c.rotate(Math.PI / 6); const g = c.createLinearGradient(0, 0, r * 1.5, 0); g.addColorStop(0, '#8ea6cc'); g.addColorStop(1, '#e8f0ff'); c.fillStyle = g; c.beginPath(); c.ellipse(r * 0.95, 0, r * 0.62, r * 0.2, 0, 0, 7); c.fill(); } c.fillStyle = '#e8b64e'; c.beginPath(); c.arc(0, 0, r * 0.42, 0, 7); c.fill(); }
        else { const g = c.createLinearGradient(0, -r, 0, r * 1.6); g.addColorStop(0, '#5a62c8'); g.addColorStop(1, '#a9b4ff'); c.fillStyle = g; c.beginPath(); c.moveTo(-r * 0.4, -r * 0.6); c.quadraticCurveTo(-r * 0.9, r, -r * 1.1, r * 1.6); c.lineTo(-r * 0.4, r * 1.2); c.lineTo(0, r * 1.7); c.lineTo(r * 0.4, r * 1.2); c.lineTo(r * 1.1, r * 1.6); c.quadraticCurveTo(r * 0.9, r, r * 0.4, -r * 0.6); c.quadraticCurveTo(0, -r * 1.1, -r * 0.4, -r * 0.6); c.fill(); }
        c.restore();
      }
      soften(sheet, k * 0.003);
    },
  },
  sprites: [(c) => { glow(c, 0, 0, 0.48, [222, 255, 70], 0.85, 'source-over'); glow(c, 0, 0, 0.13, [255, 255, 214], 1, 'source-over'); }],
  scene: `vec3 scene(vec2 uv, vec4 cst) {
      vec2 p = at(uv, 0.2); vec3 c = layer(u_far, p).rgb;
      float star = max(0.0, luma(c) - luma(textureLod(u_far, p, 4.0).rgb) - 0.05) * step(p.y, 0.55); c += star * (noiseTex(p * 2.6 + u_time * vec2(0.05, 0.031)).r - 0.4) * 2.4;
      vec2 q = aspect(uv); float fog = noiseTex(vec2(q.x * 0.17 + u_time * 0.007, uv.y * 0.7)).r * exp(-pow((uv.y - 0.76) * 7.0, 2.0)); c = mix(c, vec3(0.55, 0.75, 0.84), fog * 0.75);   // ground mist
      vec2 m = at(uv, 0.6); m.x += sin(u_time * 0.6 + m.y * 7.0) * 0.0025 * smoothstep(0.8, 0.2, m.y); c = over(layer(u_mid, m), vec4(c, 1.0)).rgb;
      if (u_detail > 0.5) c = mix(c, vec3(0.42, 0.62, 0.72), noiseTex(vec2(q.x * 0.2 - u_time * 0.009, uv.y * 0.5 + 0.4)).g * exp(-pow((uv.y - 0.9) * 9.0, 2.0)) * 0.55);
      return c * (1.0 - 0.75 * cst.a) + cst.rgb; }`,
  front: `vec4 front(vec2 uv, float a) { vec2 p = at(uv, 1.0); float h = smoothstep(1.0, 0.6, p.y); p.x += (sin(u_time * 0.8 + p.x * 5.0) * 0.012 + sin(u_time * 1.7 + p.x * 13.0) * 0.004) * h; return layer(u_near, p); }`,
  stage: (ctx) => {
    const dot = ctx.canvas(96, 96, (c) => { glow(c, 48, 48, 47, [214, 235, 40], 0.8); glow(c, 48, 48, 14, [255, 255, 220], 1); });
    const flies = Array.from({ length: 18 }, (_, i) => ({ x: ctx.rand(), y: ctx.rand(0.3, 0.95), a: ctx.rand(0.2, 0.5), b: ctx.rand(0.25, 0.6), p: ctx.rand(6.3), q: ctx.rand(6.3), beat: ctx.rand(0.5, 0.9), size: ctx.rand(0.045, 0.085), front: i >= 9 }));
    const where = (q, t, s) => { // wandering, glowing up and dimming; front ones stay clear of the eyes by keeping to the sides
      const w = 0.1 * Math.sin(t * q.a + q.p) + 0.05 * Math.sin(t * q.b * 2.3 + q.q), side = q.front ? (q.x < 0.5 ? q.x * 0.62 : 1 - (1 - q.x) * 0.62) : q.x;
      return [side * s.w + w, (q.y + 0.07 * Math.sin(t * q.b + q.q) + 0.03 * Math.sin(t * q.a * 3.1)) * s.h, smoothstep(-0.35, 0.8, Math.sin(t * q.beat * 1.7 + q.p))];
    };
    return {
      act(f, s) {
        const n = [4, 6, 9][f.detail], lamps = [];
        const actors = flies.slice(0, n).map((q) => { const [x, y, l] = where(q, f.t, s); return { x, y, size: q.size * 1.1, alpha: l }; });
        for (const q of flies.slice(9)) { const [x, y, l] = where(q, f.t, s); if (l > 0.05) lamps.push([x, y, 0.17, l * 0.4, Math.abs(x / s.w - s.person.px)]); }
        lamps.sort((a, b) => a[4] - b[4]);
        return { actors, lamps: lamps.slice(0, 4).map((l) => l.slice(0, 4)) };
      },
      over(f, c, s) {
        // Dots fade over a person: on a face they would look like spots. Their light stays.
        c.globalCompositeOperation = 'lighter'; const base = c.globalAlpha;
        for (const q of flies.slice(9)) { const [x, y, l] = where(q, f.t, s), d = q.size * 1.35 * f.unit; if (l < 0.02) continue; c.globalAlpha = base * l * (1 - 0.85 * smoothstep(0.55, 0.95, s.person.at(x / s.w, y / s.h))); c.drawImage(dot, x * f.unit - d / 2, y * f.unit - d / 2, d, d); }
      },
    };
  },
});
