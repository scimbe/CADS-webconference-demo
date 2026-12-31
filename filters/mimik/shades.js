// Sunglasses resting in the hair. Raised brows flip them down, raising the brows again pushes them back up.
import { TAU, perFace, boxOutline, puff, glintSprite, glowSprite, stamp } from './art.js';

const W = 256, H = 128;

export const shades = {
  id: 'flip-shades', icon: '😎', category: 'mimik', name: { de: 'Coole Brille', en: 'Cool shades' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx } = ctx;
    // One lens, wider at the top. All coordinates are relative to the hinge line between the temples.
    const lens = boxOutline(0.205, 0.158, 3.2).map(([x, y]) => [x * (1 - y * 0.55) + 0.01, y]);
    const bend = (x) => 0.585 - 0.42 * x * x;
    const place = (side, pts) => pts.map(([x, y]) => { const X = side * (0.222 + x); return [X, y, bend(X)]; });
    const rims = geo.merge(...[-1, 1].map((d) => { const p = place(d, lens); return geo.tube([...p, p[0], p[1]], 0.021, 10); }));
    const arms = geo.merge(geo.tube([[-0.035, -0.055, 0.588], [0, -0.075, 0.598], [0.035, -0.055, 0.588]], 0.02),
      ...[-1, 1].map((d) => geo.tube([[d * 0.43, -0.07, 0.505], [d * 0.5, -0.075, 0.44], [d * 0.545, -0.06, 0.3], [d * 0.548, -0.045, 0.12], [d * 0.53, -0.02, -0.05]], (v) => 0.024 - 0.008 * v)));
    const frame = gfx.geometry(geo.merge(rims, arms));
    // Lens surface follows the bent frame; u runs over both lenses, so that one picture spans the pair.
    const glass = [-1, 1].map((d) => {
      const g = puff(lens, 0.012, 4);
      for (let i = 0; i < g.positions.length; i += 3) {
        const x = d * (0.222 + g.positions[i]);
        g.positions[i] = x; g.positions[i + 2] = bend(x) + g.positions[i + 2] * 0.5;
        g.uvs[i / 3 * 2] = 0.5 + x / 0.9;
        const l = Math.hypot(0.84 * x, 1); g.normals[i] = 0.84 * x / l; g.normals[i + 1] = g.positions[i + 1] * 0.9; g.normals[i + 2] = 1 / l;
      }
      return g;
    });
    const lenses = gfx.geometry(geo.merge(...glass));
    const studs = gfx.geometry(geo.merge(...[-1, 1].map((d) => geo.transform(geo.sphere(0.013, 10), { at: [d * 0.425, -0.075, 0.538] }))));

    // The world that mirrors in the lenses: evening sun over the sea, palms on both sides.
    const world = ctx.canvas(W * 1.5, H * 1.5, (c, w, h) => {
      const sky = c.createLinearGradient(0, 0, 0, h);
      [[0, '#1c1450'], [0.3, '#7b2a86'], [0.5, '#f2557a'], [0.64, '#ffb14e'], [0.655, '#ffd98a']].forEach(([o, k]) => sky.addColorStop(o, k));
      c.fillStyle = sky; c.fillRect(0, 0, w, h * 0.66);
      const sea = c.createLinearGradient(0, h * 0.65, 0, h);
      [[0, '#e8697c'], [0.25, '#7a3488'], [1, '#170f3d']].forEach(([o, k]) => sea.addColorStop(o, k));
      c.fillStyle = sea; c.fillRect(0, h * 0.65, w, h);
      for (const sx of [0.28, 0.72]) {
        c.fillStyle = 'rgba(255,240,180,0.28)'; c.beginPath(); c.arc(w * sx, h * 0.6, h * 0.2, Math.PI, TAU); c.fill();
        c.fillStyle = '#fff3bd'; c.beginPath(); c.arc(w * sx, h * 0.63, h * 0.125, Math.PI, TAU); c.fill();
        for (let i = 0; i < 7; i++) { c.fillStyle = `rgba(255,226,150,${0.75 - i * 0.09})`; c.fillRect(w * sx - h * (0.14 - i * 0.012), h * (0.675 + i * 0.036), h * (0.28 - i * 0.024), h * 0.014); }
      }
      c.strokeStyle = c.fillStyle = '#1a0d33'; c.lineCap = 'round';
      for (const [px, lean] of [[0.12, 0.05], [0.89, -0.05], [0.5, 0.03]]) {
        const tx = w * (px + lean), ty = h * 0.36;
        c.lineWidth = h * 0.022; c.beginPath(); c.moveTo(w * px, h * 0.8); c.quadraticCurveTo(w * px, h * 0.55, tx, ty); c.stroke();
        for (let i = 0; i < 7; i++) { const a = Math.PI + i / 6 * Math.PI, x = tx + Math.cos(a) * h * 0.2, y = ty + Math.sin(a) * h * 0.1 + h * 0.07; c.beginPath(); c.moveTo(tx, ty); c.quadraticCurveTo(tx + Math.cos(a) * h * 0.12, ty + Math.sin(a) * h * 0.17, x, y); c.quadraticCurveTo(tx + Math.cos(a) * h * 0.1, ty + Math.sin(a) * h * 0.08, tx, ty); c.fill(); }
      }
    });
    const views = [0, 1].map(() => { const canvas = ctx.canvas(W, H, (c) => { c.fillStyle = '#201848'; c.fillRect(0, 0, W, H); }); return { canvas, c: canvas.getContext('2d'), tex: gfx.texture(canvas) }; });
    const glint = glintSprite(ctx), halo = glowSprite(ctx, '255,196,120');
    const dust = ctx.particles({ max: 40, drag: 2.2 });
    const state = perFace(() => ({ down: false, angle: ctx.spring(1.02, { stiffness: 150, damping: 13 }), landed: 9, shine: 9, wait: 0 }));

    const paint = (v, face, me, f) => {
      const { c } = v, x = -W * 0.25 - Math.sin(face.yaw) * W * 0.24 + Math.sin(f.t * 0.5) * 3, y = -H * 0.25 - Math.sin(face.pitch) * H * 0.35;
      c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1;
      c.drawImage(world, x, y);
      const dark = c.createLinearGradient(0, 0, 0, H);
      dark.addColorStop(0, 'rgba(10,5,35,0.55)'); dark.addColorStop(0.45, 'rgba(10,5,35,0)');
      c.fillStyle = dark; c.fillRect(0, 0, W, H);
      // Standing reflection plus a sweep of light after landing.
      const bar = (at, width, a) => { c.fillStyle = `rgba(255,255,255,${a})`; c.beginPath(); c.moveTo(at, 0); c.lineTo(at + width, 0); c.lineTo(at + width - H * 0.55, H); c.lineTo(at - H * 0.55, H); c.fill(); };
      for (const o of [0, W / 2]) { bar(o + W * 0.17 + Math.sin(face.yaw) * 30, 15, 0.2); bar(o + W * 0.25 + Math.sin(face.yaw) * 30, 5, 0.2); }
      if (me.shine < 0.7) bar(-20 + me.shine / 0.7 * (W + 110), 42, 0.6 * Math.sin(me.shine / 0.7 * Math.PI));
      v.tex.update(v.canvas);
    };
    return {
      draw(f) {
        for (const face of f.faces) {
          const me = state(face), s = face.size;
          me.wait -= f.dt; me.landed += f.dt; me.shine += f.dt;
          if (face.trigger.browUp.justOn && me.wait <= 0) { me.down = !me.down; me.wait = 0.35; me.falling = me.down; }
          const a = me.angle.step(me.down ? 0 : 1.02, f.dt);
          if (a < 0) { me.angle.value = 0; me.angle.velocity *= -0.28; } // stops on the nose, with one small bounce
          if (me.falling && a < 0.03) {
            me.falling = false; me.landed = 0; me.shine = 0;
            for (let i = 0; i < 16; i++) { const q = i / 16 * TAU, v = s * ctx.rand(0.7, 1.5), o = face.at(Math.cos(q) * 0.45, -0.12 + Math.sin(q) * 0.2, 0.5); dust.emit({ x: o.x, y: o.y, vx: Math.cos(q) * v, vy: Math.sin(q) * v, size: s * ctx.rand(0.06, 0.15), life: ctx.rand(0.35, 0.7), spin: 3 }); }
          }
          paint(views[face.slot], face, me, f);
          const o = { at: [0, -0.125, 0], rot: [Math.max(0, me.angle.value) + 0.03, 0, 0] };
          f.solid(face, frame, { ...o, color: [0.11, 0.1, 0.14], gloss: 0.95, rim: 0.35 });
          f.solid(face, studs, { ...o, color: [1, 0.82, 0.4], gloss: 1 });
          f.solid(face, lenses, { ...o, texture: views[face.slot].tex, gloss: 0.9, glow: 0.75, rim: 0.1, alpha: 0.985 });
        }
        const c = f.ctx;
        dust.step(f.dt, f.detail);
        c.globalCompositeOperation = 'lighter';
        dust.draw(c, glint);
        for (const face of f.faces) {
          const me = state(face), s = face.size, up = 0.5 + 0.5 * Math.sin(f.t * 1.7);
          c.globalAlpha = face.presence;
          if (me.landed < 0.9) {
            const k = me.landed / 0.9, p = face.at(0.36, -0.235, 0.56), size = s * 0.58 * Math.sin(Math.min(1, k * 1.25) * Math.PI) ** 0.7 || 0;
            stamp(c, halo, p.x, p.y, size * 1.1, 0.8); stamp(c, glint, p.x, p.y, size, 1, k * 0.9);
          } else if (me.down && up > 0.8) { const p = face.at(-0.37, -0.235, 0.56); stamp(c, glint, p.x, p.y, s * 0.28 * (up - 0.8) * 5, 0.9, f.t * 0.4); }
        }
        c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};
