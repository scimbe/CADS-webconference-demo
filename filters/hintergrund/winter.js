import { world } from './world.js';
import { sky, glow, field, noiseAt, mix, css, makeRandom, clamp, smoothstep, soften, perColumn } from './paint.js';

// Spruce with snow on its branches, painted from the top down so that lower branches lie in front.
export function spruce(c, rand, x, y, h, { dark = [18, 52, 60], light = [54, 104, 96], snow = [236, 244, 255], shade = [138, 164, 206], haze = 0, hazeColor = [190, 200, 226], load = 1 } = {}) {
  const at = (col) => mix(col, hazeColor, haze), w = h * 0.27;
  c.fillStyle = css(at([58, 44, 44])); c.fillRect(x - h * 0.014, y - h * 0.1, h * 0.028, h * 0.1);
  const rows = Math.round(clamp(h / 9, 9, 24));
  for (let i = 0; i < rows; i++) {
    const t = (i + 0.6) / rows, cy = y - h * 0.97 + t * h * 0.88, reach = w * (0.08 + 0.92 * t ** 0.92) * rand(0.88, 1.06), n = 3 + Math.round(t * 6);
    for (let j = 0; j < n; j++) for (const s of j % 2 ? [-1, 1] : [1, -1]) {
      const q = (n - j) / n, bx = x + s * reach * q, by = cy + h * (0.05 + 0.055 * q * t) + rand(-0.006, 0.006) * h, lw = h * (0.018 + 0.016 * t) * (0.8 + 0.5 * (1 - q));
      c.lineWidth = lw * 1.5; c.strokeStyle = css(at(mix(dark, light, clamp(0.35 + s * 0.28 + rand(-0.15, 0.15)))));
      c.beginPath(); c.moveTo(x + s * reach * Math.max(0, q - 0.55), cy + h * 0.005); c.quadraticCurveTo(x + s * reach * q * 0.75, cy + h * 0.012, bx, by); c.stroke();
      if (rand() < 0.86 * load) {
        const m = mix(shade, snow, clamp(0.55 + s * 0.4 + rand(-0.1, 0.1)));
        c.lineWidth = lw * 0.95; c.strokeStyle = css(at(m));
        c.beginPath(); c.moveTo(x + s * reach * Math.max(0, q - 0.42), cy - lw * 0.35); c.quadraticCurveTo(x + s * reach * q * 0.78, cy + h * 0.008 - lw * 0.4, bx - s * lw * 0.3, by - lw * 0.55); c.stroke();
      }
    }
  }
}

function* drift(c, W, H, k, height, light, dark, grid = 2) {
  const top = perColumn(height, W);
  yield* field(c, 0, H * 0.5, W, H * 0.5, grid, (x, y, o) => {
  const d = y - top(x); o[3] = smoothstep(-1.5, 1.5, d); if (o[3] <= 0) return;
  const slope = (top(x + k * 0.02) - top(x - k * 0.02)) / (k * 0.04), n = noiseAt(x / k * 0.35, y / k * 1.2, 0) - 0.5;
  const m = mix(dark, light, clamp(0.62 + slope * 1.1 - d / k * 0.55 + n * 0.35 + 0.3 * Math.exp(-d / (k * 0.018)))); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
  });
}

