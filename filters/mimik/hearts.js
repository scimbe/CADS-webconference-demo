// A smile sends hearts flying. When two people smile together, one big heart grows between them.
import { TAU, perFace, resizer, due, heartOutline, puff, glossySprite, glowSprite, glintSprite, stamp, ease } from './art.js';

const COLORS = [['#ffb3c7', '#ff4272', '#b80f45'], ['#ffd0e6', '#ff7ab4', '#cf3b83'], ['#ffc2a8', '#ff6a4d', '#c22d1f'], ['#e6c8ff', '#b06bff', '#6d2cc2']];

export const hearts = {
  id: 'heart-smile', icon: '💕', category: 'mimik', name: { de: 'Herzlächeln', en: 'Heart smile' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx, rand } = ctx, outline = heartOutline();
    const heart = gfx.geometry(puff(outline, 0.5, 8));
    const band = gfx.geometry(geo.tube(Array.from({ length: 25 }, (_, i) => { const a = Math.PI * (1.04 + i / 24 * 0.92); return [Math.cos(a) * 0.54, -0.18 + Math.sin(a) * 0.62, 0]; }), 0.022, 10));
    const coil = gfx.geometry(geo.tube(Array.from({ length: 61 }, (_, i) => { const a = i / 60 * TAU * 5; return [Math.cos(a) * 0.022, -i / 60, Math.sin(a) * 0.022]; }), 0.0075, 6));
    const sprites = COLORS.map((k) => glossySprite(ctx, outline, k));
    const glow = glowSprite(ctx, '255,90,140'), blush = glowSprite(ctx, '255,84,120'), glint = glintSprite(ctx);
    const flying = ctx.particles({ max: 54, drag: 0.7 }), sparks = ctx.particles({ max: 30, drag: 1.5 });
    const state = perFace(() => ({ x: ctx.spring(0, { stiffness: 95, damping: 5 }), y: ctx.spring(0, { stiffness: 130, damping: 6 }), px: null, py: 0, joy: 0, big: 0 }));
    const both = ctx.spring(0, { stiffness: 70, damping: 8 });
    const stream = {}, resize = resizer();
    let cheer = false;
    const mid = { x: 0, y: 0, s: 1, set: false };

    return {
      draw(f) {
        if (resize(f, flying.pool, ['size', 'grow'])) for (const face of f.faces) state(face).px = null;
        for (const face of f.faces) {
          const me = state(face), s = face.size, top = face.at(0, -0.9, 0), smile = face.trigger.smile;
          me.joy = ease(me.joy, smile.active ? 1 : 0, 7, f.dt);
          // Boppers swing against the movement of the head.
          const vx = me.px === null || !f.dt ? 0 : ctx.clamp((top.x - me.px) / s / f.dt, -4, 4), vy = me.px === null || !f.dt ? 0 : ctx.clamp((top.y - me.py) / s / f.dt, -4, 4);
          me.px = top.x; me.py = top.y;
          const lx = me.x.step(-vx * 0.22 + 0.05 * me.joy * Math.sin(f.t * 9), f.dt), ly = me.y.step(-vy * 0.1 - 0.05 * me.joy * Math.abs(Math.sin(f.t * 7)), f.dt);
          f.solid(face, band, { at: [0, 0, 0.02], color: [1, 0.36, 0.56], gloss: 0.7 });
          for (const d of [-1, 1]) {
            const tilt = d * 0.3 + lx + 0.04 * Math.sin(f.t * 2 + d), len = 0.21 - ly * 0.5, x = d * 0.27, y = -0.725;
            f.solid(face, coil, { at: [x, y, 0.02], rot: [0, 0, tilt], scale: [1, Math.max(0.08, len), 1], color: [0.86, 0.87, 0.93], gloss: 1 });
            const beat = 1 + me.joy * 0.13 * Math.max(0, Math.sin(f.t * 10)) ** 2;
            f.solid(face, heart, { at: [x + Math.sin(tilt) * (len + 0.09), y - Math.cos(tilt) * (len + 0.09), 0.02], rot: [0, Math.sin(f.t * 1.6 + d) * 0.45, tilt * 1.2], scale: 0.125 * beat, color: [1, 0.2, 0.4], gloss: 0.9, glow: 0.12 + 0.3 * me.joy, rim: 0.3 });
          }
          if (smile.active) for (let k = due(me, 'due', f.dt, 6 + 7 * face.expr.smile); k > 0; k--) {
            const d = rand.pick([-1, 1]), p = d < 0 ? face.anchor.cheekL : face.anchor.cheekR;
            flying.emit({ x: p.x, y: p.y, vx: d * s * rand(0.35, 1.1), vy: -s * rand(0.35, 0.9), size: s * rand(0.1, 0.24), grow: s * 0.04, life: rand(1.4, 2.4), rot: d * rand(0.1, 0.4), spin: d * rand(-0.5, 0.5), kind: rand.int(0, 3) });
          }
        }
        // Two smiles at once.
        const [a, b] = f.faces, together = !!b && a.trigger.smile.active && b.trigger.smile.active;
        if (b) { const p = a.anchor.center, q = b.anchor.center; mid.x = (p.x + q.x) / 2; mid.s = (a.size + b.size) / 2; mid.y = (p.y + q.y) / 2 - mid.s * 0.15; mid.gap = Math.hypot(p.x - q.x, p.y - q.y); mid.set = true; }
        const grown = Math.max(0, both.step(together ? 1 : 0, f.dt));
        if (together && !cheer) for (let i = 0; i < 22; i++) { const q = i / 22 * TAU, v = mid.s * rand(0.8, 1.7); sparks.emit({ x: mid.x + Math.cos(q) * mid.s * 0.4, y: mid.y + Math.sin(q) * mid.s * 0.4, vx: Math.cos(q) * v, vy: Math.sin(q) * v, size: mid.s * rand(0.1, 0.24), life: rand(0.6, 1.1), spin: 2 }); }
        cheer = together;
        const size = mid.set ? Math.min(mid.s * 0.5, Math.max(mid.s * 0.28, mid.gap * 0.24)) * grown * (1 + 0.07 * Math.max(0, Math.sin(f.t * 6)) ** 3) : 0;
        if (size > 1) f.solid(f.worldSpace(mid.x, mid.y, size, { rot: [0.08, 0.5 * Math.sin(f.t * 1.5), 0], z: f.w }), heart, { color: [1, 0.17, 0.38], gloss: 0.9, glow: 0.2, rim: 0.4 });

        const c = f.ctx;
        for (const face of f.faces) {
          const me = state(face);
          for (const k of [face.anchor.cheekL, face.anchor.cheekR]) if (k.z > face.at(0, 0, 0).z) stamp(c, blush, k.x, k.y, face.size * 0.42, (0.22 + 0.5 * me.joy) * face.presence);
        }
        if (size > 1) {
          c.globalCompositeOperation = 'lighter'; stamp(c, glow, mid.x, mid.y, size * 4.2, 0.5); c.globalCompositeOperation = 'source-over';
          if (together) for (let k = due(stream, 'due', f.dt, 9); k > 0; k--) { // hearts stream from both people into the big one
            const from = rand.pick([a, b]).anchor.mouth, life = 0.9;
            flying.emit({ x: from.x, y: from.y, vx: (mid.x - from.x) / life * 1.3, vy: (mid.y - from.y) / life * 1.3, size: mid.s * 0.13, life, kind: rand.int(0, 3) });
          }
        }
        for (const p of flying.pool) if (p.on) { p.vy -= f.unit * 0.12 * f.dt; p.x += Math.sin(p.age * 4 + p.spin * 9) * p.size * 0.35 * f.dt; }
        flying.step(f.dt, f.detail); sparks.step(f.dt, f.detail);
        flying.draw(c, sprites);
        c.globalCompositeOperation = 'lighter'; sparks.draw(c, glint); c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};
