// Bunny, mouse, puppy, cat, fox, panda: shell-fur ears, muzzle, whiskers and a furry coat on the skin.
import { blade, curve, ellipsoid, roundTip, snout } from './shapes.js';
import { FULL, LITE, ROWS, blob, coat, css, furAtlas, mixRgb } from './paint.js';
import { character, skinOf, toHead, twitch } from './rig.js';

const { max, min, sin, PI } = Math;
const WHITE = [0.97, 0.95, 0.93], PINK = [0.97, 0.62, 0.68], DARK = [0.13, 0.1, 0.11];

// A furry part in two versions: all shells, or half of them for weak phones.
export function furry(ctx, make, fur, atlas) {
  const texture = ctx.gfx.texture(furAtlas(ctx, atlas), { mipmap: true });
  const [full, lite] = [FULL, LITE].map((use) => ctx.gfx.geometry(make({ rows: ROWS, use, ...fur })));
  return (put, f, o, space) => put(f.detail > 1 ? full : lite, { texture, gloss: 0, rim: 0.08, glow: 0.12, ...o }, space);
}

// The inside of an ear on a blade texture (front half, centre at a quarter of the width).
const inside = (rgb, { x = 0.12, from = 0.12, to = 0.8, a = 1 } = {}) => (c, w, h) => {
  const cy = (from + to) / 2 * h, ry = (to - from) / 2 * h;
  blob(c, w * 0.25, cy, w * x, ry, rgb, a, 0.72);
};
const shaded = (rgb, deep) => (c, w, h) => {
  inside(rgb)(c, w, h);
  c.globalCompositeOperation = 'source-atop';
  blob(c, w * 0.25, h * 0.2, w * 0.1, h * 0.4, deep, 0.75);
};
const plain = (rgb, tip = null, from = 0.6) => (c, w, h) => {
  c.fillStyle = css(rgb); c.fillRect(0, 0, w, h);
  if (tip) { const g = c.createLinearGradient(0, h * from, 0, h * min(1, from + 0.18)); g.addColorStop(0, css(tip, 0)); g.addColorStop(1, css(tip)); c.fillStyle = g; c.fillRect(0, h * from, w, h); }
};

// Fur around the foot of an ear: hides where it meets the hair.
export function root(ctx, rgb, [rx, ry, rz] = [0.13, 0.07, 0.08], contrast = 0.7) {
  const part = furry(ctx, (fur) => ellipsoid([rx, ry, rz], fur, 20, 10), { length: 0.036, lean: 0.9 }, { w: 128, h: 48, contrast, paint: plain(rgb) });
  return (put, f, o, y = -0.02, z = 0.05) => {
    const [a, b] = [Math.cos(o.rot[2]), sin(o.rot[2])];
    part(put, f, { ...o, at: [o.at[0] - b * y, o.at[1] + a * y, o.at[2] + z] });
  };
}

// Two round cheeks of fur under the nose.
function muzzle(ctx, rgb, { size = [0.118, 0.082, 0.075], dots = true, length = 0.028 } = {}) {
  return furry(ctx, (fur) => ellipsoid(size, fur, 24, 14), { length, lean: 0.5 }, {
    w: 192, h: 96, contrast: 0.42, paint: (c, w, h) => {
      c.fillStyle = css(rgb); c.fillRect(0, 0, w, h);
      blob(c, w * 0.25, h, w * 0.5, h * 0.3, mixRgb(rgb, [0.55, 0.36, 0.34], 0.5), 0.45);
      if (dots) for (const [x, y] of [[0.2, 0.42], [0.27, 0.5], [0.2, 0.6]]) blob(c, w * x, h * y, w * 0.013, h * 0.026, DARK, 0.55, 0.5);
    },
  });
}

