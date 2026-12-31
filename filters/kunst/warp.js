// Funny shapes. One own warp pass instead of f.warp(): it knows tilted ellipses, separate stretch in width and height,
// and a flat core, so that an enlarged eye stays an eye instead of turning into a cone.
import { simple } from './shared.js';

const MAX = 8;
const MORPH = `
// Where the picture is read for a point at radius d. Even core, then a smooth curve that meets the untouched picture at 1
// with matching slope. It always rises, so nothing folds over, as long as core < 0.8 * scale.
float reach(float d, float core, float scale) {
  if (d < core) return 1.0 / scale;
  float w = 1.0 - core, t = (d - core) / w, u = 1.0 - t;
  return (core / scale * (1.0 + 2.0 * t) * u * u + w / scale * t * u * u + t * t * (3.0 - 2.0 * t) - w * t * t * u) / d;
}
uniform int u_n; uniform vec4 u_a[${MAX}]; uniform vec4 u_b[${MAX}]; uniform vec4 u_c[${MAX}];
vec4 effect(vec2 uv) {
  vec2 p = uv * u_res;
  for (int i = 0; i < u_n; i++) {
    vec4 a = u_a[i], b = u_b[i], c = u_c[i]; vec2 r = p - a.xy; r = vec2(dot(r, c.xy), dot(r, vec2(-c.y, c.x)));
    vec2 q = r / a.zw; bool boxy = b.z < 0.0; b.z = abs(b.z);
    float d = boxy ? sqrt(length(q * q)) : length(q);                    // boxy: a rounded square instead of an ellipse
    if (d < 1.0) { float k = 1.0 - smoothstep(b.z, 1.0, d);
      r *= vec2(reach(d, b.z, c.z), reach(d, b.z, c.w)); float t = c.x, s = c.y, w = -b.w * k; t = c.x * cos(w) - c.y * sin(w); s = c.y * cos(w) + c.x * sin(w);
      p = a.xy + vec2(r.x * t - r.y * s, r.x * s + r.y * t) - b.xy * k; }
  }
  uv = p * u_texel; uv = 1.0 - abs(1.0 - mod(uv, 2.0));                // mirrored beyond the border, never smeared
  return texture(u_frame, uv);
}`;

// Collects the bulges of one frame. x, y, rx, ry, dx, dy in pixels, core 0..1 (negative: rounded square), twist and roll in radians.
class Morph {
  constructor() { this.a = new Float32Array(MAX * 4); this.b = new Float32Array(MAX * 4); this.c = new Float32Array(MAX * 4); this.n = 0; }

  add(x, y, rx, ry, { sx = 1, sy = sx, dx = 0, dy = 0, core = 0.35, twist = 0, roll = 0 }) {
    if (this.n >= MAX) return;
    const i = this.n++ * 4;
    this.a[i] = x; this.a[i + 1] = y; this.a[i + 2] = Math.max(1, rx); this.a[i + 3] = Math.max(1, ry);
    this.b[i] = dx; this.b[i + 1] = dy; this.b[i + 2] = core; this.b[i + 3] = twist;
    this.c[i] = Math.cos(roll); this.c[i + 1] = Math.sin(roll); this.c[i + 2] = Math.max(0.2, sx); this.c[i + 3] = Math.max(0.2, sy);
  }

  run(f) {
    if (this.n) f.pass(MORPH, { u_n: this.n, u_a: this.a, u_b: this.b, u_c: this.c });
    this.n = 0;
  }
}

// Per-face state that starts fresh for every newly found face.
const perFace = (make) => {
  const slots = [null, null];
  return (face) => { let s = slots[face.slot]; if (!s || s.id !== face.id) { s = slots[face.slot] = make(face); s.id = face.id; } return s; };
};
const narrow = (face) => Math.max(0.6, Math.cos(face.yaw)); // a turned face is narrower in the picture

