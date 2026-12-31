import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, blade, perColumn } from './paint.js';

const DEEP = [10, 74, 128];

function branchCoral(c, rand, x, y, len, angle, width, color, depth) {
  const ex = x + Math.cos(angle) * len, ey = y + Math.sin(angle) * len;
  const draw = (w, col, ox) => { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(x + ox, y + ox); c.lineTo(ex + ox, ey + ox); c.stroke(); };
  draw(width, css(mix(color, DEEP, 0.45)), 0); draw(width * 0.55, css(color), -width * 0.14); draw(width * 0.18, css(mix(color, [255, 255, 255], 0.5), 0.8), -width * 0.24);
  if (depth <= 0) { c.fillStyle = css(mix(color, [255, 255, 255], 0.45)); c.beginPath(); c.arc(ex, ey, width * 0.42, 0, 7); c.fill(); return; }
  for (const s of [-1, 1]) branchCoral(c, rand, ex, ey, len * rand(0.68, 0.88), angle + s * rand(0.22, 0.5), width * 0.76, color, depth - 1);
}

function* lump(c, x, y, r, color, seed, folds = 1) {
  yield* field(c, x - r * 1.1, y - r * 1.05, r * 2.2, r * 1.6, 1.5, (px, py, o) => {
    const dx = (px - x) / r, dy = (py - y) / (r * 0.82), q = Math.hypot(dx, dy), n = noiseAt(px / r * 0.4 * folds + seed, py / r * 0.4 * folds, 2);
    const l = clamp(0.62 - dy * 0.62 - dx * 0.14 + (n - 0.62) * 0.9), m = mix(mix(DEEP, color, 0.28), mix(color, [255, 255, 255], 0.22), l);
    o[0] = m[0]; o[1] = m[1]; o[2] = m[2]; o[3] = smoothstep(1.0 + (n - 0.6) * 0.12, 0.95 + (n - 0.6) * 0.12, q);
  });
}

function fan(c, rand, x, y, r, color) {
  const g = c.createRadialGradient(x, y, 0, x, y, r * 0.92); g.addColorStop(0, css(mix(color, DEEP, 0.5), 0.9)); g.addColorStop(1, css(mix(color, DEEP, 0.2), 0.5));
  c.fillStyle = g; c.beginPath(); c.moveTo(x, y); c.arc(x, y, r * 0.86, -Math.PI / 2 - 1.05, -Math.PI / 2 + 1.05); c.fill();
  for (let i = 0; i < 64; i++) {
    const a = -Math.PI / 2 + (i / 63 - 0.5) * 2.1 + rand(-0.04, 0.04), l = r * rand(0.78, 1);
    c.strokeStyle = css(mix(color, i % 3 ? DEEP : [255, 255, 255], i % 3 ? 0.18 : 0.25), 0.9); c.lineWidth = r * 0.022;
    c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + Math.cos(a) * l * 0.4, y - l * 0.55, x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke();
  }
  c.strokeStyle = css(mix(color, DEEP, 0.25), 0.55); c.lineWidth = r * 0.012;
  for (let q = 0.25; q < 1; q += 0.09) { c.beginPath(); c.arc(x, y, r * q, -Math.PI / 2 - 1.0, -Math.PI / 2 + 1.0); c.stroke(); }
}