function noseOf(ctx, rgb, size) {
  const texture = ctx.gfx.texture(ctx.canvas(256, 128, (c, w, h) => {
    c.fillStyle = css(rgb); c.fillRect(0, 0, w, h);
    blob(c, w * 0.25, h * 0.22, w * 0.2, h * 0.24, mixRgb(rgb, [1, 1, 1], 0.45), 0.7);
    for (const s of [-1, 1]) blob(c, w * (0.25 + s * 0.085), h * 0.6, w * 0.035, h * 0.1, mixRgb(rgb, [0.05, 0, 0.02], 0.8), 0.95, 0.4);
    c.fillStyle = css(mixRgb(rgb, [0.05, 0, 0.02], 0.7), 0.7); c.fillRect(w * 0.247, h * 0.66, w * 0.006, h * 0.34);
  }), { mipmap: true });
  const g = ctx.gfx.geometry(snout(...size));
  return (put, o) => put(g, { texture, gloss: 0.75, rim: 0.05, ...o });
}

function whiskers(ctx, length = 0.5) {
  const { geo } = ctx;
  return ctx.gfx.geometry(geo.merge(...[[-0.03, -0.16], [0.005, -0.03], [0.04, 0.1]].map(([y, rise], k) => geo.tube(
    Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [t * length * (k === 1 ? 1.06 : 1), y + rise * t + 0.09 * t * t, -0.3 * t * t]; }),
    (t) => 0.0062 * (1 - t) ** 0.8 + 0.0012, 6))));
}
const drawWhiskers = (put, g, face, f, s, { at = [0.13, 0.19, 0.6], color = [1, 1, 1] } = {}) => {
  for (const m of [-1, 1]) put(g, { at: [m * at[0], at[1], at[2]], scale: [m * s.size, s.size, s.size], color, glow: 0.45, gloss: 0.2,
    rot: [0, s.turn, m * (0.04 * sin(f.t * 1.7) - 0.16 * face.expr.smile + 0.1 * twitch(f.t, 3)) + s.sway * 0.5] });
};

const TEETH = (ctx) => ctx.gfx.geometry(ctx.geo.merge(...[-1, 1].map((m) => ctx.geo.transform(
  ellipsoid([0.033, 0.055, 0.02], null, 20, 14, ([x, y, z]) => { const k = 1 - 0.32 * min(1, Math.abs(y / 0.055)) ** 6; return [Math.sign(x) * 0.033 * Math.abs(x / 0.033) ** 0.7 * k, y, z]; }), { at: [m * 0.034, 0, 0] }))));

const pair = (draw) => { for (const m of [-1, 1]) draw(m); };
const bothMuzzles = (part, put, f, s, face, at = [0.082, 0.195, 0.555]) => pair((m) =>
  part(put, f, { glow: 0.34, at: [m * at[0], at[1] - 0.012 * face.expr.smile, at[2]], rot: [0, m * 0.35, m * 0.12], scale: [m * s.size * (1 + 0.08 * face.expr.smile), s.size, s.size] }));

// ---- bunny ---------------------------------------------------------------------------------------------------------

