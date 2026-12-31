// Unicorn and dinosaur.
import { blade, cap, curve, ellipsoid, roundTip, surface } from './shapes.js';
import { blob, coat, css, flare, mixRgb } from './paint.js';
import { furry } from './animals.js';
import { character, skinOf, twitch } from './rig.js';

const { max, min, sin, cos, PI, hypot } = Math;
const TAU = PI * 2;

// ---- unicorn -------------------------------------------------------------------------------------------------------

const unicorn = character({
  id: 'unicorn', icon: '🦄', category: 'tiere', name: { de: 'Einhorn', en: 'Unicorn' },
  build(ctx) {
    const { geo, rand } = ctx, white = [0.97, 0.95, 0.97];
    const horn = ctx.gfx.geometry(surface((u, v) => {
      const t = v, a = u * TAU, groove = 0.5 + 0.5 * cos(a - t * 30), r = (0.088 * (1 - t) ** 0.85 + 0.003) * (0.86 + 0.2 * groove ** 0.55) * min(1, 0.7 + t * 9);
      return [cos(a) * r, -0.56 * t, sin(a) * r];
    }, 30, 110));
    const pearl = ctx.gfx.texture(ctx.canvas(256, 512, (c, w, h) => {
      const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, css([1, 0.72, 0.42])); g.addColorStop(0.35, css([1, 0.84, 0.6])); g.addColorStop(0.7, css([1, 0.86, 0.9])); g.addColorStop(1, css([1, 0.98, 1])); c.fillStyle = g; c.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 2) { const x = ((y / h * 30 + PI) / TAU % 1) * w; for (const d of [-w, 0, w]) blob(c, x + d, y, w * 0.12, 5, [0.72, 0.38, 0.42], 0.16); }
    }), { mipmap: true });
    const ear = furry(ctx, (q) => blade({ length: 0.36, nv: 16, width: (t) => curve([[0, 0.075], [0.35, 0.115], [0.75, 0.065], [1, 0.012]])(t) * roundTip(t, 0.08), thick: (t) => 0.035 * (1 - t) + 0.004, cup: 0.55, bend: (t) => [0.25 - 0.5 * t, 0.1] }, q),
      { length: 0.022, lean: 0.8 }, { w: 256, h: 112, contrast: 0.4, paint: (c, w, h) => { c.fillStyle = css(white); c.fillRect(0, 0, w, h); },
        bald: (c, w, h) => { blob(c, w * 0.25, h * 0.32, w * 0.13, h * 0.42, [0.98, 0.72, 0.82], 1, 0.7); c.globalCompositeOperation = 'source-atop'; blob(c, w * 0.25, h * 0.05, w * 0.12, h * 0.4, [0.75, 0.42, 0.58], 0.8); } });
    const silk = ctx.gfx.texture(ctx.canvas(128, 256, (c, w, h) => {
      c.fillStyle = '#e9e9ee'; c.fillRect(0, 0, w, h);
      for (let i = 0; i < 230; i++) { c.strokeStyle = rand() > 0.45 ? `rgba(255,255,255,${rand(0.3, 0.8)})` : `rgba(110,80,130,${rand(0.08, 0.26)})`; c.lineWidth = rand(0.8, 2.6); const x = rand(w); c.beginPath(); c.moveTo(x, 0); c.bezierCurveTo(x + rand(-12, 12), h * 0.3, x + rand(-12, 12), h * 0.7, x, h); c.stroke(); }
    }), { mipmap: true });
    // Locks run from the parting over the hair and down beside the face. One geometry per colour.
    const tones = [[1, 0.6, 0.76], [0.78, 0.66, 1], [0.58, 0.82, 1], [0.6, 0.93, 0.84], [1, 0.84, 0.58]];
    const lock = (m, j, sub) => {
      const line = [], thin = Math.sqrt(1 - ((0.45 - j * 0.105) / 0.68) ** 2), down = 0.42 + 0.17 * ((j * 2) % 5) / 4, z0 = 0.33 - j * 0.105 + sub * 0.03, turn = j * 1.1 + sub * 2;
      for (let i = 0; i <= 44; i++) {
        const t = i / 44, a = min(1, t / 0.58) * 1.72, over = max(0, (t - 0.58) / 0.42), fit = thin + (1 - thin) * ctx.smoothstep(0.1, 0.75, t), out = (1 + 0.03 * j + sub * 0.03) * fit;
        const wave = 0.05 * sin(t * 13 + turn) * min(1, t * 3);
        line.push([m * (0.02 + sin(a) * 0.63 * out + over * 0.05 * cos(turn) + wave * cos(a) * 0.4 + wave * over), -0.17 - cos(a) * 0.79 * out + over * down + wave * sin(a) * 0.3, z0 * (1 - 0.35 * t) + 0.05 * sin(t * 9 + turn)]);
      }
      return geo.tube(line, (t) => 0.079 * min(1, 0.02 + t * 8) ** 0.5 * (1 - max(0, t - 0.5) * 2) ** 0.55 + 0.002, 9);
    };
    const mane = tones.map((_, j) => ctx.gfx.geometry(geo.merge(...[-1, 1].flatMap((m) => [lock(m, j, 0), lock(m, j, 1)]))));
    const rose = ctx.gfx.geometry(geo.merge(...[0, 1, 2].flatMap((ring) => Array.from({ length: 6 - ring }, (_, i) => {
      const a = i / (6 - ring) * TAU + ring * 0.5, r = [0.056, 0.034, 0.014][ring];
      return geo.transform(geo.sphere(1, 12), { scale: [0.036 - ring * 0.006, 0.014, 0.034 - ring * 0.006], at: [cos(a) * r, sin(a) * r, ring * 0.012], rot: [0.9, 0, a - PI / 2] });
    }))));
    const roses = [[-0.12, -0.565, [1, 0.62, 0.74], 1.05], [0.125, -0.56, [0.8, 0.7, 1], 1.05], [-0.225, -0.6, [1, 0.88, 0.66], 0.8], [0.225, -0.6, [1, 0.62, 0.74], 0.8], [0, -0.52, [0.99, 0.97, 0.98], 0.9]];
    const skin = skinOf(ctx, ctx.faceCanvas(512, (c, uv, S) => {
      for (const m of [-1, 1]) {
        blob(c, S * (0.5 + m * 0.27), S * 0.56, S * 0.1, S * 0.06, [1, 0.5, 0.68], 0.42);
        [[1, 0.6, 0.76], [0.8, 0.66, 1], [0.6, 0.85, 1]].forEach((q, i) => blob(c, S * (0.5 + m * (0.3 + i * 0.045)), S * (0.33 + i * 0.045), S * 0.07, S * 0.05, q, 0.5));
        for (let i = 0; i < 130; i++) { const t = rand(), y = 0.27 + 0.27 * t, x = 0.4 - 0.13 * (2 * t - 1) ** 2 + rand(-0.04, 0.04), r = S * rand(0.0025, 0.0065); blob(c, S * (0.5 + m * x), S * y, r, r, rand.pick([[1, 1, 1], [1, 0.85, 0.95], [0.85, 0.9, 1], [1, 0.92, 0.7]]), rand(0.5, 1), 0.4); }
      }
    }));
    const magic = ctx.particles({ max: 40, gravity: 0, drag: 0.8 }), glint = flare(ctx, [1, 0.8, 0.95]);
    const next = [0, 0];
    return {
      skin, skinOptions: { shade: 0.35 },
      pose(put, face, s, f) {
        const k = s.size;
        const swing = { rot: [s.nod * 0.25, 0, s.sway * 0.28], scale: [0.85 + 0.15 * k, k, k] };
        mane.forEach((g, j) => put(g, { ...swing, texture: silk, color: tones[j], gloss: 0.3, rim: 0.15, glow: 0.22 }));
        for (const m of [-1, 1]) {
          const o = { at: [m * 0.33, -0.8, 0.16], scale: [m * k, k * s.stretch, k], rot: [s.nod, m * (0.1 + 0.4 * twitch(f.t, m + 2)), s.sway * 0.8 + m * (0.42 - face.expr.browUp * 0.2)] };
          ear(put, f, o);
        }
        const lean = -0.42 + s.nod * 0.3, roll = s.sway * 0.25, base = [0, -0.56, 0.44];
        put(horn, { texture: pearl, at: base, rot: [lean, 0, roll], scale: k, gloss: 0.8, rim: 0.3, glow: 0.2 });
        for (const [x, y, color, size] of roses) put(rose, { at: [x, y, 0.55 - 0.9 * x * x], rot: [-0.25, x * 1.6, x * 3], scale: size * k, color, gloss: 0.15, glow: 0.12 });
        if (f.t >= next[face.slot]) {
          next[face.slot] = f.t + (face.trigger.smile.active ? 0.05 : 0.14) * (f.detail ? 1 : 2);
          const t = rand(0.2, 1), S = face.size, p = face.at(base[0], base[1] - 0.56 * t * cos(lean), base[2] - 0.56 * t * sin(lean));
          magic.emit({ x: p.x + rand(-0.08, 0.08) * S, y: p.y, vx: rand(-0.25, 0.25) * S, vy: rand(-0.2, 0.12) * S, size: S * rand(0.06, 0.2), life: rand(0.5, 1.1) });
        }
      },
      over(f) {
        magic.step(f.dt, f.detail);
        if (!magic.count) return;
        const c = f.ctx; c.globalCompositeOperation = 'lighter'; magic.draw(c, glint); c.globalCompositeOperation = 'source-over';
      },
    };
  },
});