// Fish look to the right, drawn in a box of -0.5..0.5.
function fish(body, stripe, fin, tall, pattern) {
  return (c) => {
    const shape = () => { c.beginPath(); c.moveTo(0.36, 0.01); c.bezierCurveTo(0.24, -tall, -0.08, -tall * 1.05, -0.24, -0.035); c.lineTo(-0.24, 0.035); c.bezierCurveTo(-0.08, tall * 1.05, 0.24, tall, 0.36, 0.01); c.closePath(); };
    const finFill = c.createLinearGradient(-0.45, 0, 0.1, 0); finFill.addColorStop(0, css(mix(fin, [255, 255, 255], 0.35), 0.85)); finFill.addColorStop(1, css(fin));
    c.fillStyle = finFill;
    c.beginPath(); c.moveTo(-0.21, 0); c.bezierCurveTo(-0.3, -0.04, -0.38, -0.17, -0.44, -0.16); c.quadraticCurveTo(-0.385, 0, -0.44, 0.16); c.bezierCurveTo(-0.38, 0.17, -0.3, 0.04, -0.21, 0); c.fill();
    c.beginPath(); c.moveTo(0.16, -tall * 0.6); c.quadraticCurveTo(0.02, -tall * 1.55, -0.17, -tall * 0.95); c.lineTo(-0.16, -tall * 0.25); c.fill();
    c.beginPath(); c.moveTo(0.04, tall * 0.6); c.quadraticCurveTo(-0.05, tall * 1.45, -0.17, tall * 0.9); c.lineTo(-0.14, tall * 0.25); c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.25)'; c.lineWidth = 0.006;
    for (let i = -3; i <= 3; i++) { c.beginPath(); c.moveTo(-0.26, i * 0.008); c.lineTo(-0.41, i * 0.042); c.stroke(); }
    c.save(); shape(); c.clip();
    const g = c.createLinearGradient(0, -tall, 0, tall); g.addColorStop(0, css(mix(body, DEEP, 0.3))); g.addColorStop(0.35, css(body)); g.addColorStop(0.72, css(mix(body, [255, 255, 255], 0.4))); g.addColorStop(1, css(mix(body, DEEP, 0.2)));
    c.fillStyle = g; c.fillRect(-0.5, -0.5, 1, 1);
    pattern(c, stripe, tall);
    const s = c.createRadialGradient(0.1, -tall * 0.55, 0, 0.1, -tall * 0.55, 0.22); s.addColorStop(0, 'rgba(255,255,255,0.55)'); s.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = s; c.fillRect(-0.5, -0.5, 1, 1);
    c.restore();
    c.fillStyle = css(mix(fin, [255, 255, 255], 0.2), 0.9); c.beginPath(); c.moveTo(0.1, 0.03); c.quadraticCurveTo(0.0, 0.03, -0.05, 0.12); c.quadraticCurveTo(0.05, 0.13, 0.1, 0.03); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.arc(0.235, -0.028, 0.032, 0, 7); c.fill();
    c.fillStyle = '#131a2a'; c.beginPath(); c.arc(0.243, -0.028, 0.02, 0, 7); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.arc(0.25, -0.037, 0.007, 0, 7); c.fill();
    c.strokeStyle = css(mix(body, DEEP, 0.6), 0.8); c.lineWidth = 0.008; c.beginPath(); c.arc(0.31, 0.0, 0.035, 0.6, 1.9); c.stroke();
  };
}
const bands = (list) => (c, col, tall) => { for (const [x, w] of list) { c.strokeStyle = css(col); c.lineWidth = w; c.beginPath(); c.moveTo(x + 0.02, -tall * 1.2); c.quadraticCurveTo(x - 0.035, 0, x + 0.02, tall * 1.2); c.stroke(); } };
const back = (c, col, tall) => { c.fillStyle = css(col); c.beginPath(); c.moveTo(0.3, -tall); c.bezierCurveTo(0.1, -tall * 0.2, -0.1, -tall * 0.2, -0.3, 0.01); c.lineTo(-0.3, -0.5); c.lineTo(0.3, -0.5); c.fill(); };

function turtle(c) {
  const flipper = (x, y, a, l, w) => { c.save(); c.translate(x, y); c.rotate(a); const g = c.createLinearGradient(0, 0, l, 0); g.addColorStop(0, '#7fae6a'); g.addColorStop(1, '#4b8560'); c.fillStyle = g; c.beginPath(); c.moveTo(0, -w * 0.4); c.quadraticCurveTo(l * 0.6, -w, l, w * 0.2); c.quadraticCurveTo(l * 0.5, w * 0.7, 0, w * 0.4); c.fill(); c.restore(); };
  flipper(-0.2, 0.03, 2.6, 0.17, 0.07); flipper(0.1, 0.06, 2.0, 0.3, 0.1);
  c.fillStyle = '#86b46f'; c.beginPath(); c.ellipse(0.31, -0.035, 0.09, 0.06, -0.15, 0, 7); c.fill();
  c.beginPath(); c.moveTo(0.16, -0.06); c.lineTo(0.3, -0.08); c.lineTo(0.3, 0.02); c.lineTo(0.16, 0.06); c.fill();
  const g = c.createLinearGradient(0, -0.2, 0, 0.1); g.addColorStop(0, '#b99a55'); g.addColorStop(0.6, '#7c6a3c'); g.addColorStop(1, '#4f5a40');
  c.fillStyle = g; c.beginPath(); c.moveTo(-0.27, 0.05); c.bezierCurveTo(-0.22, -0.2, 0.12, -0.24, 0.22, 0.02); c.quadraticCurveTo(0, 0.13, -0.27, 0.05); c.fill();
  c.save(); c.clip(); c.strokeStyle = 'rgba(62,54,30,0.65)'; c.lineWidth = 0.011;
  for (const x of [-0.16, -0.04, 0.08]) { c.beginPath(); c.moveTo(x + 0.03, -0.2); c.lineTo(x, -0.06); c.lineTo(x + 0.05, 0.1); c.stroke(); } c.beginPath(); c.moveTo(-0.25, -0.02); c.quadraticCurveTo(0, -0.1, 0.22, -0.03); c.stroke(); c.restore();
  c.fillStyle = '#18211c'; c.beginPath(); c.arc(0.34, -0.05, 0.013, 0, 7); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(0.344, -0.055, 0.005, 0, 7); c.fill();
}

