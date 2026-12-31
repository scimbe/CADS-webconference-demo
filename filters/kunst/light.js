// Looks made of light and glass. Everything that moves here moves slowly; brightness never pulses.
import { OVAL, Ovals, SOFT, LOCAL, wide, simple } from './shared.js';

const EDGES = `${SOFT}
uniform float u_shift;
float at(vec2 p) { return mix(lum(p), softLum(p), 0.35); }
vec4 effect(vec2 uv) {
  vec2 e = u_texel * max(1.0, unit() / 480.0 * 1.2);
  float a = at(uv + e * vec2(-1, -1)), b = at(uv + e * vec2(0, -1)), c = at(uv + e * vec2(1, -1)), d = at(uv + e * vec2(-1, 0)),
        f = at(uv + e * vec2(1, 0)), g = at(uv + e * vec2(-1, 1)), h = at(uv + e * vec2(0, 1)), i = at(uv + e);
  vec2 n = vec2(c + 2.0 * f + i - a - 2.0 * d - g, g + 2.0 * h + i - a - 2.0 * b - c);
  float k = smoothstep(0.13, 0.62, length(n) / (softLum(uv) + 0.13) * 0.56);
  vec2 p = aspect(uv);
  float hue = 0.5 + 0.5 * sin(p.x * 2.1 + p.y * 2.9 + u_shift);      // travels between two neighbours, never the full rainbow
  vec3 col = mix(vec3(0.10, 0.95, 1.0), vec3(1.0, 0.18, 0.78), smoothstep(0.15, 0.85, hue));
  col = mix(col, vec3(1.0, 0.72, 0.15), 0.8 * smoothstep(0.72, 1.0, 0.5 + 0.5 * sin(p.x * 1.3 - p.y * 2.2 - u_shift * 0.7)));
  return vec4(col * k, k);
}`;
const NEON = `${SOFT}${LOCAL}
uniform sampler2D u_near; uniform sampler2D u_far;
vec4 effect(vec2 uv) {
  vec4 e = texture(u_frame, uv); vec3 near = texture(u_near, uv).rgb, far = texture(u_far, uv).rgb;
  vec3 cam = calm(uv); float l = min(luma(cam) * localGain(uv), 1.0);
  // The face stays readable in deep blue light and takes colour from the tubes next to it.
  float side = smoothstep(-0.55, 0.55, aspect(uv).x);
  vec3 lamp = mix(vec3(0.16, 0.42, 0.68), vec3(0.66, 0.20, 0.58), side);
  vec3 c = vec3(0.020, 0.016, 0.060) + lamp * (l * l * 1.5 + l * 0.50) * (1.0 - 0.45 * smoothstep(0.35, 0.95, length(aspect(uv)))) + far * (0.50 + 0.9 * l) + near * 0.95;
  c = mix(c, e.rgb * 1.05, e.a * 0.75);
  c += vec3(0.85) * smoothstep(0.55, 1.0, e.a) * 0.62;                // hot core
  return vec4(c, 1.0);
}`;