const bigEyes = (ctx) => {
  const morph = new Morph(), state = perFace(() => ({ pop: ctx.spring(0, { stiffness: 130, damping: 9 }) }));
  return {
    draw(f) {
      for (const face of f.faces) {
        const { size, roll, presence: on } = face, e = face.expr;
        // Surprise makes them pop out, a laugh squeezes them a little.
        const pop = Math.max(0, state(face).pop.step(1 + 0.42 * Math.max(e.browUp, e.mouthOpen * 0.7) - 0.18 * e.smile, f.dt)) * on;
        const w = narrow(face), m = face.at(0, 0.32, 0.5);
        morph.add(m.x, m.y, size * 0.27 * w, size * 0.19, { sx: 1 - 0.32 * on, core: 0.3, roll });
        for (const eye of [face.anchor.eyeL, face.anchor.eyeR]) morph.add(eye.x, eye.y, size * 0.31 * w, size * 0.31, { sx: 1 + 0.95 * pop, sy: 1 + 1.25 * pop, core: 0.52, roll });
      }
      morph.run(f);
    },
    dispose() {},
  };
};

const bigMouth = (ctx) => {
  const morph = new Morph(), state = perFace(() => ({ k: ctx.spring(0, { stiffness: 150, damping: 10 }) }));
  return {
    draw(f) {
      for (const face of f.faces) {
        const { size, roll, presence: on } = face, e = face.expr;
        // Hardly anything at rest: the joke is what the mouth does.
        const k = Math.max(0, state(face).k.step(0.12 + 1.3 * Math.max(e.mouthOpen, e.smile * 0.65), f.dt)) * on, w = narrow(face);
        const m = face.anchor.mouth;
        morph.add(m.x, m.y, size * 0.44 * w, size * (0.31 + 0.10 * e.mouthOpen), { sx: 1 + 0.95 * k, sy: 1 + 0.80 * k, core: 0.55, roll });
        for (const eye of [face.anchor.eyeL, face.anchor.eyeR]) morph.add(eye.x, eye.y, size * 0.2 * w, size * 0.17, { sx: 1 - 0.18 * Math.min(1, k), core: 0.3, roll });
      }
      morph.run(f);
    },
    dispose() {},
  };
};