const bunny = character({
  id: 'bunny', icon: '🐰', category: 'tiere', name: { de: 'Hase', en: 'Bunny' },
  build(ctx) {
    const width = (t) => curve([[0, 0.06], [0.25, 0.088], [0.6, 0.118], [0.85, 0.105], [1, 0.08]])(t) * roundTip(t, 0.32);
    const atlas = { w: 256, h: 192, paint: plain([0.95, 0.92, 0.89], [0.86, 0.79, 0.74], 0.75), contrast: 0.5, bald: shaded([0.98, 0.69, 0.73], [0.8, 0.4, 0.47]) };
    const foot = root(ctx, [0.95, 0.92, 0.89], [0.085, 0.055, 0.06], 0.45);
    const fur = { length: 0.03, lean: 0.9 }, shape = { length: 0.62, width, thick: (t) => 0.032 * roundTip(t, 0.4) + 0.002, cup: 0.42 };
    const up = furry(ctx, (q) => blade({ ...shape, bend: (t) => [0.1 + 0.25 * t, 0.1 - 0.35 * t] }, q), fur, atlas);
    const flop = furry(ctx, (q) => blade({ ...shape, length: 0.66, nv: 24, bend: (t) => [0.05 + 2.25 * ctx.smoothstep(0.38, 0.72, t), 0.15] }, q), fur, atlas);
    const pad = muzzle(ctx, WHITE), nose = noseOf(ctx, [0.95, 0.52, 0.6], [0.062, 0.045, 0.045]), hair = whiskers(ctx), teeth = TEETH(ctx);
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const m = ctx.smoothstep(0.3, 0.12, Math.hypot(x * 0.95, (y - 0.62) * 1.15)), b = ctx.smoothstep(0.1, 0.02, Math.hypot(x - 0.27, (y - 0.56) * 1.2));
      return [...mixRgb(WHITE, PINK, b * 0.75), max(m, b * 0.85, 0.75 * ctx.smoothstep(0.05, 0.0, Math.abs(x - 0.02)) * ctx.smoothstep(0.3, 0.45, y))];
    }));
    return {
      skin,
      pose(put, face, s, f) {
        const lift = face.expr.browUp * 0.12, k = s.size;
        const a = { at: [-0.23, -0.74, -0.02], scale: [-k, k * s.stretch, k], rot: [s.nod, 0.2, s.sway - 0.02 + lift + 0.12 * twitch(f.t, 1)] };
        const b = { at: [0.23, -0.74, -0.02], scale: [k, k * s.stretch, k], rot: [s.nod, -0.2, s.sway * 1.25 - lift * 2.5 + 0.1 * twitch(f.t, 2)] };
        up(put, f, a); foot(put, f, a); flop(put, f, b); foot(put, f, b);
        put(teeth, { at: [0, 0.292, 0.553], scale: k, color: [1, 0.985, 0.95], gloss: 0.5, rot: [-0.15, 0, 0] });
        bothMuzzles(pad, put, f, s, face);
        nose(put, { at: [0, 0.115 + 0.006 * twitch(f.t, 4, 2), 0.64], scale: k });
        drawWhiskers(put, hair, face, f, s);
      },
    };
  },
});

// ---- mouse ---------------------------------------------------------------------------------------------------------

const mouse = character({
  id: 'mouse-ears', icon: '🐭', category: 'tiere', name: { de: 'Maus', en: 'Mouse' },
  build(ctx) {
    const grey = [0.62, 0.6, 0.64];
    const ear = furry(ctx, (q) => blade({ length: 0.46, width: (t) => 0.245 * max(0.03, sin(PI * min(1, 0.16 + 0.84 * t))) ** 0.62, thick: (t) => 0.03 * roundTip(t, 0.5) + 0.002, cup: 0.3, nu: 28, nv: 20, bend: (t) => [0, 0.15 - 0.3 * t] }, q),
      { length: 0.022, lean: 0.4 }, { w: 256, h: 128, contrast: 0.7, paint: plain(grey), bald: (c, w, h) => {
        blob(c, w * 0.25, h * 0.45, w * 0.165, h * 0.42, [0.96, 0.7, 0.73], 1, 0.8); c.globalCompositeOperation = 'source-atop';
        blob(c, w * 0.25, h * 0.12, w * 0.15, h * 0.5, [0.7, 0.38, 0.45], 0.8);
      } });
    const foot = root(ctx, grey, [0.13, 0.06, 0.07]);
    const pad = muzzle(ctx, [0.9, 0.88, 0.89], { size: [0.1, 0.07, 0.065] }), nose = noseOf(ctx, [0.96, 0.5, 0.58], [0.07, 0.055, 0.06]), hair = whiskers(ctx, 0.55), teeth = TEETH(ctx);
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const m = ctx.smoothstep(0.24, 0.1, Math.hypot(x, (y - 0.62) * 1.3)), b = ctx.smoothstep(0.11, 0.02, Math.hypot(x - 0.27, (y - 0.56) * 1.1));
      const side = ctx.smoothstep(0.3, 0.42, x) * ctx.smoothstep(0.3, 0.5, y) * 0.8, bridge = ctx.smoothstep(0.07, 0.02, x) * ctx.smoothstep(0.28, 0.42, y) * ctx.smoothstep(0.6, 0.5, y);
      return [...mixRgb(mixRgb(grey, [0.86, 0.84, 0.86], m), PINK, b * 0.8), max(m * 0.9, b * 0.85, side, bridge * 0.8)];
    }));
    return {
      skin,
      pose(put, face, s, f) {
        const k = s.size;
        pair((m) => {
          const o = { at: [m * 0.33, -0.7, -0.02], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * (-0.12 - 0.35 * twitch(f.t, m + 2)), m * (0.5 - face.expr.browUp * 0.2) + s.sway * 0.8] };
          ear(put, f, o); foot(put, f, o, 0);
        });
        put(teeth, { at: [0, 0.285, 0.55], scale: [k * 0.8, k * 0.8, k], color: [1, 0.98, 0.93], gloss: 0.5 });
        bothMuzzles(pad, put, f, s, face, [0.07, 0.19, 0.55]);
        nose(put, { at: [0, 0.095, 0.665], scale: k });
        drawWhiskers(put, hair, face, f, s, { at: [0.11, 0.185, 0.59] });
      },
    };
  },
});

