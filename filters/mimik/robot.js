// Robot: metal skin, a visor whose eyes blink, look and smile along, and a mouth display that follows the mouth.
import { TAU, perFace, panel, onPanel, boxOutline, radial, glowSprite, stamp, ease } from './art.js';

const VW = 288, VH = 96, MW = 160, MH = 80;

export const robot = {
  id: 'robot', icon: '🤖', category: 'mimik', name: { de: 'Roboter', en: 'Robot' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx } = ctx;
    const skin = gfx.texture(ctx.faceCanvas(512, (c, uv, S) => {
      const g = c.createLinearGradient(0, S * 0.05, S * 0.2, S);
      [[0, '#eef3f8'], [0.35, '#b9c6d4'], [0.55, '#dfe7ee'], [0.8, '#9fb0c1'], [1, '#76889b']].forEach(([o, k]) => g.addColorStop(o, k));
      c.fillStyle = g; c.fillRect(0, 0, S, S);
      const seam = (draw) => { for (const [dx, k, w] of [[0, 'rgba(40,54,72,0.85)', 4.5], [2.4, 'rgba(255,255,255,0.75)', 1.8]]) { c.save(); c.translate(dx, dx); c.strokeStyle = k; c.lineWidth = w; c.beginPath(); draw(); c.stroke(); c.restore(); } };
      seam(() => { c.moveTo(S * 0.5, 0); c.lineTo(S * 0.5, S * 0.3); });
      for (const d of [-1, 1]) {
        const x = (v) => S * (0.5 + d * v);
        seam(() => { c.moveTo(x(0.5), S * 0.52); c.lineTo(x(0.3), S * 0.55); c.lineTo(x(0.19), S * 0.66); c.lineTo(x(0.17), S); });
        seam(() => { c.moveTo(x(0.1), S * 0.42); c.lineTo(x(0.085), S * 0.6); c.lineTo(x(0.19), S * 0.66); });
        for (const [u, v] of [[0.06, 0.12], [0.24, 0.17], [0.34, 0.585], [0.235, 0.68], [0.22, 0.8], [0.1, 0.9], [0.4, 0.565]]) {
          c.fillStyle = 'rgba(30,42,58,0.55)'; c.beginPath(); c.arc(x(u) + 1.5, S * v + 2, 7, 0, TAU); c.fill();
          c.fillStyle = radial(c, x(u) - 2, S * v - 2, 8, [[0, '#ffffff'], [0.5, '#c3ced9'], [1, '#6d7f92']]); c.beginPath(); c.arc(x(u), S * v, 6, 0, TAU); c.fill();
        }
      }
    }), { mipmap: true });
    const R = 0.6, Z = 0.61, eyes = boxOutline(0.46, 0.158, 5), mouthBox = boxOutline(0.225, 0.11, 5);
    const visor = gfx.geometry(panel(0.46, 0.158, R, Z)), visorRim = gfx.geometry(geo.tube(onPanel(eyes, R, Z), 0.026, 10));
    const mouth = gfx.geometry(panel(0.225, 0.11, 0.42, 0)), mouthRim = gfx.geometry(geo.tube(onPanel(mouthBox, 0.42, 0), 0.021, 10));
    const dome = gfx.geometry(geo.lathe(Array.from({ length: 17 }, (_, i) => { const a = i / 16 * Math.PI / 2; return [Math.max(0.0001, 0.585 * Math.sin(a)), -0.6 * Math.cos(a)]; }), 48));
    const rail = gfx.geometry(geo.lathe([[0.585, -0.045], [0.612, -0.04], [0.618, 0], [0.612, 0.04], [0.585, 0.045]], 44));
    const ear = gfx.geometry(geo.merge(geo.cylinder(0.125, 0.15, 0.07, 28), geo.transform(geo.cylinder(0.07, 0.085, 0.05, 24), { at: [0, -0.07, 0] })));
    const lamp = gfx.geometry(geo.sphere(1, 20));
    const base = gfx.geometry(geo.merge(geo.cylinder(0.05, 0.085, 0.05), geo.transform(geo.cylinder(0.03, 0.04, 0.03), { at: [0, -0.05, 0] })));
    const rod = gfx.geometry(geo.cylinder(0.011, 0.014, 0.18, 12));

    // Gaps between the light points. Painted over crisp shapes this reads as a real LED matrix.
    const matrix = (w, h, step) => ctx.canvas(w, h, (c) => {
      c.fillStyle = 'rgba(4,8,18,0.8)';
      for (let x = 0; x < w; x += step) c.fillRect(x, 0, step * 0.28, h);
      for (let y = 0; y < h; y += step) c.fillRect(0, y, w, step * 0.28);
      const g = c.createLinearGradient(0, 0, w * 0.35, h); g.addColorStop(0, 'rgba(190,225,255,0.34)'); g.addColorStop(0.3, 'rgba(190,225,255,0.05)'); g.addColorStop(0.31, 'rgba(190,225,255,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    });
    const gridV = matrix(VW, VH, 6), gridM = matrix(MW, MH, 6);
    const screen = (w, h) => { const canvas = ctx.canvas(w, h, (c) => { c.fillStyle = '#050a16'; c.fillRect(0, 0, w, h); }); return { canvas, c: canvas.getContext('2d'), tex: gfx.texture(canvas) }; };
    const screens = [0, 1].map(() => ({ v: screen(VW, VH), m: screen(MW, MH) }));
    const halo = glowSprite(ctx, '255,90,80'), aura = glowSprite(ctx, '70,220,255');
    const state = perFace(() => ({ hue: 188, gx: 0, gy: 0, lid: 1, wobble: ctx.spring(0, { stiffness: 140, damping: 5 }), lamp: 0, level: 0, smile: 0, boot: 0 }));

    function box(c, w, h, power) { c.beginPath(); boxOutline(w / 2 - 1, h / 2 - 1, power).forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](w / 2 + x, h / 2 + y)); c.closePath(); }
    function clear(c, w, h) {
      c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.clearRect(0, 0, w, h);
      box(c, w, h, 5); c.fillStyle = '#060c1a'; c.fill();
    }
    function paintEyes({ canvas, c, tex }, face, me, f) {
      clear(c, VW, VH);
      const color = `hsl(${me.hue},100%,62%)`, soft = `hsla(${me.hue},100%,55%,0.25)`;
      const boot = Math.min(1, me.boot / 0.6), wide = 1 + 0.22 * face.expr.browUp;
      [-1, 1].forEach((d) => {
        const lid = Math.max(0.09, (1 - (d < 0 ? face.expr.blinkL : face.expr.blinkR)) * wide) * boot;
        const x = VW * (0.5 + d * 0.225) + me.gx * 20, y = VH * 0.5 + me.gy * 10;
        for (const [grow, style] of [[9, soft], [0, color]]) {
          c.fillStyle = c.strokeStyle = style;
          if (me.smile > 0.5 && lid > 0.3) { // happy arcs
            c.lineWidth = 15 + grow * 1.6; c.lineCap = 'round'; c.beginPath(); c.arc(x, y + 20, 27, Math.PI * 1.12, Math.PI * 1.88); c.stroke();
          } else { const w = 46 + grow * 2, h = 56 * lid + grow * 2; c.beginPath(); c.roundRect(x - w / 2, y - h / 2, w, h, Math.min(16, h / 2)); c.fill(); }
        }
        if (me.smile <= 0.5 && lid > 0.5) { c.fillStyle = 'rgba(255,255,255,0.85)'; c.beginPath(); c.roundRect(x - 14 + me.gx * 8, y - 18 * lid, 13, 13, 4); c.fill(); }
      });
      const scan = (f.t * 0.45 % 1.6) * VW; c.fillStyle = `hsla(${me.hue},100%,75%,0.16)`; c.fillRect(scan, 0, 10, VH);
      c.globalCompositeOperation = 'source-atop'; c.drawImage(gridV, 0, 0); c.globalCompositeOperation = 'source-over';
      tex.update(canvas);
    }
    function paintMouth({ canvas, c, tex }, me, f) {
      clear(c, MW, MH);
      const n = 11, step = (MW - 28) / n;
      for (let i = 0; i < n; i++) {
        const u = (i - (n - 1) / 2) / ((n - 1) / 2), wave = 0.62 + 0.38 * Math.sin(f.t * (9 + i % 3 * 2.5) + i * 1.9);
        const h = 7 + me.level * (MH - 28) * (1 - 0.6 * u * u) * wave, y = MH / 2 + me.smile * (1 - me.level) * (9 - 20 * u * u);
        c.fillStyle = `hsl(${me.hue + 60 * me.level * (1 - Math.abs(u)) * 1.2},100%,60%)`;
        c.beginPath(); c.roundRect(14 + i * step + 1.5, y - h / 2, step - 3, h, 3); c.fill();
      }
      c.globalCompositeOperation = 'source-atop'; c.drawImage(gridM, 0, 0); c.globalCompositeOperation = 'source-over';
      tex.update(canvas);
    }
    return {
      draw(f) {
        for (const face of f.faces) f.faceMesh(face, { texture: skin, shade: 0.55, alpha: 0.97, feather: 0.25 });
        for (const face of f.faces) {
          const me = state(face), x = face.expr, s = face.size;
          me.boot += f.dt;
          const gaze = (iris, a, b, up, lo) => { const i = face.p(iris), p = face.p(a), q = face.p(b), t = face.p(up), l = face.p(lo), w = Math.hypot(q.x - p.x, q.y - p.y) || 1; return [ctx.clamp(((i.x - (p.x + q.x) / 2) * (q.x - p.x) + (i.y - (p.y + q.y) / 2) * (q.y - p.y)) / w / w * 4, -1, 1), ctx.clamp((i.y - (t.y + l.y) / 2) / w * 4, -1, 1)]; };
          const [gx, gy] = gaze(468, 33, 133, 159, 145);
          me.gx = ease(me.gx, gx, 10, f.dt); me.gy = ease(me.gy, gy, 10, f.dt);
          me.smile = ease(me.smile, face.trigger.smile.active && !face.trigger.mouthOpen.active ? 1 : 0, 14, f.dt);
          me.level = ease(me.level, x.mouthOpen, 22, f.dt);
          me.lamp = ease(me.lamp, face.trigger.browUp.active ? 1 : 0.25 + 0.2 * Math.sin(f.t * 3), 9, f.dt);
          me.hue = ease(me.hue, face.trigger.browUp.active ? 48 : face.trigger.smile.active ? 142 : 188, 6, f.dt);
          paintEyes(screens[face.slot].v, face, me, f); paintMouth(screens[face.slot].m, me, f);
          const steel = { color: [0.72, 0.78, 0.85], gloss: 0.85, rim: 0.35 }, dark = { color: [0.2, 0.25, 0.33], gloss: 0.8, rim: 0.3 }, accent = { color: [1, 0.5, 0.18], gloss: 0.6 };
          const on = { at: [0, -0.4, -0.06], rot: [0.1, 0, 0] };
          f.solid(face, dome, { ...on, ...steel }); f.solid(face, rail, { ...on, ...accent });
          for (const d of [-1, 1]) {
            f.solid(face, ear, { at: [d * 0.53, -0.06, -0.02], rot: [0, 0, d * Math.PI / 2], ...dark });
            f.solid(face, lamp, { at: [d * 0.655, -0.06, -0.02], scale: [0.025, 0.05, 0.05], color: [0.35, 0.95, 1], glow: 0.8 });
          }
          const w = me.wobble.step(face.roll + (face.trigger.browUp.active ? 0.12 * Math.sin(f.t * 25) : 0), f.dt) - face.roll;
          f.solid(face, base, { at: [0, -0.98, -0.02], ...accent });
          f.solid(face, rod, { at: [0, -1.04, -0.02], rot: [0, 0, w], ...steel });
          f.solid(face, lamp, { at: [Math.sin(w) * 0.21, -1.04 - Math.cos(w) * 0.2, -0.02], scale: 0.052, color: [1, 0.3 + 0.35 * me.lamp, 0.25], glow: 0.35 + 0.65 * me.lamp, gloss: 0.9 });
          f.solid(face, visor, { at: [0, -0.135, 0], texture: screens[face.slot].v.tex, glow: 0.92, gloss: 0.5, rim: 0 });
          f.solid(face, visorRim, { at: [0, -0.135, 0], ...dark });
          const jaw = face.anchor.mouth, top = face.at(0, 0.32, 0.52), yo = ctx.clamp(((jaw.x - top.x) * Math.sin(-face.roll) + (jaw.y - top.y) * Math.cos(face.roll)) / s, -0.1, 0.16);
          const m = { at: [0, 0.335 + yo * 0.8, 0.6], rot: [0.06, 0, 0], scale: [1, 1 + 0.35 * me.level, 1] };
          f.solid(face, mouth, { ...m, texture: screens[face.slot].m.tex, glow: 0.92, gloss: 0.5, rim: 0 });
          f.solid(face, mouthRim, { ...m, ...dark });
        }
        const c = f.ctx; c.globalCompositeOperation = 'lighter';
        for (const face of f.faces) {
          const me = state(face), w = me.wobble.value - face.roll, p = face.at(Math.sin(w) * 0.21, -1.04 - Math.cos(w) * 0.2, -0.02);
          stamp(c, halo, p.x, p.y, face.size * 0.45, me.lamp * 0.9 * face.presence);
          const v = face.at(0, -0.135, 0.6); stamp(c, aura, v.x, v.y, face.size * 1.5, 0.16 * face.presence);
        }
        c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};