const KALEIDO = `${OVAL}
uniform vec2 u_c; uniform float u_r; uniform float u_spin; uniform float u_turn;
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Glass colours instead of skin: mirrored pieces of a face must never be recognisable as such. Everything on or near a face
// and every warm skin-like tone goes through the palette, shirts and walls keep some of their own colour.
vec3 look(vec2 p, float tone) {
  vec2 uv = p * u_texel; uv = 1.0 - abs(1.0 - mod(uv, 2.0)); vec3 c = texture(u_frame, uv).rgb;
  float l = luma(c), on = min(oval(0, uv * u_res), oval(1, uv * u_res));
  float warm = smoothstep(0.02, 0.10, c.r - c.b) * smoothstep(-0.02, 0.04, c.r - c.g);
  vec3 glass = hsv2rgb(vec3(0.46 + 0.36 * fract(tone * 0.37 + 0.12), 0.72 - 0.35 * l, 0.42 + 0.62 * l));
  return mix(c, glass, max(0.45, max(warm, smoothstep(1.7, 1.2, on))));
}
vec4 effect(vec2 uv) {
  float S = min(u_res.x, u_res.y); vec2 d = uv * u_res - u_c; float r = length(d);
  float w = PI / 5.0;                                                 // ten mirrors, five-fold flower
  vec2 q = turn(-u_spin) * d; float a = mod(atan(q.y, q.x), 2.0 * w), side = step(w, a); a = min(a, 2.0 * w - a);
  // A second pair of mirrors breaks the long wedge into facets.
  vec2 p = vec2(cos(a), sin(a)) * r; float R = S * 0.17, facet = 0.0, seam = 1e4;
  for (int i = 0; i < 5; i++) {
    vec2 n = i == 1 || i == 3 ? vec2(cos(w * 0.5), sin(w * 0.5)) : vec2(cos(w), -sin(w) * 0.2);
    float o = dot(p, n) - R * (1.0 + 0.42 * float(i)); seam = min(seam, abs(o));
    if (o > 0.0) { p -= 2.0 * o * n; facet += 1.0; }
  }
  seam = min(seam, r * min(sin(a), abs(sin(w - a))));
  vec2 s = u_c + turn(u_turn) * p * 1.9;
  vec2 ca = normalize(p + 1e-3) * S * 0.004;
  float tone = facet + side * 1.6 + 0.8 * sin(u_time * 0.12);
  vec3 c = u_detail > 0.5 ? vec3(look(s + ca, tone).r, look(s, tone).g, look(s - ca, tone).b) : look(s, tone);
  float glass = 0.90 + 0.13 * side - 0.05 * facet;
  c = mix(vec3(luma(c)), c, 1.35) * glass;
  c += vec3(0.95, 0.98, 1.0) * 0.30 * smoothstep(S * 0.0045, 0.0, seam) * smoothstep(0.0, S * 0.03, r - u_r);
  c *= 1.0 - 0.35 * smoothstep(0.45, 1.05, r / S);
  // The face itself looks through a clear round lens.
  float rim = r - u_r, inside = smoothstep(1.5, -1.5, rim);
  c *= 1.0 - 0.45 * smoothstep(S * 0.05, 0.0, rim);
  vec3 clear = texture(u_frame, uv).rgb * (1.0 - 0.30 * smoothstep(-S * 0.05, 0.0, rim));
  c = mix(c, clear, inside);
  float ring = smoothstep(S * 0.009, S * 0.006, abs(rim)), lit = 0.5 + 0.5 * dot(normalize(d + 1e-3), vec2(-0.6, -0.8));
  c = mix(c, mix(vec3(0.42, 0.27, 0.12), vec3(1.0, 0.90, 0.62), lit * lit), ring);
  return vec4(c, 1.0);
}`;

