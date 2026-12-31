// Raised brows make the magic hat jump. Each time somebody else is sitting under it: rabbit, chick, frog.
import { TAU, perFace, turn, starOutline, ellipseOutline, puff, glossySprite, glintSprite, glowSprite } from './art.js';

export const hat = {
  id: 'magic-hat', icon: '🎩', category: 'mimik', name: { de: 'Zauberhut', en: 'Magic hat' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx, rand } = ctx;
    const ball = (rx, ry, rz, at = [0, 0, 0], seg = 20) => geo.transform(geo.sphere(1, seg), { scale: [rx, ry, rz], at });
    const G = (...parts) => gfx.geometry(geo.merge(...parts));
    // Hat: flared top hat, origin at the brim.
    const felt = G(geo.lathe([[0.0001, -0.5], [0.3, -0.505], [0.375, -0.5], [0.385, -0.485], [0.36, -0.4], [0.325, -0.25], [0.315, -0.1], [0.33, -0.03], [0.4, -0.005], [0.52, -0.02], [0.575, -0.05], [0.585, -0.04], [0.57, -0.02], [0.5, 0.015], [0.3, 0.025]], 44));
    const ribbon = G(geo.lathe([[0.322, -0.17], [0.334, -0.165], [0.334, -0.05], [0.326, -0.04]], 44));
    const star = G(puff(starOutline(), 0.4, 6));
    // Animals, origin at the bottom of the head.
    const skull = G(ball(0.2, 0.17, 0.17, [0, -0.15, 0]));
    const ear = G(puff(ellipseOutline(0.052, 0.16), 0.03, 5)), earIn = G(puff(ellipseOutline(0.027, 0.115), 0.02, 5));
    const eye = G(ball(0.028, 0.036, 0.02)), spark = G(ball(0.009, 0.01, 0.006, [0, 0, 0], 10));
    const nose = G(ball(0.024, 0.017, 0.016)), cheek = G(ball(0.055, 0.045, 0.03));
    const paw = G(ball(0.052, 0.036, 0.05)), teeth = G(puff([[-0.02, 0], [0.02, 0], [0.018, 0.04], [-0.018, 0.04]], 0.008, 3));
    const beak = G(geo.transform(geo.cone(0.045, 0.075, 16), { rot: [-Math.PI / 2, 0, 0], scale: [1.2, 0.8, 1] }));
    const tuft = G(...[-0.5, 0, 0.5].map((a) => geo.transform(geo.cone(0.016, 0.09, 10), { rot: [0, 0, a] })));
    const bulge = G(ball(0.075, 0.075, 0.065)), grin = G(geo.tube(Array.from({ length: 15 }, (_, i) => { const x = (i / 14 * 2 - 1); return [x * 0.1, -0.05 * x * x, -0.035 * x * x]; }), 0.0075, 6));

    const glint = glintSprite(ctx), puffs = glowSprite(ctx, '214,190,255');
    const stars = [['#fff6c4', '#ffcc33', '#d98a0b'], ['#e2d4ff', '#a77bff', '#5f33c4'], ['#c6f5ff', '#4cc9f5', '#1679b8']].map((k) => glossySprite(ctx, starOutline(), k, 96));
    const confetti = ctx.particles({ max: 60, drag: 0.9 }), smoke = ctx.particles({ max: 16, drag: 2.5 });
    let next = 0;
    const state = perFace((face) => ({ up: false, rest: 0, kind: 0, side: face.slot ? -1 : 1, lift: ctx.spring(0, { stiffness: 85, damping: 9 }), pet: ctx.spring(0, { stiffness: 210, damping: 11 }), squash: ctx.spring(1, { stiffness: 260, damping: 11 }), sway: ctx.spring(0, { stiffness: 80, damping: 6 }), air: false }));

    function animal(f, face, me, k, look) {
      k *= 1.14;
      const g = { at: [0, -0.7, 0.06], rot: [-0.08, 0.3 * Math.sin(f.t * 1.4), look + 0.05 * Math.sin(f.t * 5)] };
      const put = (geom, [x, y, z], opts, rot = [0, 0, 0]) => f.solid(face, geom, { at: turn(g, [x * k, y * k, z * k]), rot: [g.rot[0] + rot[0], g.rot[1] + rot[1], g.rot[2] + rot[2]], scale: Math.max(0.001, k), ...opts });
      const wink = Math.max(0.12, Math.abs(Math.sin(f.t * 0.9)) < 0.06 ? 0.12 : 1);
      const eyes = (x, y, z, size = 1) => { for (const d of [-1, 1]) {
        put(eye, [d * x, y, z], { color: [0.09, 0.07, 0.12], gloss: 1, scale: [k * size, k * size * wink, k * size] });
        if (wink === 1) put(spark, [d * x - 0.009, y - 0.013, z + 0.021 * size], { color: [1, 1, 1], glow: 1 });
      } };
      if (me.kind === 0) {
        const fur = { color: [0.97, 0.95, 0.96], gloss: 0.05, rim: 0.2 };
        for (const d of [-1, 1]) {
          const flop = d * (0.16 + 0.1 * Math.sin(f.t * 3 + d)) - look * 0.8;
          put(ear, [d * 0.085 + Math.sin(flop) * 0.1, -0.4, -0.01], fur, [0, 0, flop]);
          put(earIn, [d * 0.085 + Math.sin(flop) * 0.1, -0.4, 0.018], { color: [1, 0.68, 0.76], gloss: 0.05 }, [0, 0, flop]);
        }
        put(skull, [0, 0, 0], fur);
        for (const d of [-1, 1]) { put(cheek, [d * 0.045, -0.105, 0.145], fur); put(paw, [d * 0.15, -0.005, 0.15], fur); }
        put(teeth, [0, -0.085, 0.175], { color: [1, 1, 1], glow: 0.4 });
        put(nose, [0, -0.135, 0.18], { color: [1, 0.5, 0.62], gloss: 0.8 });
        eyes(0.082, -0.185, 0.148);
      } else if (me.kind === 1) {
        put(skull, [0, 0, 0], { color: [1, 0.86, 0.25], gloss: 0.05, rim: 0.25 });
        put(tuft, [0, -0.3, 0], { color: [1, 0.78, 0.15] });
        for (const d of [-1, 1]) { put(paw, [d * 0.19, -0.1, 0.02], { color: [1, 0.78, 0.15] }, [0, 0, d * (0.6 + 0.5 * Math.sin(f.t * 14))]); put(cheek, [d * 0.115, -0.115, 0.115], { color: [1, 0.62, 0.35], gloss: 0, scale: [k * 0.6, k * 0.6, k * 0.6] }); }
        put(beak, [0, -0.135, 0.155], { color: [1, 0.5, 0.12], gloss: 0.6 });
        eyes(0.08, -0.18, 0.143);
      } else {
        const skin = { color: [0.42, 0.8, 0.32], gloss: 0.55, rim: 0.2 };
        put(skull, [0, 0, 0], { ...skin, scale: [k * 1.1, k * 0.86, k] });
        for (const d of [-1, 1]) { put(bulge, [d * 0.105, -0.285, 0.04], skin); put(paw, [d * 0.15, -0.005, 0.15], skin); put(cheek, [d * 0.15, -0.1, 0.095], { color: [1, 0.55, 0.5], gloss: 0, scale: k * 0.55 }); }
        put(grin, [0, -0.085, 0.182], { color: [0.13, 0.3, 0.12], gloss: 0.2 });
        eyes(0.105, -0.295, 0.095, 1.25);
      }
    }
    return {
      draw(f) {
        for (const face of f.faces) {
          const me = state(face), s = face.size, brow = face.trigger.browUp;
          me.rest -= f.dt;
          if (brow.justOn && !me.up && me.rest <= 0) {
            me.up = true; me.hold = 2.1; me.kind = next++ % 3; me.air = true;
            for (let i = 0; i < 26; i++) { const a = -Math.PI / 2 + rand(-1.25, 1.25), v = s * rand(1.2, 3), o = face.at(rand(-0.3, 0.3), -0.72, 0.1); confetti.emit({ x: o.x, y: o.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: s * rand(0.07, 0.15), life: rand(0.9, 1.8), rot: rand(TAU), spin: rand(-6, 6), kind: rand.int(0, 2) }); }
            for (let i = 0; i < 9; i++) { const o = face.at(rand(-0.4, 0.4), -0.68, 0.2); smoke.emit({ x: o.x, y: o.y, vx: rand(-1, 1) * s, vy: -s * rand(0.1, 0.7), size: s * rand(0.25, 0.45), grow: s * 0.5, life: rand(0.35, 0.6), alpha: 0.6 }); }
          }
          if (me.up) { me.hold = Math.max(me.hold - f.dt, brow.active && me.hold < 0.3 ? 0.3 : -1); if (me.hold <= 0) { me.up = false; me.rest = 0.7; } }
          let y = me.lift.step(me.up ? 1 : 0, f.dt);
          if (y < 0) { me.lift.value = y = 0; if (me.air && !me.up) { me.squash.velocity -= 5; me.air = false; } me.lift.velocity *= -0.3; }
          const k = Math.max(0, me.pet.step(me.up ? 1 : 0, f.dt)), q = me.squash.step(1, f.dt), sway = me.sway.step(face.roll, f.dt) - face.roll;
          const seen = Math.min(k, y * 2.2 + 0.02);
          if (seen > 0.05) animal(f, face, me, seen, sway * 0.6);
          const hover = y * 0.035 * Math.sin(f.t * 3.5);
          const o = { at: [me.side * 0.7 * y + sway * 0.2, -0.6 - 0.1 * Math.sin(Math.min(1, y) * Math.PI / 2) + hover, 0.02 - 0.1 * y], rot: [-0.14 + 0.25 * y, 0, me.side * (0.72 * y) + sway * 0.7 + 0.04] };
          const scale = [1 + (1 - q) * 0.5, q, 1 + (1 - q) * 0.5];
          f.solid(face, felt, { ...o, scale, color: [0.29, 0.16, 0.52], gloss: 0.12, rim: 0.45 });
          f.solid(face, ribbon, { ...o, scale, color: [1, 0.76, 0.24], gloss: 0.85 });
          [[-0.55, -0.32, 0.055], [0.15, -0.26, 0.075], [0.75, -0.38, 0.05]].forEach(([a, h, r], i) => {
            const R = 0.335 + (-h - 0.25) * 0.24;
            f.solid(face, star, { at: turn(o, [Math.sin(a) * R * scale[0], h * q, Math.cos(a) * R * scale[2]]), rot: [o.rot[0], a, o.rot[2] + i], scale: r * (1 + 0.12 * Math.sin(f.t * 3 + i * 2)), color: [1, 0.84, 0.35], gloss: 0.8, glow: 0.45 });
          });
        }
        const c = f.ctx;
        confetti.gravity = f.unit * 1.1;
        confetti.step(f.dt, f.detail); smoke.step(f.dt, f.detail);
        smoke.draw(c, puffs); confetti.draw(c, stars);
        c.globalCompositeOperation = 'lighter';
        for (const face of f.faces) { const tw = Math.sin(f.t * 1.9 + face.slot) ** 12, o = face.at(0.2, -1.0, 0.35); if (tw > 0.02 && !state(face).up) { c.globalAlpha = tw * face.presence; const z = face.size * 0.3 * tw; c.drawImage(glint, o.x - z / 2, o.y - z / 2, z, z); } }
        c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};