// ---- puppy ---------------------------------------------------------------------------------------------------------

const pup = character({
  id: 'pup', icon: '🐶', category: 'tiere', name: { de: 'Hund', en: 'Puppy' },
  build(ctx) {
    const brown = [0.6, 0.38, 0.22], cream = [0.96, 0.89, 0.79];
    const ear = furry(ctx, (q) => blade({ length: 0.86, nv: 30, nu: 24,
      width: (t) => curve([[0, 0.1], [0.3, 0.15], [0.6, 0.185], [0.85, 0.17], [1, 0.13]])(t) * roundTip(t, 0.3), thick: (t) => 0.045 * roundTip(t, 0.4) + 0.003, cup: -0.22,
      bend: (t) => [0.55 + 2.45 * ctx.smoothstep(0.02, 0.42, t), 0.5 * (1 - t)] }, q), { length: 0.036, lean: 1.3 },
    { w: 256, h: 192, paint: (c, w, h) => { plain(brown, [0.4, 0.23, 0.13], 0.55)(c, w, h); blob(c, w * 0.25, h * 0.4, w * 0.16, h * 0.32, [0.74, 0.5, 0.31], 0.6); } });
    const foot = root(ctx, brown, [0.12, 0.07, 0.08]);
    const pad = muzzle(ctx, cream, { size: [0.13, 0.09, 0.085] }), nose = noseOf(ctx, [0.16, 0.12, 0.13], [0.105, 0.075, 0.075]);
    const tongue = ctx.gfx.geometry(blade({ length: 0.34, width: (t) => 0.098 * roundTip(t, 0.45), thick: (t) => 0.022 * roundTip(t, 0.4) + 0.001, cup: 0.22, bend: (t) => [PI, 0.75 * (1 - t) ** 2] }));
    const tongueSkin = ctx.gfx.texture(ctx.canvas(128, 128, (c, w, h) => {
      c.fillStyle = css([0.95, 0.47, 0.53]); c.fillRect(0, 0, w, h);
      const g = c.createLinearGradient(0, 0, 0, h * 0.5); g.addColorStop(0, css([0.55, 0.15, 0.22], 0.8)); g.addColorStop(1, css([0.55, 0.15, 0.22], 0)); c.fillStyle = g; c.fillRect(0, 0, w, h);
      for (const x of [0.25, 0.75]) blob(c, w * x, h * 0.4, w * 0.022, h * 0.5, [0.66, 0.22, 0.3], 0.8);
    }), { mipmap: true });
    const out = [0, 1].map(() => ctx.spring(0, { stiffness: 140, damping: 11 }));
    const skin = skinOf(ctx, coat(ctx, (x, y, side) => {
      const m = ctx.smoothstep(0.27, 0.13, Math.hypot(x, (y - 0.63) * 1.2)), blaze = ctx.smoothstep(0.075, 0.035, x) * ctx.smoothstep(0.62, 0.5, y);
      const patch = side > 0 ? ctx.smoothstep(0.16, 0.11, Math.hypot(x - 0.17, (y - 0.36) * 1.05)) : 0, edge = ctx.smoothstep(0.36, 0.44, x);
      const light = max(m, blaze);
      return [...mixRgb(brown, cream, light / max(0.01, light + max(patch, edge) * (1 - light))), max(light * 0.95, patch * 0.92, edge * 0.8)];
    }));
    return {
      skin,
      pose(put, face, s, f) {
        const k = s.size;
        pair((m) => {
          const o = { at: [m * 0.33, -0.72, 0.04], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * 0.35 + s.turn, s.sway * 1.3 + m * (0.05 - face.expr.browUp * 0.28 - 0.1 * twitch(f.t, m + 2))] };
          ear(put, f, o); foot(put, f, { ...o, rot: [o.rot[0], o.rot[1], o.rot[2] + m * 0.5] }, -0.03, 0.02);
        });
        const t = max(0, out[face.slot].step(face.trigger.mouthOpen.active ? 1 : 0, f.dt));
        if (t > 0.03) {
          const lip = toHead(face, face.p(14));
          put(tongue, { texture: tongueSkin, at: [0, lip[1] - 0.035, lip[2] - 0.03], scale: [k, k * t * (1 + 0.05 * sin(f.t * 9)), k], rot: [s.nod, 0, s.sway], gloss: 0.6 });
        }
        bothMuzzles(pad, put, f, s, face, [0.088, 0.195, 0.55]);
        nose(put, { at: [0, 0.075, 0.665], scale: k });
      },
    };
  },
});