const FILM = `${SOFT}
uniform vec2 u_weave; uniform float u_level; uniform vec4 u_scratch[3]; uniform vec4 u_dust[4]; uniform float u_seed;
vec4 effect(vec2 uv) {
  float s = unit(); vec2 a = uv * u_res / s, p = uv + u_weave;
  vec3 cam = texture(u_camera, p).rgb, soft = texture(u_soft, p).rgb; float g = gain();
  // Old stock sees little red: skin turns darker, sky lighter.
  float l = dot(mix(cam, soft, 0.22), vec3(0.31, 0.57, 0.12)) * g * 1.12;
  l += 0.30 * max(dot(soft, vec3(0.3, 0.6, 0.1)) * g - 0.55, 0.0);   // light blooms
  l = clamp(l, 0.0, 1.0); l = l * l * (3.0 - 2.0 * l) * 0.55 + l * 0.45;
  l *= u_level;
  // Coarse, weak grain at 8 pictures a second: finer grain would only eat the bandwidth of the call.
  float grain = noise(a * 240.0 + u_seed * vec2(37.0, 91.0)) - 0.5;
  l += grain * 0.07 * (0.35 + l * (1.0 - l) * 2.6);
  for (int i = 0; i < 3; i++) { vec4 q = u_scratch[i]; float x = q.x + 0.004 * sin(uv.y * 5.0 + q.w * 20.0);
    float gap = smoothstep(0.25, 0.6, noise(vec2(uv.y * 6.0 + q.w * 50.0, q.w)));
    l += q.z * gap * smoothstep(q.y, 0.0, abs(uv.x - x) * u_res.x / s); }
  for (int i = 0; i < 4; i++) { vec4 q = u_dust[i]; vec2 r = a - q.xy; float an = atan(r.y, r.x);
    l -= q.w * smoothstep(q.z, q.z * 0.6, length(r) * (1.0 + 0.22 * sin(an * 2.0 + q.x * 40.0) + 0.12 * sin(an * 5.0 + q.y * 30.0))); }
  vec2 v = (uv - 0.5) * 2.0; float vig = 1.0 - 0.50 * smoothstep(0.55, 1.5, dot(v, v));
  l = clamp(l * vig, 0.0, 1.0);
  vec3 c = mix(vec3(0.075, 0.045, 0.030), vec3(0.60, 0.49, 0.37), smoothstep(0.0, 0.55, l));
  c = mix(c, vec3(1.0, 0.945, 0.82), smoothstep(0.42, 1.0, l));
  // A trace of the real colours, as if tinted by hand.
  c *= mix(vec3(1.0), clamp(soft / max(luma(soft), 0.08), 0.6, 1.5), 0.24);
  return vec4(c, 1.0);
}`;