const balloon = (ctx) => {
  const morph = new Morph();
  const state = perFace(() => ({ air: ctx.spring(0, { stiffness: 38, damping: 5.2 }), lag: ctx.spring(0, { stiffness: 30, damping: 3.2 }), x: null }));
  const gloss = ctx.canvas(256, 256, (c) => {
    const spot = (x, y, rx, ry, rot, a) => {
      c.save(); c.translate(x, y); c.rotate(rot); c.scale(rx, ry);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.45, `rgba(255,255,255,${a * 0.72})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(-1, -1, 2, 2); c.restore();
    };
    spot(82, 66, 46, 21, -0.75, 0.85); spot(52, 112, 13, 9, -1.1, 0.7);
    // Light that shines back from below, along the round edge.
    c.save(); c.beginPath(); c.arc(128, 128, 112, 0.35, 1.25); c.lineWidth = 9; c.lineCap = 'round'; c.strokeStyle = 'rgba(255,255,255,0.20)'; c.stroke(); c.restore();
  });
  return {
    draw(f) {
      const shine = [];
      for (const face of f.faces) {
        const { size, roll, presence: on } = face, e = face.expr, s = state(face);
        // Blowing up the cheeks or opening the mouth pumps, otherwise it bobs gently.
        const air = Math.max(0, s.air.step(1 + 0.45 * Math.max(e.cheekPuff, e.mouthOpen, e.pucker * 0.6) + 0.035 * Math.sin(f.t * 1.7), f.dt)) * on;
        const c = face.at(0, -0.10 + 0.11 * e.mouthOpen, 0), n = face.at(0, 0.86, -0.05), x = c.x / f.unit;
        if (s.x === null) { s.x = x; s.lag.value = x; }
        const sway = ctx.clamp((s.lag.step(x, f.dt) - x) * f.unit / size, -0.22, 0.22) + 0.03 * Math.sin(f.t * 1.1);
        // The balloon stays in the picture and leaves room for a second head beside it.
        let room = 1.75;
        for (const o of f.faces) if (o !== face) room = ctx.clamp((Math.hypot(o.anchor.center.x - c.x, o.anchor.center.y - c.y) - o.size * 0.80) / size, 0.80, room);
        const sx = Math.min(1 + 0.50 * air, Math.max(1.02, room * 1.18)), sy = Math.min(1 + 0.42 * air, sx + 0.12, Math.max(1.05, 0.94 * f.h / (1.56 * size))), up = size * 0.62 * (sy - 1);
        const dx = Math.sin(roll) * up + sway * size, high = c.y - Math.cos(roll) * up - size * 0.78 * sy;
        const down = ctx.clamp(f.h * 0.02 - high, 0, size * 0.42), dy = Math.min(-Math.cos(roll) * up + down, c.y * (sy - 1)); // never pulls in what lies above the picture
        const pinch = 0.38 * Math.min(1.2, air) * (1 - 2 * down / size) * (1 - 0.8 * e.mouthOpen); // no thin neck where the chin is
        morph.add(n.x, n.y, size * 0.75, size * 0.42, { sx: 1 - pinch, sy: 1, core: 0.25, roll });
        morph.add(c.x + dx, c.y + dy, size * room, size * (1.9 + 0.25 * e.mouthOpen), { sx, sy, dx, dy, core: 0.66, roll, twist: sway * 0.5 });
        shine.push([c.x + dx, c.y + dy, size * 0.60 * sx, size * 0.76 * sy, roll, Math.min(1, air) * on]);
      }
      morph.run(f);
      for (const [x, y, rx, ry, roll, a] of shine) {
        const c = f.ctx; c.save(); c.translate(x, y); c.rotate(roll * 0.6); c.globalAlpha = 0.55 * a;
        c.drawImage(gloss, -rx, -ry, rx * 2, ry * 2); c.restore();
      }
    },
    dispose() {},
  };
};

const wobble = (ctx) => {
  const morph = new Morph(), soft = { stiffness: 95, damping: 4.2 }, slow = { stiffness: 60, damping: 3.4 };
  const state = perFace(() => ({ x: null, sx: ctx.spring(0, soft), sy: ctx.spring(0, soft), tx: ctx.spring(0, slow), ty: ctx.spring(0, slow), r: ctx.spring(0, slow), kick: ctx.spring(0, { stiffness: 120, damping: 4 }) }));
  return {
    draw(f) {
      for (const face of f.faces) {
        const { size, roll, presence: on } = face, s = state(face), k = f.unit;
        const c = face.at(0, -0.02, 0), top = face.at(0, -0.62, 0), x = c.x / k, y = c.y / k;
        if (s.x === null) { s.x = 1; s.sx.value = s.tx.value = x; s.sy.value = s.ty.value = y; s.r.value = roll; }
        const lim = (v, m) => m * Math.tanh(v / m);
        const lx = lim((s.sx.step(x, f.dt) - x) * k / size, 0.30), ly = lim((s.sy.step(y, f.dt) - y) * k / size, 0.24);
        const ux = lim((s.tx.step(x, f.dt) - x) * k / size, 0.34), uy = lim((s.ty.step(y, f.dt) - y) * k / size, 0.24);
        if (face.trigger.mouthOpen.justOn || face.trigger.browUp.justOn) s.kick.velocity += 5;
        const jolt = s.kick.step(0, f.dt), twist = lim(s.r.step(roll, f.dt) - roll, 0.35);
        const idle = 0.045 * Math.sin(f.t * 5.2), squash = ctx.clamp(idle + jolt * 0.55 + ly * 0.55, -0.32, 0.32);
        // Cheeks and chin swing against each other, the top of the head trails behind.
        const w = 0.06 * Math.sin(f.t * 5.2 + 1.2) + jolt * 0.3;
        for (const [side, a] of [[-1, face.anchor.cheekL], [1, face.anchor.cheekR]]) morph.add(a.x, a.y, size * 0.34, size * 0.36, { sx: 1 + (w * side + 0.10 + Math.abs(lx) * 0.8) * on, dx: size * 0.03 * Math.sin(f.t * 5.2) * on, core: 0.2, roll });
        morph.add(top.x, top.y, size * 0.8, size * 0.62, { dx: size * (ux * 0.55 + 0.035 * Math.sin(f.t * 2.6)) * on, dy: size * uy * 0.4 * on, core: 0.1, roll });
        morph.add(c.x, c.y, size * 1.15, size * 1.28, { sx: 1 + (0.10 + squash) * on, sy: 1 + (0.10 - squash) * on, dx: size * lx * 0.8 * on, dy: size * ly * 0.8 * on, core: 0.45, twist: twist * on, roll });
      }
      morph.run(f);
    },
    dispose() {},
  };
};

// Curved mirror: width and height are stretched in slow waves that glide from one shape to the next.
const MIRROR = `
uniform vec4 u_k; uniform float u_phase;
vec4 effect(vec2 uv) {
  vec2 p = uv - 0.5; float y = uv.y * 2.0 * PI, x = uv.x * 2.0 * PI;
  float bend = u_k.x * sin(y * 0.95 + u_phase) + u_k.y * sin(y * 1.75 - u_phase * 0.7);
  float wide = exp(-bend);                                             // above 1 squeezes, below 1 widens
  float sway = u_k.z * sin(y * 0.8 + u_phase * 1.3);
  vec2 q = vec2(p.x * wide + sway * (1.0 - 4.0 * p.x * p.x), p.y + u_k.w * sin(y + u_phase * 0.8) * 0.16);
  vec2 s = 1.0 - abs(1.0 - mod(q + 0.5, 2.0));
  vec3 c = texture(u_frame, s).rgb;
  // Light follows the curve of the metal.
  float slope = cos(y * 0.95 + u_phase) * u_k.x + cos(y * 1.75 - u_phase * 0.7) * u_k.y;
  float gleam = smoothstep(0.30, 0.0, abs(slope - 0.18 + p.x * 0.35)) * 0.13 + smoothstep(0.10, 0.0, abs(p.x * 0.9 + p.y * 0.25 + 0.36 + slope * 0.10)) * 0.13;
  c = mix(c, vec3(0.90, 0.96, 1.0), gleam);
  c *= 1.0 - 0.16 * smoothstep(0.1, 0.5, bend);
  return vec4(c, 1.0);
}`;
const SHAPES = [[0.55, 0.0, 0.0, 0.4], [0.12, 0.42, 0.03, 0.1], [0.16, 0.0, 0.11, 0.9], [0.45, 0.22, 0.05, -0.5]];
const mirror = (ctx) => ({
  draw(f) {
    const t = f.t / 6, i = Math.floor(t) % SHAPES.length, k = ctx.smoothstep(0.55, 1, t % 1), a = SHAPES[i], b = SHAPES[(i + 1) % SHAPES.length];
    const start = ctx.smoothstep(0, 0.9, f.t);
    f.pass(MIRROR, { u_k: a.map((v, n) => ctx.lerp(v, b[n], k) * start), u_phase: 2.2 + f.t * 0.45 });
  },
  dispose() {},
});

export const warp = [
  simple('big-eyes', '👀', 'Kulleraugen', 'Big eyes', { face: true }, bigEyes),
  simple('big-mouth', '👄', 'Riesenmund', 'Big mouth', { face: true }, bigMouth),
  simple('balloon-head', '🎈', 'Ballonkopf', 'Balloon head', { face: true }, balloon),
  simple('wobble-head', '🍮', 'Wackelpudding', 'Wobbly jelly', { face: true }, wobble),
  simple('fun-mirror', '🤪', 'Zerrspiegel', 'Fun-house mirror', {}, mirror),
];
