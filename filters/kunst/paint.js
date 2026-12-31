// Drawn and painted looks. All patterns stand still on the picture, so nothing crawls or flickers over a face.
import { SOFT, LOCAL, wide, simple } from './shared.js';

const COMIC = `${SOFT}
float band(float l) { // three washes with soft steps
  return 0.20 + 0.26 * smoothstep(0.19, 0.27, l) + 0.27 * smoothstep(0.40, 0.49, l) + 0.24 * smoothstep(0.69, 0.77, l);
}
vec4 effect(vec2 uv) {
  float g = gain();
  vec3 c = min(calm(uv) * g, vec3(1.0)); float l = max(luma(c), 0.02);
  float b = band(l);
  vec3 flat3 = c * mix(1.0, b / l, 0.72);
  flat3 = max(mix(vec3(luma(flat3)), flat3, 1.42), 0.0);
  // Printed dots: ink dots in the shadow, paper dots just below the light.
  float n = 78.0 + 14.0 * step(0.5, u_detail);
  vec2 q = fract(turn(0.6) * aspect(uv) * n) - 0.5; float d = length(q), soft = 1.6 * n / unit();
  float dark = smoothstep(0.50, 0.12, l) * 0.46;
  flat3 *= 1.0 - 0.34 * smoothstep(soft, -soft, d - dark) * step(0.02, dark);
  float lite = smoothstep(0.52, 0.72, l) * (1.0 - smoothstep(0.70, 0.76, l)) * 0.36;
  flat3 = mix(flat3, vec3(1.0, 0.98, 0.92), 0.38 * smoothstep(soft, -soft, d - lite) * step(0.02, lite));
  float line = smoothstep(0.07, 0.17, ink(uv, 1.25));
  float black = smoothstep(0.15, 0.09, l);
  return vec4(mix(flat3, vec3(0.07, 0.05, 0.13), max(line, black * 0.85)), 1.0);
}`;

// Four overlapping quarter discs; the calmest one wins. Gives flat brush dabs with clean borders.
const DABS = `${SOFT}
uniform float u_size;
vec4 effect(vec2 uv) {
  float s = unit();
  vec2 wob = (vec2(noise(uv * u_res / s * 26.0), noise(uv * u_res / s * 26.0 + 31.7)) - 0.5) * 0.006 * s * u_texel;
  vec2 p = uv + wob, e = u_texel * s * u_size;
  vec3 mid = texture(u_camera, p).rgb, sum = vec3(0.0); float w = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 x = k == 0 ? vec2(1, 0) : k == 1 ? vec2(0, 1) : k == 2 ? vec2(-1, 0) : vec2(0, -1), y = vec2(-x.y, x.x);
    vec3 a = texture(u_camera, p + e * (x * 0.45 + y * 0.35)).rgb, b = texture(u_camera, p + e * (x * 1.0 + y * 0.15)).rgb,
         c = texture(u_camera, p + e * (x * 0.75 + y * 0.8)).rgb;
    vec3 m = (mid * 0.6 + a + b + c) / 3.6;
    vec3 v = (mid - m) * (mid - m) * 0.6 + (a - m) * (a - m) + (b - m) * (b - m) + (c - m) * (c - m);
    float q = 1.0 / (0.0006 + dot(v, vec3(1.0))); q *= q;
    sum += m * q; w += q;
  }
  sum /= w;
  return vec4(sum, luma(sum)); // alpha: brightness for the next pass
}`;
const WATERCOLOR = `${SOFT}
vec4 effect(vec2 uv) {
  float s = unit(); vec2 a = uv * u_res / s; vec2 e = u_texel * s / 480.0 * 1.6;
  vec4 f = texture(u_frame, uv); float g = gain();
  float l = min(f.a * g, 1.0);
  // Pigment gathers at the rim of every wash.
  float dx = texture(u_frame, uv + vec2(e.x, 0)).a - texture(u_frame, uv - vec2(e.x, 0)).a;
  float dy = texture(u_frame, uv + vec2(0, e.y)).a - texture(u_frame, uv - vec2(0, e.y)).a;
  float rim = smoothstep(0.03, 0.22, length(vec2(dx, dy)) * g);
  vec3 c = min(f.rgb * g, vec3(1.0));
  float washes = 0.5 * (l + (floor(l * 6.0) + smoothstep(0.25, 0.75, fract(l * 6.0))) / 6.0);
  c *= washes / max(l, 0.03);
  c = clamp(mix(vec3(luma(c)), c, 1.5), 0.02, 1.0);
  float flow = fbm(a * 3.1), grain = noise(a * 210.0) * 0.55 + noise(a * 95.0 + 9.0) * 0.45;
  float density = 0.28 + 0.52 * flow + 0.50 * rim + 0.22 * (grain - 0.5);
  vec3 paint = pow(c, vec3(density));
  // A fine brush sets the features again, so that eyes and mouth stay alive.
  float fine = smoothstep(0.06, 0.34, ink(uv, 1.3));
  paint = mix(paint, paint * vec3(0.30, 0.24, 0.32), fine * 0.9);
  float white = smoothstep(0.03, 0.14, lum(uv) - f.a); paint = mix(paint, vec3(1.0), white * 0.6);
  vec3 paper = vec3(0.988, 0.976, 0.945) * (0.985 + 0.035 * (noise(a * 150.0) - 0.5));
  // Highlights stay bare paper; towards the border the brush runs dry.
  float bare = smoothstep(0.80, 1.0, l) * 0.55;
  vec2 b = min(uv, 1.0 - uv) * u_res / s;
  float border = smoothstep(0.012, 0.05, min(b.x, b.y) + (fbm(a * 7.0) - 0.5) * 0.10);
  float pool = border * (1.0 - smoothstep(0.35, 1.0, border)) * 0.35;
  paint *= 1.0 - pool;
  return vec4(paper * mix(vec3(1.0), paint, border * (1.0 - bare)), 1.0);
}`;