// ---- cat and fox ---------------------------------------------------------------------------------------------------

const pointed = (length, base) => ({ length, nv: 18, width: (t) => curve([[0, base], [0.35, base * 0.92], [0.75, base * 0.42], [1, 0.012]])(t) * roundTip(t, 0.06), thick: (t) => 0.04 * (1 - t) + 0.004, cup: 0.5 });
const pointedInside = (rgb, deep) => (c, w, h) => {
  c.fillStyle = css(rgb); c.beginPath(); c.moveTo(w * 0.09, -2); c.quadraticCurveTo(w * 0.13, h * 0.5, w * 0.25, h * 0.74); c.quadraticCurveTo(w * 0.37, h * 0.5, w * 0.41, -2); c.fill();
  c.globalCompositeOperation = 'source-atop'; blob(c, w * 0.25, h * 0.05, w * 0.14, h * 0.5, deep, 0.85);
};
// Long light hair growing out of the ear.
const tuft = (ctx, rgb, n = 34) => {
  const { geo, rand } = ctx, hair = [];
  for (let i = 0; i < n; i++) {
    const m = rand(-1, 1), l = rand(0.13, 0.27) * (1 - 0.35 * m * m), z = rand(0.03, 0.08), w = rand(0.008, 0.015), side = rand(-0.05, 0.05);
    hair.push(geo.tube(Array.from({ length: 6 }, (_, k) => { const t = k / 5; return [m * 0.115 * (1 - 0.35 * t) + side * t * t, 0.02 - l * t, z + 0.05 * sin(t * PI)]; }), (t) => w * (1 - t) ** 0.7 + 0.0008, 5));
  }
  const g = ctx.gfx.geometry(geo.merge(...hair));
  return (put, o) => put(g, { color: rgb, gloss: 0, glow: 0.2, ...o });
};