const GLASS = `${SOFT}${OVAL}
uniform float u_n; uniform float u_sun; uniform vec4 u_spot[8]; uniform vec4 u_pose[2];
vec4 effect(vec2 uv) {
  // A face is a window of its own: its outline is a lead line, its panes are larger and move with the head, and no lead
  // runs through eyes, brows and mouth.
  vec2 px0 = uv * u_res; float o0 = oval(0, px0), o1 = oval(1, px0), on = min(o0, o1); int who = o0 < o1 ? 0 : 1;
  bool face = on < 1.0; vec4 pose = u_pose[who];
  float n = face ? unit() / pose.z * 6.0 : u_n, calmSpot = 0.0;
  if (face) for (int i = 0; i < 4; i++) { vec4 q = u_spot[who * 4 + i]; vec2 r = turn(pose.w) * (px0 - q.xy) / q.zw; calmSpot = max(calmSpot, smoothstep(1.25, 0.80, length(r))); }
  vec2 a = (face ? turn(pose.w) * (px0 - pose.xy) + 40.0 * pose.z : px0) / unit() * n, c = floor(a), f = a - c; vec2 near = vec2(0.0), to = vec2(0.0); float d1 = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 o = vec2(x, y), r = o + 0.12 + 0.76 * hash2(c + o) - f; float d = dot(r, r);
    if (d < d1) { d1 = d; to = r; near = o; } }
  float edge = 9.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 o = near + vec2(x, y), r = o + 0.12 + 0.76 * hash2(c + o) - f;
    if (dot(r - to, r - to) > 0.0001) edge = min(edge, dot(0.5 * (to + r), normalize(r - to))); }
  vec2 seed = (px0 + (face ? turn(-pose.w) * to : to) / n * unit()) * u_texel; vec2 id = c + near; float g = gain();
  vec3 cell = texture(u_soft, seed).rgb;
  vec3 local = calm(uv);
  // Flat glass, but eyes and mouth keep their own drawing.
  vec3 col = mix(cell, local, max(calmSpot, (face ? 0.62 : 0.42) + 0.35 * smoothstep(0.06, 0.18, length(local - cell)))) * (face ? 1.02 : g);
  col = clamp(mix(vec3(luma(col)), col, face ? 1.12 : 1.75), 0.0, 1.0);
  // Grey walls turn into jewel colours, skin and clothes keep their own.
  float sat = (max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b))) / max(max(col.r, max(col.g, col.b)), 0.05);
  vec3 jewel = hsv2rgb(vec3(0.47 + 0.24 * hash(id + 3.1) + 0.22 * step(0.82, hash(id + 8.7)), 0.62, 1.0)) * luma(col) * 1.55;
  if (!face) col = mix(col, min(jewel, vec3(1.0)), 0.72 * smoothstep(0.34, 0.16, sat) * (1.0 - smoothstep(0.06, 0.16, length(local - cell))));
  col = pow(col, vec3(0.92)) * (0.90 + 0.22 * hash(id));
  if (face) col = mix(col, col * (0.94 + 0.12 * hash(id)) / (0.90 + 0.22 * hash(id)), 0.8);
  else col *= 0.90 + 0.22 * fbm(uv * u_res / unit() * 9.0 + hash2(id) * 20.0);
  float beam = smoothstep(0.55, 0.0, abs(dot(aspect(uv), vec2(0.86, 0.5)) - u_sun));
  col *= 0.92 + 0.30 * beam;
  if (face) edge += calmSpot * 0.5;
  float w = face ? 0.020 : 0.036, bev = smoothstep(w + 0.16, w, edge);
  col *= 1.0 - (face ? 0.12 : 0.35) * bev;
  col += 0.20 * smoothstep(0.75, 0.95, dot(normalize(to + 1e-4), vec2(0.6, 0.8))) * bev * (0.5 + beam);
  float px = 1.4 * n / unit();
  float lead = smoothstep(w + px, w - px, edge), ink2 = smoothstep(0.06, 0.17, ink(uv, 1.7));
  vec3 metal = vec3(0.075, 0.075, 0.095) + 0.16 * smoothstep(w, 0.0, edge) * (0.4 + beam);
  lead *= face ? 0.55 : 0.88;
  float rim = abs(on - 1.0) * (on < 9.0 ? pose.z * 0.5 : 1e4) / unit(); // the lead around the face
  lead = max(lead, 0.9 * smoothstep(0.0075, 0.0045, rim) * min(1.0, u_ovalAt[who].w));
  return vec4(mix(mix(col, vec3(0.05, 0.04, 0.07), ink2 * (face ? 0.6 : 0.92)), metal, lead), 1.0);
}`;