const PENCIL = `${SOFT}${LOCAL}
// One layer of strokes at angle a: long along the stroke, thin across, gently bent, with uneven pressure.
float strokes(vec2 p, float a, float k) {
  vec2 q = turn(a) * p; q.y += 0.005 * sin(q.x * 11.0 + k) + 0.012 * noise(q * vec2(2.5, 6.0) + k);
  float line = noise(vec2(q.x * 6.0 + k, q.y * 165.0)) * 0.6 + noise(vec2(q.x * 11.0, q.y * 300.0) + k) * 0.4;
  return smoothstep(0.24, 0.76, line);
}
vec4 effect(vec2 uv) {
  float s = unit(); vec2 a = uv * u_res / s; float g = localGain(uv);
  float l = min(luma(calm(uv)) * g, 1.0), tone = 1.0 - l;
  float grain = noise(a * 290.0);
  // Three crossing layers, each starts at a darker tone. Light parts stay paper.
  float h = 0.62 * smoothstep(0.24, 0.80, tone) * mix(0.30, 1.0, strokes(a, 0.80, 3.0));
  h += 0.44 * smoothstep(0.42, 0.88, tone) * strokes(a, -0.35, 17.0);
  if (u_detail > 0.5) h += 0.34 * smoothstep(0.62, 0.95, tone) * strokes(a, 0.25, 41.0);
  h *= 0.70 + 0.55 * grain;
  float line = smoothstep(0.03, 0.20, ink(uv, 1.1)) * (0.78 + 0.35 * grain);
  float lead = clamp(1.0 - (1.0 - min(h, 1.0)) * (1.0 - min(line, 1.0)), 0.0, 1.0);
  vec3 paper = vec3(0.970, 0.957, 0.922) * (0.99 + 0.045 * (noise(a * 130.0) - 0.5));
  // A breath of coloured pencil keeps lips, eyes and clothes alive.
  vec3 cam = min(texture(u_soft, uv).rgb * g, vec3(1.0)); vec3 tint = cam / max(luma(cam), 0.06);
  paper *= mix(vec3(1.0), clamp(tint, 0.55, 1.30), 0.30 * smoothstep(0.10, 0.5, tone) * (0.6 + 0.8 * strokes(a, 0.80, 3.0)));
  return vec4(mix(min(paper, vec3(1.0)), vec3(0.16, 0.16, 0.19), lead * 0.94), 1.0);
}`;