// ---- dinosaur ------------------------------------------------------------------------------------------------------

const dino = character({
  id: 'dino', icon: '🦖', category: 'tiere', name: { de: 'Dino', en: 'Dinosaur' },
  build(ctx) {
    const { geo, rand } = ctx, green = [0.4, 0.74, 0.36], deep = [0.2, 0.52, 0.28];
    const plush = { length: 0.022, lean: 0.5 }, spots = (n, r0, r1) => (c, w, h) => {
      c.fillStyle = css(green); c.fillRect(0, 0, w, h);
      for (let i = 0; i < n; i++) { const x = rand(w), y = rand(h * 0.1, h * 0.8), r = rand(r0, r1); for (const d of [-w, 0, w]) blob(c, x + d, y, r * 1.25, r, deep, 0.6, 0.75); }
    };
    // A plush hood with an opening for the face; its front is the dinosaur's snout.
    const hood = furry(ctx, (q) => cap({ centre: [0, -0.2, -0.12], radius: [0.665, 0.83, 0.68], nu: 44, nv: 22,
      brim: (a) => { const s = sin(a); return s > 0 ? -0.5 + 0.6 * (1 - s) ** 1.2 : 0.1 + 0.2 * -s; } }, q), plush, { w: 512, h: 160, contrast: 0.55, spacing: 4, paint: (c, w, h) => {
      spots(26, 5, 13)(c, w, h); const g = c.createLinearGradient(0, h * 0.8, 0, h); g.addColorStop(0, css(deep, 0)); g.addColorStop(0.6, css(deep, 0.85)); c.fillStyle = g; c.fillRect(0, 0, w, h); } });
    const snoutPart = furry(ctx, (q) => ellipsoid([0.32, 0.135, 0.2], q, 32, 16, ([x, y, z]) => [x, y + 0.12 * x * x * 4 * (y > 0 ? 0.3 : 1), z]), plush, { w: 256, h: 96, contrast: 0.5, paint: (c, w, h) => {
      c.fillStyle = css(mixRgb(green, [0.75, 0.9, 0.5], 0.25)); c.fillRect(0, 0, w, h); for (const m of [-1, 1]) blob(c, w * (0.25 + m * 0.055), h * 0.4, w * 0.02, h * 0.075, [0.1, 0.25, 0.14], 1, 0.7); } });
    const teeth = ctx.gfx.geometry(geo.merge(...Array.from({ length: 9 }, (_, i) => { const a = (i - 4) * 0.27; return geo.transform(surface((u, v) => { const q = u * TAU, r = 0.036 * (1 - v) ** 0.6 + 0.001; return [cos(q) * r, v * (0.078 - 0.006 * Math.abs(i - 4)), sin(q) * r * 0.7]; }, 14, 10), { at: [sin(a) * 0.34, 0.012 * (i - 4) ** 2 * 0.35, cos(a) * 0.17], rot: [0, a, 0] }); })));
    const spike = geo.transform(blade({ length: 0.24, width: (t) => 0.115 * (1 - t) ** 0.7 + 0.003, thick: (t) => 0.062 * (1 - t) ** 0.6 + 0.004, cup: 0, nu: 16, nv: 12, bend: (t) => [0.35 * t, 0] }), { rot: [0, PI / 2, 0] });
    const crest = ctx.gfx.geometry(geo.merge(...[0.12, -0.32, -0.8, -1.3, -1.8].map((a, i) => geo.transform(spike, { scale: [1, 1.12, 1.12, 1, 0.8][i], rot: [-a, 0, 0], at: [0, -0.2 - cos(a) * 0.8, -0.12 + sin(a) * 0.65] }))));
    const ball = ctx.gfx.geometry(geo.sphere(1, 28));
    const eye = ctx.gfx.texture(ctx.canvas(256, 128, (c, w, h) => {
      c.fillStyle = css([1, 0.99, 0.95]); c.fillRect(0, 0, w, h);
      blob(c, w * 0.25, h * 0.53, w * 0.1, h * 0.25, [0.95, 0.66, 0.12], 1, 0.92); blob(c, w * 0.25, h * 0.53, w * 0.078, h * 0.2, [0.07, 0.06, 0.07], 1, 0.93);
      blob(c, w * 0.285, h * 0.44, w * 0.022, h * 0.055, [1, 1, 1], 1, 0.7); blob(c, w * 0.225, h * 0.61, w * 0.01, h * 0.025, [1, 1, 1], 0.9, 0.5);
    }), { mipmap: true });
    const lid = ctx.gfx.geometry(surface((u, v) => { const a = (u - 0.0) * PI, b = 0.02 + v * (PI - 0.04), r = 1.06; return [r * cos(b), -r * sin(a) * sin(b), r * cos(a) * sin(b)]; }, 18, 20, null, false));
    const skin = skinOf(ctx, coat(ctx, () => [0, 0, 0, 0], { hairs: 0, extra: (c, uv, S) => { // scales on the cheeks and temples
      const r = S * 0.021;
      for (let row = 0; row < 30; row++) for (let i = 0; i < 26; i++) {
        const x = (i + (row % 2) / 2) * r * 1.9, y = S * 0.18 + row * r * 1.6, u = Math.abs(x / S - 0.5), v = y / S;
        const a = ctx.smoothstep(0.25, 0.4, u + 0.05 * sin(v * 19)) * ctx.smoothstep(0.5, 0.45, u) * ctx.smoothstep(0.2, 0.3, v) * ctx.smoothstep(0.86, 0.7, v);
        if (a < 0.08) continue;
        const q = mixRgb(green, rand() > 0.6 ? deep : [0.66, 0.88, 0.45], rand(0.7));
        blob(c, x, y, r * (0.65 + 0.35 * a), r * (0.6 + 0.35 * a), q, a * 0.9, 0.78); blob(c, x - r * 0.25, y - r * 0.3, r * 0.4, r * 0.3, [1, 1, 0.85], a * 0.35);
      }
    } }));
    const look = [0, 1].map(() => ({ x: ctx.spring(0, { stiffness: 70, damping: 13 }), wink: ctx.spring(0, { stiffness: 380, damping: 32 }) }));
    return {
      skin, skinOptions: { shade: 0.5 },
      pose(put, face, s, f) {
        const k = s.size, e = look[face.slot], tilt = [s.nod * 0.15, 0, s.sway * 0.12], z = 0.75 + 0.25 * k;
        hood(put, f, { rot: tilt, scale: z });
        put(crest, { rot: [tilt[0], 0, tilt[2] + s.sway * 0.1], scale: z, color: [1, 0.68, 0.22], gloss: 0.12, glow: 0.15 });
        put(teeth, { at: [0, -0.53, 0.46], rot: tilt, scale: z, color: [1, 0.98, 0.92], gloss: 0.45, glow: 0.15 });
        snoutPart(put, f, { at: [0, -0.61, 0.46], rot: [tilt[0] - 0.1 * face.expr.mouthOpen, 0, tilt[2]], scale: z });
        // The eyes look where the head turns, blink on their own and together with the person.
        const x = e.x.step(ctx.clamp(face.yaw * 0.8 + 0.25 * sin(f.t * 0.7), -0.6, 0.6), f.dt), idle = (f.t + 1.5) % 4.3 < 0.13 ? 1 : 0;
        const shut = ctx.clamp(e.wink.step(max(idle, face.expr.blink > 0.5 ? 1 : 0), f.dt)), open = 0.2 * face.expr.browUp;
        for (const m of [-1, 1]) {
          const at = [m * 0.27, -0.92, 0.27], r = 0.155 * k;
          put(ball, { texture: eye, at, scale: r, rot: [0.06, x, 0], gloss: 0.95, glow: 0.2, rim: 0 });
          put(lid, { at, scale: r, rot: [1.0 - 2.0 * shut + open * 1.4, 0, m * 0.12], color: mixRgb(green, deep, 0.35), gloss: 0.12 });
        }
      },
    };
  },
});

export const fables = [unicorn, dino];