const cat = character({
  id: 'cat', icon: '🐱', category: 'tiere', name: { de: 'Katze', en: 'Cat' },
  build(ctx) {
    const silver = [0.66, 0.63, 0.62], stripe = [0.27, 0.24, 0.25];
    const ear = furry(ctx, (q) => blade({ ...pointed(0.42, 0.19), bend: (t) => [0.1 * t, 0.12 - 0.3 * t] }, q), { length: 0.032, lean: 0.8 }, {
      w: 256, h: 128, paint: (c, w, h) => { plain(silver, stripe, 0.72)(c, w, h); for (const y of [0.25, 0.5]) blob(c, w * 0.75, h * y, w * 0.2, h * 0.06, stripe, 0.7); },
      bald: pointedInside([0.96, 0.69, 0.69], [0.68, 0.36, 0.4]) });
    const foot = root(ctx, silver), hairs = tuft(ctx, [0.95, 0.92, 0.9]), pad = muzzle(ctx, WHITE), nose = noseOf(ctx, [0.93, 0.5, 0.55], [0.066, 0.046, 0.045]), hair = whiskers(ctx, 0.62);
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const m = ctx.smoothstep(0.25, 0.12, Math.hypot(x, (y - 0.63) * 1.2)), top = ctx.smoothstep(0.34, 0.2, y) * 0.8, side = ctx.smoothstep(0.24, 0.36, x) * 0.8, bridge = ctx.smoothstep(0.06, 0.02, x) * ctx.smoothstep(0.6, 0.5, y) * 0.75;
      return [...mixRgb(silver, WHITE, m), max(m, top, side, bridge)];
    }, { extra: (c, uv, S) => {
      c.strokeStyle = css(stripe, 0.8); c.lineCap = 'round';
      const line = (...q) => { for (let k = 0; k < 14; k++) { c.lineWidth = S * ctx.rand(0.004, 0.009); const j = () => ctx.rand(-0.006, 0.006); c.beginPath(); c.moveTo((q[0] + j()) * S, (q[1] + j()) * S); c.quadraticCurveTo((q[2] + j()) * S, (q[3] + j()) * S, (q[4] + j() * 0.3) * S, (q[5] + j() * 0.3) * S); c.stroke(); } };
      line(0.5, 0.13, 0.5, 0.18, 0.5, 0.265);
      for (const m of [-1, 1]) {
        const X = (x) => 0.5 + m * x;
        line(X(0.07), 0.13, X(0.075), 0.19, X(0.045), 0.255); line(X(0.15), 0.14, X(0.15), 0.19, X(0.11), 0.24);
        line(X(0.46), 0.45, X(0.4), 0.44, X(0.31), 0.43); line(X(0.46), 0.54, X(0.4), 0.55, X(0.31), 0.525); line(X(0.44), 0.63, X(0.38), 0.65, X(0.3), 0.61);
      }
    } }));
    return {
      skin,
      pose(put, face, s, f) {
        const k = s.size;
        pair((m) => {
          const o = { at: [m * 0.31, -0.74, 0.02], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * (0.15 + 0.5 * twitch(f.t, m + 2)), s.sway * 0.7 + m * (0.24 - face.expr.browUp * 0.18 + face.expr.browDown * 0.35)] };
          ear(put, f, o); if (f.detail) hairs(put, o); foot(put, f, o, 0.015);
        });
        bothMuzzles(pad, put, f, s, face);
        nose(put, { at: [0, 0.112, 0.642], scale: k });
        drawWhiskers(put, hair, face, f, s);
      },
    };
  },
});

const fox = character({
  id: 'fox', icon: '🦊', category: 'tiere', name: { de: 'Fuchs', en: 'Fox' },
  build(ctx) {
    const red = [0.93, 0.45, 0.14];
    const ear = furry(ctx, (q) => blade({ ...pointed(0.56, 0.215), bend: (t) => [0.12 * t, 0.12 - 0.3 * t] }, q), { length: 0.036, lean: 0.9 }, {
      w: 256, h: 160, paint: plain(red, [0.16, 0.1, 0.09], 0.58), bald: pointedInside([0.42, 0.24, 0.2], [0.2, 0.09, 0.08]) });
    const foot = root(ctx, red, [0.15, 0.07, 0.08]), hairs = tuft(ctx, [1, 0.97, 0.91]), pad = muzzle(ctx, WHITE, { dots: false }), nose = noseOf(ctx, [0.15, 0.11, 0.12], [0.075, 0.055, 0.06]);
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const white = ctx.smoothstep(-0.015, 0.02, y - (0.47 + 0.1 * ctx.smoothstep(0.1, 0.0, x) - 0.05 * ctx.smoothstep(0.2, 0.4, x)));
      const brow = ctx.smoothstep(0.055, 0.03, Math.hypot((x - 0.12) * 0.7, (y - 0.275) * 1.6));
      const chin = ctx.smoothstep(0.92, 0.78, y);
      return [...mixRgb(mixRgb(red, [0.72, 0.27, 0.07], ctx.smoothstep(0.05, 0.0, x) * 0.5), WHITE, max(white, brow)), 0.93 * chin];
    }));
    return {
      skin,
      pose(put, face, s, f) {
        const k = s.size;
        pair((m) => {
          const o = { at: [m * 0.31, -0.72, 0.02], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * (0.12 + 0.45 * twitch(f.t, m + 2)), s.sway * 0.8 + m * (0.2 - face.expr.browUp * 0.16 + face.expr.browDown * 0.3)] };
          ear(put, f, o); if (f.detail) hairs(put, { ...o, scale: [m * k * 1.1, k * s.stretch * 1.3, k] }); foot(put, f, o, 0.015);
        });
        bothMuzzles(pad, put, f, s, face);
        nose(put, { at: [0, 0.1, 0.65], scale: k });
      },
    };
  },
});