// 35 colours: four ramps for skin and wood from very light to very dark, the rest for clothes, plants and rooms.
const PALETTE = ['14101f', '2b2138', '45283c', '663931', '8a4a34', 'a9643f', 'b8744a', 'c98455', 'd89666', 'e0a878', 'eab98c', 'f2c9a0', 'fbe6cd',
  'ffffff', 'cfd6e0', '9aa5b8', '6d7689', '474f66', '2c3350', '3451a4', '4f86dd', '6fc0ee', 'bfeaf2',
  '1f5a4c', '37905a', '74c15a', 'c5e07a', 'f7e26b', 'f4ab3c', 'e2703a', 'c93f46', '8c2a4c', 'e8798f', 'a45bb0', '5d3f8e'];
function lookup() { // 32 x 32 x 32 table with the nearest palette colour, compared the way eyes do (OKLab)
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lab = (r, g, b) => {
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122 * R + 0.5363 * G + 0.0515 * B), m = Math.cbrt(0.2119 * R + 0.6807 * G + 0.1074 * B), s = Math.cbrt(0.0883 * R + 0.2817 * G + 0.63 * B);
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  const rgb = PALETTE.map((h) => [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16))), labs = rgb.map((c) => lab(...c.map((v) => v / 255)));
  const N = 32, data = new Uint8Array(N * N * N * 4);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const c = lab(r / 31, g / 31, b / 31);
    let best = 0, dist = Infinity;
    labs.forEach((p, i) => { const d = (p[0] - c[0]) ** 2 + 1.6 * ((p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2); if (d < dist) { dist = d; best = i; } });
    data.set([...rgb[best], 255], (g * N * N + b * N + r) * 4);
  }
  return { width: N * N, height: N, data };
}
const PIXEL = `${SOFT}
uniform sampler2D u_lut; uniform float u_cell;
vec3 cellAt(vec2 id) {
  vec2 p = (id + 0.5) * u_cell * u_texel, e = u_cell * u_texel * 0.27;
  return (texture(u_camera, p + e).rgb + texture(u_camera, p - e).rgb + texture(u_camera, p + vec2(e.x, -e.y)).rgb + texture(u_camera, p + vec2(-e.x, e.y)).rgb) * 0.25;
}
float bayer(vec2 i) { i = mod(i, 4.0); vec2 a = mod(i, 2.0), b = floor(i * 0.5);
  float x = a.x + a.y - 2.0 * a.x * a.y, y = b.x + b.y - 2.0 * b.x * b.y;
  return (8.0 * x + 4.0 * a.y + 2.0 * y + b.y + 0.5) / 16.0 - 0.5; }
vec4 effect(vec2 uv) {
  vec2 id = floor(uv * u_res / u_cell); float g = max(gain(), 1.0);   // never darker: with few colours skin would turn a different tone
  vec3 c = cellAt(id); float l = luma(c), s = softLum((id + 0.5) * u_cell * u_texel);
  c = min(c * g, vec3(1.0));
  c = clamp(mix(vec3(luma(c)), c, 1.12) + clamp(l - s, -0.25, 0.05) * 1.2, 0.0, 1.0);   // colour up, features crisper
  c = clamp((c - 0.5) * 1.08 + 0.5 + bayer(id) * 0.036, 0.0, 1.0);
  vec3 k = floor(c * 31.0 + 0.5);
  vec3 o = texture(u_lut, vec2((k.b * 32.0 + k.r + 0.5) / 1024.0, (k.g + 0.5) / 32.0)).rgb;
  // Each tile catches a little light at the top left, like a screen of tiny lamps.
  vec2 q = fract(uv * u_res / u_cell);
  if (u_cell > 4.5) o *= 1.0 + 0.03 * step(max(q.x, q.y), 0.82) - 0.05 * step(0.82, max(q.x, q.y));
  return vec4(o, 1.0);
}`;

