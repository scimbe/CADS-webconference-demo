// A beach ball to head: alone it is juggling, two people play it to each other. Raised brows kick it harder.
import { TAU, perFace, resizer, glintSprite, glowSprite, stamp, ease } from './art.js';

export const headball = {
  id: 'head-ball', icon: '🏐', category: 'mimik', name: { de: 'Kopfball', en: 'Head ball' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx, rand } = ctx;
    const skin = gfx.texture(ctx.canvas(256, 128, (c, w, h) => {
      ['#ff5a5f', '#fffaf0', '#ffc93c', '#fffaf0', '#3ab7f0', '#fffaf0'].forEach((k, i) => { c.fillStyle = k; c.fillRect(i * w / 6, 0, w / 6 + 1, h); c.fillStyle = 'rgba(40,40,70,0.22)'; c.fillRect(i * w / 6 - 0.7, 0, 1.6, h); });
      c.fillStyle = '#fffaf0'; c.fillRect(0, 0, w, h * 0.1); c.fillRect(0, h * 0.9, w, h * 0.1);
    }), { mipmap: true });
    const ball = gfx.geometry(geo.sphere(1, 36));
    const bandShape = (r0, y0, y1, k) => geo.lathe([[r0 - 0.012, y0], [r0 + k, y0 + 0.012], [r0 + k + 0.008, (y0 + y1) / 2], [r0 + k, y1 - 0.012], [r0 - 0.012, y1]], 44);
    const band = gfx.geometry(bandShape(0.545, -0.075, 0.075, 0.022)), stripes = gfx.geometry(geo.merge(bandShape(0.574, -0.042, -0.01, 0.012), bandShape(0.574, 0.01, 0.042, 0.012)));
    const hair = gfx.geometry(geo.sphere(1, 24));
    const glint = glintSprite(ctx), trail = glowSprite(ctx, '255,205,90'), shadow = glowSprite(ctx, '20,16,40');
    const sparks = ctx.particles({ max: 44, drag: 1.4 });
    const b = { x: 0, y: 0, vx: 0, vy: 0, r: 10, spin: 0, turn: 0, live: false, wait: 0.35, flash: 0, run: 0, squash: ctx.spring(1, { stiffness: 320, damping: 12 }), nx: 0 };
    const past = Array.from({ length: 9 }, () => ({ x: 0, y: 0, a: 0 }));
    const resize = resizer();
    let step = 0;
    const state = perFace(() => ({ px: null, py: 0, vx: 0, vy: 0, cool: 0, kick: 0, hop: ctx.spring(0, { stiffness: 220, damping: 10 }) }));

    const serve = (f) => {
      const face = f.faces[rand.int(0, Math.max(0, f.faces.length - 1))];
      Object.assign(b, { live: true, x: face ? ctx.clamp(face.anchor.crown.x + rand(-0.25, 0.25) * face.size, b.r, f.w - b.r) : f.w * rand(0.3, 0.7), y: -b.r * 1.2, vx: 0, vy: 0, run: 0 });
      past.forEach((q) => { q.a = 0; });
    };
    return {
      draw(f) {
        const size = f.faces.length ? f.faces.reduce((a, q) => a + q.size, 0) / f.faces.length : f.unit * 0.3;
        if (resize(f, [b], ['r'])) for (const face of f.faces) state(face).px = null;
        const radius = Math.min(size * 0.25, f.unit * 0.13);
        b.r = b.live ? ease(b.r, radius, 4, f.dt) : radius;
        for (const face of f.faces) {
          const me = state(face), o = face.at(0, -0.12, 0);
          if (me.px !== null && f.dt > 0) { me.vx = ease(me.vx, ctx.clamp((o.x - me.px) / f.dt, -6 * size, 6 * size), 18, f.dt); me.vy = ease(me.vy, ctx.clamp((o.y - me.py) / f.dt, -6 * size, 6 * size), 18, f.dt); }
          me.px = o.x; me.py = o.y; me.cool -= f.dt; me.kick = Math.max(0, me.kick - f.dt);
          if (face.trigger.browUp.justOn) me.kick = 0.45;
        }
        if (!b.live) { b.wait -= f.dt; if (b.wait <= 0) serve(f); }
        const g = f.h * 1.35, parts = 3, h = f.dt / parts;
        if (b.live) for (let k = 0; k < parts; k++) {
          b.vy += g * h; b.x += b.vx * h; b.y += b.vy * h;
          if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * 0.8; } else if (b.x > f.w - b.r) { b.x = f.w - b.r; b.vx = -Math.abs(b.vx) * 0.8; }
          for (const face of f.faces) { // close to the camera the ball bounces off the forehead, or it would never be seen
            const me = state(face), s = face.size, R = Math.min(s * 0.71, Math.max(s * 0.2, me.py - b.r * 2.1 - f.h * 0.13)), dx = b.x - me.px, dy = b.y - me.py, d = Math.hypot(dx, dy) || 1;
            if (d > R + b.r) continue;
            const nx = dx / d, ny = dy / d, into = (b.vx - me.vx) * nx + (b.vy - me.vy) * ny;
            b.x = me.px + nx * (R + b.r); b.y = me.py + ny * (R + b.r);
            if (into >= 0 || me.cool > 0) continue;
            me.cool = 0.14;
            const hard = me.kick > 0 || face.trigger.browUp.active;
            // Always high enough to come back, never far out of the picture.
            const room = Math.max(f.h * 0.08, b.y - b.r * (hard ? 0.3 : 1.05)), up = Math.sqrt(2 * g * room);
            b.vx = b.vx - 1.7 * into * nx + me.vx * 0.35;
            if (ny < 0.2) {
              b.vy = -ctx.clamp(up - Math.min(0, me.vy) * 0.2, 0, up * 1.12);
              const other = f.faces.find((q) => q !== face), time = 2 * up / g, goal = other ? other.anchor.crown.x : face.anchor.crown.x + rand(-0.3, 0.3) * s;
              b.vx = ctx.lerp(b.vx * 0.25, (goal - b.x) / time, other ? 0.92 : 0.8); // a helping hand: small children should be able to keep it up
              b.run++;
            } else b.vy += -1.6 * into * ny;
            b.vx = ctx.clamp(b.vx, -f.w * 1.3, f.w * 1.3);
            b.spin = b.vx / b.r * 0.6 + rand(-1, 1); b.squash.velocity = -7; b.nx = Math.atan2(ny, nx); b.flash = 1; me.hop.velocity += 1.1;
            const px = b.x - nx * b.r, py = b.y - ny * b.r;
            for (let i = 0; i < (hard ? 16 : 9); i++) { const a = rand(TAU), v = s * rand(0.5, hard ? 2 : 1.3); sparks.emit({ x: px, y: py, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: s * rand(0.07, 0.17), life: rand(0.3, 0.7), spin: 3 }); }
            break;
          }
        }
        if (b.live && b.y > f.h + b.r * 1.5) { b.live = false; b.wait = 0.7; }
        b.turn += b.spin * f.dt; b.flash = Math.max(0, b.flash - f.dt * 4);
        for (const face of f.faces) {
          const hop = state(face).hop.step(0, f.dt), o = { at: [0, -0.4 + hop * 0.3, -0.04], rot: [0.12, 0, 0] };
          f.solid(face, hair, { at: [0, -0.2, -0.05], scale: [0.565, 0.7, 0.565], hidden: true }); // the back of the band is behind the head
          f.solid(face, band, { ...o, color: face.slot ? [0.18, 0.62, 0.95] : [1, 0.32, 0.4], gloss: 0.04, rim: 0.3 });
          f.solid(face, stripes, { ...o, color: [1, 0.98, 0.94], gloss: 0.04 });
        }
        const q = b.squash.step(1, f.dt);
        if (b.live) f.solid(f.worldSpace(b.x, b.y, b.r, { rot: [0.5, 0, b.turn], z: f.w }), ball, { texture: skin, scale: [2 - q, q, 2 - q].map((v) => ctx.clamp(v, 0.75, 1.2)), gloss: 0.8, rim: 0.12 });

        const c = f.ctx;
        step += f.dt;
        if (step > 0.03) { step = 0; past.pop(); past.unshift({ x: b.x, y: b.y, a: b.live && b.run >= 3 ? 1 : 0 }); }
        c.globalCompositeOperation = 'lighter'; // after three in a row the ball draws a tail
        past.forEach((t, i) => { if (t.a && i) stamp(c, trail, t.x, t.y, b.r * (2 - i * 0.15), 0.34 * (1 - i / past.length)); });
        sparks.step(f.dt, f.detail); sparks.draw(c, glint);
        c.globalCompositeOperation = 'source-over';
        if (b.live) for (const face of f.faces) { // the ball darkens the hair just before it lands
          const o = face.at(0, -0.8, 0.1), near = 1 - Math.hypot(b.x - o.x, b.y + b.r - o.y) / (face.size * 0.8);
          if (near > 0 && b.y < o.y) stamp(c, shadow, ctx.lerp(o.x, b.x, 0.5), o.y + face.size * 0.12, face.size * 0.5, near * 0.4 * face.presence);
        }
      },
      dispose() {},
    };
  },
};