export const light = [
  simple('neon', '🌃', 'Neon', 'Neon', {}, () => ({
    draw(f) {
      const soft = f.blurred({ radius: 0.012 });
      f.pass(EDGES, { u_soft: soft, u_shift: f.t * 0.35 });
      f.pass(NEON, { u_wide: wide(f), u_soft: soft, u_near: f.blurred({ radius: 0.016, from: 'frame', key: 'near' }), u_far: f.blurred({ radius: 0.06, from: 'frame', key: 'far' }) });
    },
    dispose() {},
  })),
  simple('kaleidoscope', '🔮', 'Kaleidoskop', 'Kaleidoscope', { face: true }, (ctx) => {
    const ovals = new Ovals(ctx), o = { stiffness: 900, damping: 58 }, x = ctx.spring(0.5, o), y = ctx.spring(0.5, o), r = ctx.spring(-0.03, { stiffness: 40, damping: 11 });
    return {
      draw(f) {
        // The lens holds the face, or both faces.
        let tx = 0.5, ty = 0.5, tr = -0.03; // nobody there: no lens
        if (f.faces.length) {
          const p = f.faces.map((q) => ({ c: q.at(0, 0, 0), s: q.size }));
          const a = p[0], b = p.at(-1), gap = Math.hypot(a.c.x - b.c.x, a.c.y - b.c.y) / 2;
          tx = (a.c.x + b.c.x) / 2 / f.w; ty = (a.c.y + b.c.y) / 2 / f.h;
          tr = Math.min(0.47, (gap + 0.86 * Math.max(a.s, b.s)) / f.unit);
        }
        x.step(tx, f.dt); y.step(ty, f.dt); r.step(tr, f.dt);
        f.pass(KALEIDO, { ...ovals.update(f.faces), u_c: [x.value * f.w, y.value * f.h], u_r: r.value * f.unit, u_spin: f.t * 0.05, u_turn: 0.9 + f.t * 0.11 });
      },
      dispose() {},
    };
  }),
  simple('old-film', '🎞️', 'Stummfilm', 'Silent film', {}, (ctx) => {
    const scratch = new Float32Array(12), dust = new Float32Array(16);
    const marks = Array.from({ length: 3 }, (_, i) => ({ born: -1, life: 0, wait: i * 1.7 + 0.5 }));
    let step = -1, seed = 0;
    return {
      draw(f) {
        marks.forEach((m, i) => { // scratches fade in, drift and fade out
          if (f.t > m.born + m.life + m.wait) Object.assign(m, { born: f.t, life: ctx.rand(1.4, 3.5), wait: ctx.rand(0.5, 3), x: ctx.rand(0.06, 0.94), v: ctx.rand(-0.02, 0.02), a: ctx.rand(-0.13, 0.15), w: ctx.rand(0.0012, 0.0026), s: ctx.rand() });
          const k = (f.t - m.born) / (m.life || 1), on = k >= 0 && k <= 1 && m.life ? Math.sin(k * Math.PI) : 0;
          scratch.set([m.x + m.v * (f.t - m.born) || 0, m.w || 0.001, on * m.a || 0, m.s || 0], i * 4);
        });
        const now = Math.floor(f.t * 8);
        if (now !== step) {
          step = now; seed = ctx.rand();
          for (let i = 0; i < 4; i++) dust.set(ctx.rand() < 0.22 ? [ctx.rand(f.w / f.unit), ctx.rand(f.h / f.unit), ctx.rand(0.003, 0.008), ctx.rand(0.25, 0.5)] : [0, 0, 0.001, 0], i * 4);
        }
        const wx = Math.sin(f.t * 5.1) * 0.0006 + Math.sin(f.t * 2.3) * 0.0008, wy = Math.sin(f.t * 6.7) * 0.0009 + Math.sin(f.t * 1.9) * 0.0012;
        f.pass(FILM, { u_soft: f.blurred({ radius: 0.03 }), u_weave: [wx, wy], u_level: 1 + 0.012 * Math.sin(f.t * 8.3) + 0.012 * Math.sin(f.t * 3.1), u_scratch: scratch, u_dust: dust, u_seed: seed });
      },
      dispose() {},
    };
  }),
  simple('stained-glass', '💠', 'Buntglas', 'Stained glass', { face: true }, (ctx) => {
    const ovals = new Ovals(ctx), spots = new Float32Array(32), pose = new Float32Array(8);
    return {
      draw(f) {
        spots.fill(1); pose.fill(1);
        f.faces.forEach((face, i) => {
          const s = face.size, n = face.at(0, 0, 0), narrow = Math.max(0.55, Math.cos(face.yaw)), L = face.anchor, open = face.expr.mouthOpen;
          const eye = (e, b) => [(e.x + b.x) / 2, (e.y + b.y) / 2, s * 0.21 * narrow, s * 0.19];
          pose.set([n.x, n.y, s, -face.roll], i * 4);
          spots.set([...eye(L.eyeL, L.browL), ...eye(L.eyeR, L.browR), L.mouth.x, L.mouth.y, s * 0.26 * narrow, s * (0.14 + 0.14 * open), L.noseTip.x, L.noseTip.y, s * 0.12, s * 0.12], i * 16);
        });
        f.pass(GLASS, { ...ovals.update(f.faces), u_spot: spots, u_pose: pose, u_soft: f.blurred({ radius: 0.012 }), u_n: 21, u_sun: 0.75 * Math.sin(f.t * 0.25) });
      },
      dispose() {},
    };
  }),
];