// Four prints side by side. Tones become ink colours, the wall behind the person becomes one flat colour.
const POP = `${SOFT}${LOCAL}
uniform vec3 u_ink[20];
vec4 effect(vec2 uv) {
  vec2 t = floor(uv * 2.0), q = fract(uv * 2.0); int k = int(t.x + 2.0 * t.y) * 5;
  vec2 p = (q - 0.5) * 0.80 + vec2(0.5, 0.48);
  float l = min(luma(calm(p)) * localGain(p), 1.0), who = person(p);
  vec2 g = turn(0.785) * (uv * u_res / unit()) * 62.0; float d = length(fract(g) - 0.5), s = 124.0 / unit();
  vec3 c = mix(u_ink[k + 1], u_ink[k + 2], smoothstep(0.30, 0.35, l));
  c = mix(c, u_ink[k + 3], smoothstep(0.60, 0.65, l));
  c = mix(c, u_ink[k + 2], 0.8 * smoothstep(s, -s, d - 0.42 * smoothstep(0.78, 0.62, l)) * step(0.62, l) * step(l, 0.78));
  c = mix(c, u_ink[k], max(smoothstep(0.20, 0.15, l), smoothstep(0.07, 0.17, ink(p, 1.7))));
  float hasMask = step(0.5, u_hasMask);
  float dots = 0.38 * (1.0 - 0.9 * q.y);
  vec3 wall = mix(u_ink[k + 4], mix(u_ink[k + 4], vec3(1.0), 0.35), smoothstep(s, -s, d - dots));
  c = mix(c, wall, hasMask * (1.0 - smoothstep(0.35, 0.65, who)));
  // Dark contour around the cut-out and thin white gutters between the prints.
  c = mix(c, u_ink[k], hasMask * smoothstep(0.25, 0.5, who) * smoothstep(0.75, 0.5, who));
  vec2 m = abs(uv - 0.5) * u_res / unit();
  return vec4(mix(vec3(0.99, 0.98, 0.95), c, smoothstep(0.004, 0.006, min(m.x, m.y))), 1.0);
}`;
const hex = (list) => list.flatMap((h) => [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16) / 255));
const POP_INK = hex([ // line, shadow, middle, light, wall
  '2a1247', 'e5337a', 'ff8fae', 'ffe9c9', '19b8c9',
  '10264f', '1f7ae0', '6fd0f2', 'fdf6d8', 'ffb400',
  '3b0f3a', 'f0592b', 'ffb03a', 'fff1b8', '8e4bd0',
  '0f3a3c', '12a08a', '9be26a', 'f8fbd2', 'f2518a']);

export const paint = [
  simple('comic', '💥', 'Comic', 'Comic', {}, () => ({
    draw(f) { f.pass(COMIC, { u_soft: f.blurred({ radius: 0.010 }) }); },
    dispose() {},
  })),
  simple('watercolor', '🎨', 'Aquarell', 'Watercolour', {}, () => ({
    draw(f) {
      const soft = f.blurred({ radius: 0.016 });
      f.pass(DABS, { u_soft: soft, u_size: 0.0105 });
      f.pass(WATERCOLOR, { u_soft: soft });
    },
    dispose() {},
  })),
  simple('pencil', '✏️', 'Bleistift', 'Pencil', {}, () => ({
    draw(f) { f.pass(PENCIL, { u_wide: wide(f), u_soft: f.blurred({ radius: 0.012 }) }); },
    dispose() {},
  })),
  simple('pixel-art', '👾', 'Pixel', 'Pixels', {}, (ctx) => {
    const lut = ctx.gfx.texture(lookup(), { nearest: true });
    return {
      draw(f) { f.pass(PIXEL, { u_lut: lut, u_cell: Math.max(3, Math.round(f.unit / 100)), u_soft: f.blurred({ radius: 0.02 }) }); },
      dispose() {},
    };
  }),
  simple('pop-art', '🟪', 'Pop-Art', 'Pop art', { mask: true }, () => ({
    draw(f) { f.pass(POP, { u_wide: wide(f), u_ink: POP_INK, u_soft: f.blurred({ radius: 0.014 }) }); },
    dispose() {},
  })),
];