export const winter = world({
  id: 'winter-forest', icon: '🌲', name: { de: 'Winterwald', en: 'Snowy forest' },
  light: { ambient: [0.97, 0.98, 1.05], key: [1.0, 0.80, 0.62], dir: [0.78, -0.62], rim: 0.6, wrap: 0.3 },
  layers: {
    *far(c, W, H, k) {
      const rand = makeRandom(4);
      sky(c, W, H, [[0, '#5c7fc4'], [0.25, '#93aedf'], [0.48, '#e3c9da'], [0.62, '#ffdcc0'], [1, '#dfe4f4']]);
      glow(c, W * 0.8, H * 0.44, k * 0.7, [255, 206, 150], 0.3); glow(c, W * 0.8, H * 0.44, k * 0.12, [255, 246, 222], 0.75);
      yield* field(c, 0, 0, W, H * 0.5, 3, (x, y, o) => { const n = noiseAt(x / k * 0.14, y / k * 0.55, 0); o[0] = 255; o[1] = 224; o[2] = 222; o[3] = smoothstep(0.55, 0.85, n) * 0.55 * smoothstep(H * 0.5, H * 0.25, y); });
      const peak = perColumn((x) => H * 0.52 - k * 0.24 * noiseAt(x / k * 0.16 + 0.31, 0.2, 2) + k * 0.03 * noiseAt(x / k * 0.9, 0.5, 0), W);
      yield* field(c, 0, H * 0.2, W, H * 0.6, 2, (x, y, o) => {
        const d = y - peak(x); o[3] = smoothstep(-1, 2, d); if (o[3] <= 0) return;
        const l = clamp(0.5 + (peak(x + k * 0.03) - peak(x - k * 0.03)) / k * -4 + (noiseAt(x / k * 0.8 + y / k * 0.5, y / k * 0.9, 2) - 0.62) * 1.6);
        const m = mix(mix([96, 120, 184], [255, 232, 220], l), [226, 212, 230], smoothstep(0, k * 0.24, d)); o[0] = m[0]; o[1] = m[1]; o[2] = m[2];
      });
      for (const [base, h, haze, step] of [[0.62, 0.13, 0.78, 0.035], [0.68, 0.2, 0.58, 0.055], [0.75, 0.3, 0.34, 0.1]]) {
        for (let x = -k * 0.05; x < W + k * 0.05; x += k * step * rand(0.7, 1.4)) { spruce(c, rand, x, H * base + k * 0.03, k * h * rand(0.7, 1.15), { haze, hazeColor: [214, 208, 230], load: 0.8 }); yield; }
        const g = c.createLinearGradient(0, H * (base - 0.1), 0, H * (base + 0.05)); g.addColorStop(0, 'rgba(234,220,234,0)'); g.addColorStop(1, 'rgba(236,226,240,0.75)'); c.fillStyle = g; c.fillRect(0, H * (base - 0.1), W, H);
      }
      yield* drift(c, W, H, k, (x) => H * 0.76 + (noiseAt(x / k * 0.12, 0.9, 0) - 0.5) * k * 0.12, [255, 246, 244], [150, 172, 220]);
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(12), top = (x) => H * 0.875 + (noiseAt(x / k * 0.14 + 0.4, 0.1, 0) - 0.5) * k * 0.1;
      const trees = wide ? [[0.13, 0.62], [0.9, 0.7], [0.02, 0.92], [1.0, 1.02], [0.245, 0.4]] : [[0.2, 0.52], [0.86, 0.6], [0.02, 0.86], [1.02, 0.95]];
      for (const [x, h] of trees) { spruce(c, rand, W * x, top(W * x) + k * 0.075, k * h, { haze: 0.06 }); yield; }
      yield* drift(c, W, H, k, top, [255, 250, 250], [136, 162, 216]);
    },
    *near(c, W, H, k, wide, sheet) {
      const rand = makeRandom(8);
      const twig = (x, y, len, a, w) => { // snowy branch reaching in from the upper corner
        const ex = x + Math.cos(a) * len, ey = y + Math.sin(a) * len + len * 0.12;
        c.strokeStyle = '#33303c'; c.lineWidth = w; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo((x + ex) / 2, (y + ey) / 2 - len * 0.05, ex, ey); c.stroke();
        const along = (t) => [x + (ex - x) * t, y + (ey - y) * t - Math.sin(t * Math.PI) * len * 0.025];
        for (let i = 1; i < 11; i++) for (const s of [-1, 1]) { // side twigs with needles, snow lying on top
          const t = i / 11 + rand(-0.02, 0.02), [px, py] = along(t), l = len * 0.36 * (1.12 - t) * rand(0.8, 1.15), b = a + s * rand(0.5, 0.8), qx = px + Math.cos(b) * l, qy = py + Math.sin(b) * l + l * 0.25;
          for (let j = 0; j < 22; j++) { const q = j / 22, nx = px + (qx - px) * q, ny = py + (qy - py) * q, e = b + (j % 2 ? 0.75 : -0.75), m = len * 0.055 * (1.2 - q * 0.6);
            c.strokeStyle = css(mix([16, 50, 54], [66, 122, 98], rand())); c.lineWidth = w * 0.2; c.beginPath(); c.moveTo(nx, ny); c.lineTo(nx + Math.cos(e) * m, ny + Math.sin(e) * m + m * 0.25); c.stroke(); }
          c.strokeStyle = css(mix([188, 206, 240], [252, 253, 255], rand(0.4, 1))); c.lineWidth = w * rand(0.7, 1); c.beginPath(); c.moveTo(px, py - w * 0.4); c.quadraticCurveTo((px + qx) / 2, (py + qy) / 2 - w * 0.7, px + (qx - px) * 0.82, py + (qy - py) * 0.82 - w * 0.2); c.stroke();
        }
        c.strokeStyle = 'rgba(250,252,255,0.97)'; c.lineWidth = w * 1.1; c.beginPath(); for (let i = 0; i <= 10; i++) { const [px, py] = along(i / 11); c.lineTo(px, py - w * (0.7 + 0.25 * Math.sin(i * 2.3))); } c.stroke();
      };
      yield; twig(-k * 0.03, k * 0.02, k * 0.42, 0.28, k * 0.022); twig(-k * 0.02, k * 0.13, k * 0.24, 0.62, k * 0.016);
      twig(W + k * 0.03, -k * 0.01, k * 0.3, Math.PI - 0.5, k * 0.018);
      yield* drift(c, W, H, k, (x) => H * 1.0 - k * 0.11 * Math.abs(x / W - 0.5) * 2 + (noiseAt(x / k * 0.2, 0.55, 0) - 0.5) * k * 0.05, [255, 252, 250], [168, 190, 234]);
      soften(sheet, k * 0.006);
    },
  },
  scene: `vec3 scene(vec2 uv, vec4 cst) {
      vec3 c = layer(u_far, at(uv, 0.3)).rgb; vec2 p = aspect(uv);
      float m = noiseTex(vec2(p.x * 0.22 + u_time * 0.006, p.y * 0.7)).r * smoothstep(0.32, 0.0, abs(uv.y - 0.68)); c = mix(c, vec3(0.95, 0.90, 0.95), m * 0.65);  // mist between the trees
      c += vec3(1.0) * flakes(p, 17.0, 1.3, 0.09, 0.6, 1.0) * 0.6;
      vec4 t = layer(u_mid, at(uv, 0.65)); c = over(t, vec4(c, 1.0)).rgb;
      if (u_detail > 0.5) c = mix(c, vec3(1.0), flakes(p, 11.0, 1.15, 0.1, 0.6, 2.0) * 0.8);
      return c; }`,
  // A little snow settles on hair and shoulders during the first twenty seconds.
  person: `vec3 onPerson(vec3 c, vec3 src, vec2 uv, vec4 fld) {
      if (u_detail < 0.5) return c;
      float up = smoothstep(0.35, 0.95, -(fld.b - 0.502) * 2.0), grow = smoothstep(2.0, 22.0, u_time), rim = 1.0 - person(uv - vec2(0.0, 0.016 * grow * u_unit * u_texel.y));
      float s = smoothstep(0.35, 0.6, noiseTex(aspect(uv) * 1.7).g + 0.15 * grow) * up * rim * grow;
      return mix(c, vec3(0.95, 0.97, 1.0), s * 0.8); }`,
  front: `vec4 front(vec2 uv, float a) { vec2 p = aspect(uv); float s = flakes(p, 7.0, 0.85, 0.085, 0.75, 4.0) * (0.85 - 0.45 * a);
      if (u_detail > 0.5) s = max(s, flakes(p, 3.4, 0.6, 0.075, 0.95, 5.0) * 0.6);
      return over(vec4(s), layer(u_near, at(uv, 1.0) + vec2(0.0, sin(u_time * 0.8) * 0.0025 * step(uv.y, 0.5)))); }`,
});