// ---- panda ---------------------------------------------------------------------------------------------------------

const panda = character({
  id: 'panda', icon: '🐼', category: 'tiere', name: { de: 'Panda', en: 'Panda' },
  build(ctx) {
    const { geo } = ctx, black = [0.17, 0.16, 0.18];
    const ear = furry(ctx, (q) => blade({ length: 0.3, width: (t) => 0.175 * max(0.03, sin(PI * min(1, 0.2 + 0.8 * t))) ** 0.6, thick: (t) => 0.06 * roundTip(t, 0.6) + 0.004, cup: 0.22, nv: 16 }, q),
      { length: 0.045, lean: 0.4 }, { w: 256, h: 96, contrast: 0.6, paint: (c, w, h) => { plain(black)(c, w, h); blob(c, w * 0.25, h * 0.4, w * 0.13, h * 0.4, [0.32, 0.29, 0.31], 0.9); } });
    const foot = root(ctx, black, [0.13, 0.07, 0.08]), pad = muzzle(ctx, WHITE, { dots: false, size: [0.12, 0.085, 0.075] }), nose = noseOf(ctx, [0.14, 0.12, 0.13], [0.08, 0.055, 0.06]);
    const leafShape = (a) => geo.transform(blade({ length: 0.3, width: (t) => 0.05 * max(0.02, sin(PI * min(1, 0.06 + 0.94 * t))) ** 0.8, thick: () => 0.004, cup: 0.5, nu: 12, nv: 12, bend: (t) => [0.5 * t, 0.3] }), { rot: [0, 0, a] });
    const sprig = ctx.gfx.geometry(geo.merge(leafShape(-0.1), leafShape(0.7), leafShape(1.45)));
    const vein = ctx.gfx.texture(ctx.canvas(64, 64, (c, w, h) => { c.fillStyle = css([0.36, 0.66, 0.26]); c.fillRect(0, 0, w, h); for (const x of [0.25, 0.75]) { blob(c, w * x, h * 0.4, w * 0.02, h * 0.7, [0.72, 0.88, 0.5], 0.9); } }), { mipmap: true });
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const a = 0.45, dx = x - 0.158, dy = y - 0.385, p = dx * Math.cos(a) + dy * Math.sin(a) * 1.0, q = -dx * Math.sin(a) + dy * Math.cos(a);
      const patch = ctx.smoothstep(1.12, 0.88, Math.hypot(p / 0.125, q / 0.098));
      return [...mixRgb(WHITE, black, patch), max(patch, 0.86)];
    }));
    return {
      skin,
      pose(put, face, s, f) {
        const k = s.size;
        put(sprig, { texture: vein, at: [0.5, -0.42, 0.1], scale: k, rot: [s.nod, 0, 0.2 + s.sway], gloss: 0.3 });
        pair((m) => {
          const o = { at: [m * 0.4, -0.66, 0], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * 0.1, s.sway * 0.6 + m * (0.55 - face.expr.browUp * 0.2 + 0.12 * twitch(f.t, m + 2))] };
          ear(put, f, o); foot(put, f, o, 0);
        });
        bothMuzzles(pad, put, f, s, face);
        nose(put, { at: [0, 0.095, 0.655], scale: k });
      },
    };
  },
});

export const animals = [bunny, cat, pup, fox, panda, mouse];