export const underwater = world({
  id: 'underwater', icon: '🐠', name: { de: 'Unterwasser', en: 'Underwater' },
  light: { ambient: [0.95, 0.97, 1.04], key: [0.55, 0.9, 1.0], dir: [0.15, -0.99], rim: 0.6, wrap: 0.35 },
  layers: {
    *far(c, W, H, k) {
      sky(c, W, H, [[0, '#8ff0ea'], [0.12, '#4fd0dc'], [0.42, '#1c93c0'], [0.78, '#0f5f9c'], [1, '#0b4a80']]);
      glow(c, W * 0.55, -H * 0.05, k * 0.95, [210, 255, 244], 0.5);
      // Rocks, paler with distance.
      for (const [base, col, amp, seed] of [[0.62, [30, 120, 170], 0.30, 0.1], [0.74, [14, 84, 138], 0.36, 0.5]]) {
        const top = perColumn((x) => H * (base - Math.abs(x / W - 0.5) ** 1.4 * amp * 1.5) + (noiseAt(x / k * 0.3 + seed, seed, 2) - 0.5) * k * 0.3, W);
        yield* field(c, 0, H * 0.25, W, H * 0.75, 3, (x, y, o) => {
          const d = y - top(x); o[3] = smoothstep(-k * 0.012, k * 0.02, d); if (o[3] <= 0) return;
          const n = noiseAt(x / k * 0.7, y / k * 0.35 + seed, 2), l = clamp(0.6 - d / k * 0.7 + (n - 0.62) * 1.5);
          const m = mix(mix(col, [8, 60, 110], 0.45), mix(col, [150, 232, 236], 0.4), l); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
        });
      }
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(9), sand = perColumn((x) => H * 0.9 + (noiseAt(x / k * 0.22, 0.7, 0) - 0.5) * k * 0.07, W);
      yield* field(c, 0, H * 0.82, W, H * 0.18, 2, (x, y, o) => {
        const d = y - sand(x); o[3] = smoothstep(-2, 3, d); if (o[3] <= 0) return;
        const n = noiseAt(x / k * 0.5, y / k * 2.6, 2), m = mix([92, 158, 172], [222, 226, 190], clamp(0.35 + n * 0.5 + Math.exp(-d / (k * 0.03)) * 0.25)); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
      });
      const e = wide ? 1 : 0.8;
      for (const [side, m] of [[0, 1], [1, -1]]) {
        const X = (v) => (side ? W : 0) + m * v * k * e, Y = (v) => H - v * k * e;
        fan(c, rand, X(0.24), Y(0.13), k * 0.27 * e, side ? [214, 92, 168] : [236, 120, 74]);
        branchCoral(c, rand, X(0.1), Y(0.12), k * 0.085 * e, -Math.PI / 2 + m * 0.14, k * 0.03 * e, side ? [255, 170, 70] : [238, 78, 116], 4);
        yield* lump(c, X(0.33), Y(0.075), k * 0.085 * e, side ? [250, 206, 92] : [150, 116, 220], side * 0.4, 1.8);
        yield* lump(c, X(0.03), Y(0.06), k * 0.13 * e, side ? [98, 190, 160] : [240, 170, 84], 0.7 - side * 0.3, 1.4);
        yield* lump(c, X(0.19), Y(0.035), k * 0.075 * e, side ? [236, 96, 120] : [92, 200, 170], 0.2, 2.4);
        for (let i = 0; i < 6; i++) { // tube sponges
          const x = X(0.4 + i * 0.022), h = k * rand(0.05, 0.12) * e, w = k * 0.022 * e, y = Y(0.03), col = side ? [160, 120, 226] : [250, 212, 90];
          const g = c.createLinearGradient(x - w / 2, 0, x + w / 2, 0); g.addColorStop(0, css(mix(col, [255, 255, 255], 0.25))); g.addColorStop(1, css(mix(col, DEEP, 0.55)));
          c.fillStyle = g; c.beginPath(); c.roundRect(x - w / 2, y - h, w, h, w * 0.4); c.fill(); c.fillStyle = css(mix(col, DEEP, 0.75)); c.beginPath(); c.ellipse(x, y - h + w * 0.22, w * 0.36, w * 0.18, 0, 0, 7); c.fill();
        }
      }
      // Water between the lens and the reef.
      c.globalCompositeOperation = 'source-atop'; const g = c.createLinearGradient(0, H * 0.45, 0, H); g.addColorStop(0, 'rgba(36,150,190,0.5)'); g.addColorStop(1, 'rgba(16,96,150,0.12)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    },
    *near(c, W, H, k, wide, sheet) {
      const rand = makeRandom(3);
      for (const side of [0, 1]) for (let i = 0; i < 9; i++) { // kelp
        const x = side ? W - k * rand(-0.02, 0.17) : k * rand(-0.02, 0.17), h = k * rand(0.25, 0.62), sway = rand(-0.06, 0.06) * k;
        const g = c.createLinearGradient(0, H - h, 0, H); g.addColorStop(0, '#5fae5a'); g.addColorStop(0.5, '#1f7a5c'); g.addColorStop(1, '#0a3f4c'); c.fillStyle = g;
        blade(c, x, H + 5, x + sway, H - h, k * 0.03, sway * 0.8);
        for (let j = 1; j < 9; j++) { const t = j / 9.5, y = H - h * t, bx = x + sway * t * t, s = j % 2 ? 1 : -1; blade(c, bx, y, bx + s * k * 0.05, y - k * 0.05, k * 0.016, 0); }
      }
      soften(sheet, k * 0.005);
    },
  },
  sprites: [
    fish([255, 138, 40], [250, 250, 252], [255, 158, 60], 0.17, (c, s, t) => { bands([[0.15, 0.06], [-0.03, 0.065], [-0.19, 0.045]])(c, s, t); }),
    fish([70, 130, 250], [28, 40, 120], [255, 214, 70], 0.19, back),
    fish([255, 220, 84], [255, 246, 190], [255, 190, 60], 0.24, bands([[0.08, 0.05], [-0.08, 0.04]])),
    fish([238, 110, 170], [255, 214, 236], [190, 110, 230], 0.15, back),
    turtle,
  ],
  scene: `float beams(vec2 uv) { vec2 d = vec2(uv.x - 0.55 + u_shift.x, uv.y + 0.35); float an = d.x / d.y;
      float r = noiseTex(vec2(an * 0.62 + u_time * 0.008, 0.13 + u_time * 0.006)).r * noiseTex(vec2(an * 1.5 - u_time * 0.011, 0.61)).g;
      return smoothstep(0.18, 0.5, r) * smoothstep(1.05, 0.05, uv.y); }
    float web(vec2 p) { return min(noiseTex(p + u_time * vec2(0.011, 0.007)).a, noiseTex(p * 0.83 + vec2(0.37, 0.11) - u_time * vec2(0.009, -0.008)).a); }
    vec3 scene(vec2 uv, vec4 cst) {
      vec2 p = at(uv, 0.3); vec3 c = layer(u_far, p + vec2(sin(p.y * 18.0 + u_time) * 0.0012, 0.0)).rgb;
      if (u_detail > 0.5 && uv.y < 0.24) c += vec3(0.8, 1.0, 0.9) * pow(web(vec2(p.x * 0.5, 0.16 / (uv.y + 0.09))), 3.0) * smoothstep(0.24, 0.0, uv.y) * 0.8;  // surface from below
      float b = beams(uv); c = over(cst, vec4(c, 1.0)).rgb;
      vec4 m = layer(u_mid, at(uv, 0.65)); if (u_detail > 0.5) m.rgb += m.a * vec3(0.7, 0.95, 0.8) * pow(web(vec2(p.x * 0.8, p.y * 2.0)), 4.0) * 0.28;
      c = over(m, vec4(c, 1.0)).rgb;
      return 1.0 - (1.0 - c) * (1.0 - vec3(0.62, 0.95, 0.86) * b * 0.55); }`,
  person: `vec3 onPerson(vec3 c, vec3 src, vec2 uv, vec4 fld) {
      if (u_detail > 0.5) c += src * vec3(0.88, 0.95, 1.0) * pow(web(aspect(uv) * 0.42 + 0.2), 3.0) * 0.30 * smoothstep(1.0, 0.25, uv.y);  // light net
      return 1.0 - (1.0 - c) * (1.0 - vec3(0.5, 0.9, 0.85) * beams(uv) * 0.07); }`,
  front: `vec4 front(vec2 uv, float a) { vec2 p = at(uv, 1.0); float h = smoothstep(1.0, 0.35, p.y); p.x += sin(u_time * 0.9 + p.y * 5.0 + step(0.5, p.x) * 2.0) * 0.018 * h; return layer(u_near, p); }`,
  stage: (ctx) => {
    const bubble = ctx.canvas(96, 96, (c) => {
      const g = c.createRadialGradient(48, 48, 20, 48, 48, 45); g.addColorStop(0, 'rgba(210,250,255,0.05)'); g.addColorStop(0.8, 'rgba(210,250,255,0.18)'); g.addColorStop(0.96, 'rgba(240,255,255,0.75)'); g.addColorStop(1, 'rgba(240,255,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(48, 48, 45, 0, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.9)'; c.beginPath(); c.ellipse(33, 29, 9, 5.5, -0.7, 0, 7); c.fill(); c.fillStyle = 'rgba(255,255,255,0.4)'; c.beginPath(); c.arc(63, 65, 4.5, 0, 7); c.fill();
    });
    const bubbles = ctx.particles({ max: 34, drag: 0.1 }); let next = 0;
    const swim = Array.from({ length: 6 }, (_, i) => ({ cell: [0, 1, 2, 3, 1, 0][i], y: [0.3, 0.17, 0.52, 0.4, 0.23, 0.63][i], size: [0.17, 0.14, 0.16, 0.12, 0.1, 0.13][i], v: [0.05, -0.065, 0.04, -0.05, -0.062, -0.045][i], from: [0.1, 0.24, 0.72, 0.93, 0.42, 0.55][i] }));
    const cross = (from, v, w, t) => { const span = w + 0.5; return (((from * span + v * t) % span) + span) % span - 0.25; };
    return {
      act(f, s) {
        const actors = swim.map((q, i) => ({ ...q, x: cross(q.from, q.v * (1 + 0.15 * Math.sin(f.t * 0.7 + i)), s.w, f.t), y: q.y * s.h + 0.02 * Math.sin(f.t * 0.8 + i * 2), flip: q.v < 0, wave: 0.09, rot: 0.05 * Math.sin(f.t * 0.9 + i), alpha: 0.95 }));
        actors.unshift({ cell: 4, size: 0.26, x: cross(0.86, 0.022, s.w, f.t), y: s.h * 0.13 + 0.02 * Math.sin(f.t * 0.5), rot: 0.07 * Math.sin(f.t * 1.1), wave: 0.02, alpha: 0.85 });
        const t = f.t % 19 - 4; // now and then one swims past in front
        if (t > 0 && t < 9) actors.push({ cell: 0, size: 0.21, x: -0.15 + t * (s.w + 0.3) / 9, y: s.h * 0.8 + 0.03 * Math.sin(t * 1.4), rot: 0.08 * Math.cos(t * 1.4), wave: 0.1, front: true });
        return { actors };
      },
      over(f, c) {
        if (f.t > next) { next = f.t + ctx.rand(0.12, 0.4); const x = ctx.rand() < 0.5 ? ctx.rand(0, 0.3) : ctx.rand(0.7, 1); bubbles.emit({ x: x * f.w, y: f.h * 1.03, vy: -f.unit * ctx.rand(0.16, 0.34), size: f.unit * (0.012 + 0.05 * ctx.rand() ** 3), life: ctx.rand(3, 5.5), alpha: 0.85 }); }
        bubbles.step(f.dt, f.detail);
        for (const p of bubbles.pool) if (p.on) p.vx = Math.sin(p.age * 3 + p.size) * f.unit * 0.025;
        bubbles.draw(c, bubble);
      },
    };
  },
});
