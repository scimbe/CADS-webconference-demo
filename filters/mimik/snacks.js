// Fruit and biscuits fall from the sky. An open mouth catches them; everything caught lands in the bowl on the head. 2D only.
import { TAU, perFace, resizer, radial, glossySprite, starOutline, stamp } from './art.js';

const FULL = 8;
// Places in the bowl: x, y (head space), turn.
const HEAP = [[-0.27, -0.77, -0.4], [0.27, -0.77, 0.5], [-0.09, -0.79, 0.2], [0.1, -0.79, -0.3], [-0.18, -0.9, 0.3], [0.18, -0.9, -0.2], [0, -0.93, 0.1], [0.02, -1.03, -0.3]];

function drawings(ctx) {
  const S = 128, sprite = (draw) => ctx.canvas(S, S, (c) => { c.translate(64, 64); c.lineJoin = c.lineCap = 'round'; draw(c); });
  const shine = (c, x, y, rx, ry, a, k = 0.8) => { c.save(); c.translate(x, y); c.rotate(a); c.scale(1, ry / rx); c.fillStyle = radial(c, 0, 0, rx, [[0, `rgba(255,255,255,${k})`], [0.5, `rgba(255,255,255,${k * 0.6})`], [1, 'rgba(255,255,255,0)']]); c.beginPath(); c.arc(0, 0, rx, 0, TAU); c.fill(); c.restore(); };
  const leafy = (c, n, len, y, color = ['#8ed44f', '#2f7d2f']) => { for (let i = 0; i < n; i++) { c.save(); c.translate(0, y); c.rotate((i / (n - 1) - 0.5) * 3.4); const g = c.createLinearGradient(0, 0, 0, -len); g.addColorStop(0, color[1]); g.addColorStop(1, color[0]); c.fillStyle = g; c.beginPath(); c.moveTo(-7, 0); c.quadraticCurveTo(-9, -len * 0.6, 0, -len); c.quadraticCurveTo(9, -len * 0.6, 7, 0); c.fill(); c.restore(); } };
  return [
    { crumb: '#ff5a5a', art: sprite((c) => { // strawberry
      c.fillStyle = radial(c, -16, -14, 84, [[0, '#ff8c7d'], [0.4, '#f5313f'], [1, '#990b28']]);
      c.beginPath(); c.moveTo(0, 56); c.bezierCurveTo(-30, 44, -56, 2, -42, -22); c.bezierCurveTo(-30, -40, -10, -34, 0, -30); c.bezierCurveTo(10, -34, 30, -40, 42, -22); c.bezierCurveTo(56, 2, 30, 44, 0, 56); c.fill();
      for (let r = 0; r < 5; r++) for (let i = -2; i <= 2; i++) { const y = -14 + r * 14, x = (i + (r % 2) * 0.5) * 17 * (1 - r * 0.1); if (Math.abs(x) > 38 - r * 7.5) continue; c.fillStyle = 'rgba(110,5,20,0.45)'; c.beginPath(); c.ellipse(x + 0.8, y + 1.2, 2.8, 4, 0, 0, TAU); c.fill(); c.fillStyle = '#ffe08a'; c.beginPath(); c.ellipse(x, y, 2, 3.2, 0, 0, TAU); c.fill(); }
      shine(c, -24, -10, 15, 8, -0.9, 0.7); leafy(c, 7, 25, -29);
    }) },
    { crumb: '#c98a4b', art: sprite((c) => { // biscuit with chocolate
      c.beginPath(); for (let i = 0; i <= 60; i++) { const a = i / 60 * TAU, r = 50 + 1.8 * Math.sin(a * 7) + 1.3 * Math.sin(a * 11 + 1); c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
      c.fillStyle = radial(c, -14, -18, 78, [[0, '#f6cf92'], [0.5, '#dc9f58'], [0.82, '#b87434'], [1, '#8a4f1e']]); c.fill(); c.save(); c.clip();
      for (let i = 0; i < 26; i++) { const a = i * 2.4, r = Math.sqrt(i / 26) * 46; c.fillStyle = i % 2 ? 'rgba(255,235,190,0.4)' : 'rgba(120,66,24,0.25)'; c.beginPath(); c.arc(Math.cos(a) * r, Math.sin(a) * r, 2.5 + i % 3, 0, TAU); c.fill(); }
      for (const [x, y, r] of [[-22, -20, 10], [16, -27, 8.5], [28, 6, 10], [-4, 2, 8], [-30, 14, 8.5], [6, 30, 10], [-14, 34, 6]]) { c.fillStyle = 'rgba(70,30,8,0.45)'; c.beginPath(); c.arc(x + 1.5, y + 2.5, r + 1, 0, TAU); c.fill(); c.fillStyle = radial(c, x - 3, y - 4, r * 1.6, [[0, '#8d5433'], [0.5, '#4f2814'], [1, '#2c1208']]); c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); }
      c.restore();
    }) },
    { crumb: '#ffe066', art: sprite((c) => { // banana
      c.rotate(-0.35); const path = () => { c.beginPath(); c.moveTo(-50, -22); c.bezierCurveTo(-38, 40, 26, 50, 54, 2); c.bezierCurveTo(58, -4, 52, -10, 46, -6); c.bezierCurveTo(22, 12, -14, 6, -34, -30); c.bezierCurveTo(-40, -36, -52, -32, -50, -22); };
      const g = c.createLinearGradient(-6, -10, 6, 44); g.addColorStop(0, '#fff08a'); g.addColorStop(0.45, '#ffd62e'); g.addColorStop(1, '#d08a0a'); path(); c.fillStyle = g; c.fill(); c.save(); path(); c.clip();
      c.strokeStyle = 'rgba(170,105,5,0.5)'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(-44, -26); c.bezierCurveTo(-26, 26, 22, 34, 52, -2); c.stroke(); c.restore();
      c.fillStyle = '#6b4a1c'; c.beginPath(); c.ellipse(-43, -31, 7, 5, 0.5, 0, TAU); c.fill(); c.beginPath(); c.ellipse(52, -3, 4.5, 6, 0.6, 0, TAU); c.fill(); shine(c, -18, 8, 20, 5, 0.75, 0.75);
    }) },
    { crumb: '#ff9ad0', art: sprite((c) => { // ring doughnut
      const ring = (R, r) => { c.beginPath(); c.arc(0, 0, R, 0, TAU); c.arc(0, 0, r, 0, TAU, true); };
      ring(52, 15); c.fillStyle = radial(c, -10, -12, 74, [[0, '#ffdca0'], [0.5, '#e8ab5e'], [1, '#a8652a']]); c.fill();
      c.beginPath(); for (let i = 0; i <= 60; i++) { const a = i / 60 * TAU, r = 45 + 2.6 * Math.sin(a * 6) + 1.6 * Math.sin(a * 9 + 2); c.lineTo(Math.cos(a) * r, Math.sin(a) * r); } c.arc(0, 0, 20, TAU, 0, true);
      c.fillStyle = radial(c, -14, -18, 72, [[0, '#ffc7e4'], [0.45, '#ff7dbd'], [1, '#cf3d88']]); c.fill();
      c.lineWidth = 4.5; for (let i = 0; i < 17; i++) { const a = i * 2.399, r = 27 + i * 7 % 14; c.strokeStyle = ['#fff', '#ffe04d', '#5ad1ff', '#8cf07a', '#a67bff'][i % 5]; c.save(); c.translate(Math.cos(a) * r, Math.sin(a) * r); c.rotate(i * 1.7); c.beginPath(); c.moveTo(-3.5, 0); c.lineTo(3.5, 0); c.stroke(); c.restore(); }
      shine(c, -23, -25, 16, 7, -0.75, 0.75);
    }) },
    { crumb: '#ff6b6b', art: sprite((c) => { // slice of melon
      c.rotate(0.2); const half = (r) => { c.beginPath(); c.arc(0, -22, r, 0, Math.PI); c.closePath(); };
      half(60); c.fillStyle = radial(c, 0, -22, 60, [[0, '#7ed957'], [0.9, '#3f9c3a'], [1, '#1f6b2c']]); c.fill(); half(53); c.fillStyle = '#e9ffd2'; c.fill(); half(48);
      c.fillStyle = radial(c, -8, -20, 52, [[0, '#ff8f86'], [0.6, '#fb4d57'], [1, '#e23248']]); c.fill();
      for (const [x, y] of [[-28, -8], [-10, -4], [10, -6], [28, -9], [-18, 11], [1, 14], [19, 9]]) { c.save(); c.translate(x, y); c.rotate(-x * 0.02); c.fillStyle = '#2b1416'; c.beginPath(); c.ellipse(0, 0, 2.8, 5, 0, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,0.7)'; c.beginPath(); c.arc(-0.8, -2, 1, 0, TAU); c.fill(); c.restore(); }
    }) },
    { crumb: '#ffb347', art: sprite((c) => { // orange
      c.fillStyle = radial(c, -18, -18, 82, [[0, '#ffd08a'], [0.4, '#ff9b23'], [1, '#c25504']]); c.beginPath(); c.arc(0, 6, 48, 0, TAU); c.fill();
      c.fillStyle = 'rgba(170,70,0,0.22)'; for (let i = 0; i < 40; i++) { const a = i * 2.4, r = Math.sqrt(i / 40) * 44; c.beginPath(); c.arc(Math.cos(a) * r, 6 + Math.sin(a) * r, 1.4, 0, TAU); c.fill(); }
      shine(c, -19, -14, 15, 10, -0.7, 0.8); c.save(); c.rotate(0.5); leafy(c, 2, 34, -36); c.restore();
    }) },
  ];
}

export const snacks = {
  id: 'snack-catch', icon: '🍓', category: 'mimik', name: { de: 'Naschregen', en: 'Snack rain' },
  needs: { face: true },
  create(ctx) {
    const { rand } = ctx, foods = drawings(ctx), art = foods.map((k) => k.art);
    // Bowl in two parts, so that the fruit lies inside.
    const back = ctx.canvas(320, 150, (c) => { const g = c.createLinearGradient(0, 0, 320, 0); [[0, '#1b5f86'], [0.5, '#2c86b8'], [1, '#134a6b']].forEach(([o, k]) => g.addColorStop(o, k)); c.fillStyle = g; c.beginPath(); c.ellipse(160, 36, 152, 30, 0, 0, TAU); c.fill(); });
    const front = ctx.canvas(320, 150, (c) => {
      const shape = () => { c.beginPath(); c.moveTo(6, 34); c.bezierCurveTo(20, 122, 78, 146, 160, 146); c.bezierCurveTo(242, 146, 300, 122, 314, 34); c.bezierCurveTo(286, 78, 34, 78, 6, 34); };
      const g = c.createLinearGradient(0, 0, 320, 60); [[0, '#7ad7ff'], [0.35, '#3aa9e8'], [1, '#14608f']].forEach(([o, k]) => g.addColorStop(o, k)); shape(); c.fillStyle = g; c.fill(); c.save(); shape(); c.clip();
      for (let i = 0; i < 9; i++) { const x = 24 + i * 34; c.fillStyle = radial(c, x - 4, 99 - 4, 13, [[0, '#ffffff'], [0.7, '#ffe9b0'], [1, '#eab54a']]); c.beginPath(); c.arc(x, 82 + 22 * Math.sin(i / 8 * Math.PI), 10, 0, TAU); c.fill(); }
      const low = c.createLinearGradient(0, 60, 0, 150); low.addColorStop(0.3, 'rgba(4,30,60,0)'); low.addColorStop(1, 'rgba(4,30,60,0.55)'); c.fillStyle = low; c.fillRect(0, 0, 320, 150);
      c.fillStyle = 'rgba(255,255,255,0.35)'; c.beginPath(); c.ellipse(62, 88, 14, 34, 0.55, 0, TAU); c.fill(); c.restore();
      c.strokeStyle = '#c9f0ff'; c.lineWidth = 7; c.lineCap = 'round'; c.beginPath(); c.moveTo(6, 34); c.bezierCurveTo(34, 78, 286, 78, 314, 34); c.stroke();
    });
    const star = glossySprite(ctx, starOutline(), ['#fff6c4', '#ffcc33', '#d98a0b'], 80);
    const crumbs = ctx.particles({ max: 60, drag: 0.6 }), stars = ctx.particles({ max: 36, drag: 0.7 }), rings = ctx.particles({ max: 6 });
    const pool = Array.from({ length: 12 }, () => ({ on: false, x: 0, y: 0, vx: 0, vy: 0, kind: 0, size: 1, rot: 0, spin: 0, eat: -1, t: 0 }));
    const state = perFace(() => ({ heap: [], sway: ctx.spring(0, { stiffness: 90, damping: 7 }), cheer: 0 }));
    const resize = resizer();
    let wait = 0, turn = 0, last = -1;

    const spawn = (f) => {
      const p = pool.find((q) => !q.on);
      if (!p) return;
      const face = f.faces.length ? f.faces[turn++ % f.faces.length] : null, s = face?.size ?? f.unit * 0.3;
      let kind = rand.int(0, art.length - 1); if (kind === last) kind = (kind + 1) % art.length; last = kind;
      // Down beside the face, never across the eyes. The mouth pulls them in once they have passed.
      const m = face?.anchor.mouth.x, side = m < s ? 1 : m > f.w - s ? -1 : rand() < 0.5 ? -1 : 1;
      const x = face ? m + side * rand(0.72, 1.05) * s : rand(0.1, 0.9) * f.w;
      Object.assign(p, { on: true, x: ctx.clamp(x, s * 0.15, f.w - s * 0.15), y: -s * 0.2, vx: 0, vy: f.h * rand(0.2, 0.3), kind, size: s * rand(0.32, 0.4), rot: rand(TAU), spin: rand(-1.6, 1.6), eat: -1, t: 0 });
    };
    return {
      draw(f) {
        const c = f.ctx;
        resize(f, pool, ['size']);
        wait -= f.dt;
        if (wait <= 0) { spawn(f); wait = rand(0.55, 0.95) / Math.max(1, f.faces.length * 0.8); }
        // Falling and catching.
        for (const p of pool) {
          if (!p.on) continue;
          p.t += f.dt;
          if (p.eat >= 0) {
            const face = f.faces.find((q) => q.slot === p.eat);
            if (!face) { p.on = false; continue; }
            const m = face.anchor.mouth, k = Math.min(1, p.t / 0.2);
            p.x = ctx.lerp(p.sx, m.x, k); p.y = ctx.lerp(p.sy, m.y, k); p.shrink = 1 - 0.75 * k * k;
            if (k < 1) continue;
            p.on = false;
            const me = state(face), s = face.size;
            for (let i = 0; i < 12; i++) crumbs.emit({ x: m.x, y: m.y, vx: rand(-1.4, 1.4) * s, vy: rand(-1.6, 0.1) * s, size: s * rand(0.025, 0.055), life: rand(0.4, 0.8), kind: p.kind, spin: 4 });
            for (let i = 0; i < 5; i++) stars.emit({ x: m.x, y: m.y, vx: rand(-1.5, 1.5) * s, vy: rand(-1.8, -0.6) * s, size: s * rand(0.09, 0.16), life: rand(0.5, 0.9), spin: rand(-4, 4) });
            rings.emit({ x: m.x, y: m.y, size: s * 0.3, grow: s * 2.2, life: 0.3, alpha: 0.8 });
            if (me.heap.length < FULL) me.heap.push({ kind: p.kind, drop: ctx.spring(-0.45, { stiffness: 170, damping: 13 }) });
            if (me.heap.length === FULL && !me.cheer) me.cheer = 1.6;
            continue;
          }
          let pull = null;
          for (const face of f.faces) {
            if (!face.trigger.mouthOpen.active) continue;
            const m = face.anchor.mouth, d = Math.hypot(m.x - p.x, m.y - p.y) / face.size;
            if (d < 0.36) { p.eat = face.slot; p.t = 0; p.sx = p.x; p.sy = p.y; break; }
            if (d < 1.25 && p.y < m.y + face.size * 0.3 && p.y > face.anchor.noseBase.y - face.size * 0.12) pull = { m, k: 1.35 - d };
          }
          if (p.eat >= 0) continue;
          for (const face of f.faces) { // heads move: keep clear of brows and eyes
            const e = face.anchor.noseBridge, dx = p.x - e.x, s = face.size;
            if (Math.abs(dx) < s * 0.7 && p.y > e.y - s * 0.55 && p.y < e.y + s * 0.25) p.vx += Math.sign(dx || 1) * s * 9 * f.dt;
          }
          p.vy += f.h * 0.09 * f.dt;
          p.vx = pull ? p.vx + (pull.m.x - p.x) * pull.k * 22 * f.dt : p.vx * Math.exp(-2 * f.dt);
          p.x += p.vx * f.dt; p.y += p.vy * f.dt; p.rot += p.spin * f.dt; p.shrink = 1;
          if (p.y > f.h + p.size) p.on = false;
        }
        for (const face of f.faces) {
          const me = state(face), s = face.size, sway = me.sway.step(face.roll, f.dt) - face.roll;
          if (me.cheer > 0) {
            me.cheer -= f.dt;
            if (me.cheer <= 0) { // a full bowl goes off like a firework
              me.cheer = 0;
              for (const [i, q] of me.heap.entries()) { const [x, y] = HEAP[i], o = face.at(x * 1.22, y - 0.2, 0); for (let k = 0; k < 4; k++) stars.emit({ x: o.x, y: o.y, vx: (x * 3 + rand(-0.8, 0.8)) * s, vy: -rand(0.8, 2.4) * s, size: s * rand(0.1, 0.2), life: rand(0.8, 1.5), spin: rand(-5, 5) }); crumbs.emit({ x: o.x, y: o.y, vx: x * 4 * s, vy: -2 * s, size: s * 0.06, life: 1, kind: q.kind }); }
              me.heap = [];
            }
          }
          const jump = me.cheer > 0 ? 0.03 * Math.abs(Math.sin(f.t * 16)) : 0;
          c.globalAlpha = face.presence;
          // On the crown. Close to the camera there is no room above the head: then it slides down as far as the hairline.
          const top = face.at(0, -1.02, 0), low = ctx.clamp((s * 0.12 - top.y) / s, 0, 0.3);
          face.local(c, sway * 0.12, -0.86 + low - jump, 0, () => {
            c.rotate(sway * 0.5);
            c.scale(1.22, 1.1);
            c.fillStyle = 'rgba(0,0,0,0.16)'; c.beginPath(); c.ellipse(0, 0.2, 0.3, 0.045, 0, 0, TAU); c.fill();
            c.drawImage(back, -0.48, -0.225, 0.96, 0.45);
            me.heap.forEach((q, i) => { const [x, y, a] = HEAP[i], d = q.drop.step(0, f.dt); c.save(); c.translate(x, y + 0.62 + d + 0.02); c.rotate(a + sway * 0.6); c.drawImage(art[q.kind], -0.17, -0.17, 0.34, 0.34); c.restore(); });
            c.drawImage(front, -0.48, -0.225, 0.96, 0.45);
          });
          c.globalAlpha = 1;
        }
        for (const p of pool) if (p.on) stamp(c, art[p.kind], p.x, p.y, p.size * (p.shrink ?? 1), 1, p.rot);
        crumbs.gravity = f.unit * 2.2; stars.gravity = f.unit * 1.5;
        crumbs.step(f.dt, f.detail); stars.step(f.dt, f.detail); rings.step(f.dt, 2);
        crumbs.draw(c, (g, p) => { g.fillStyle = foods[p.kind].crumb; g.beginPath(); g.ellipse(0, 0, p.size / 2, p.size / 3, 0, 0, TAU); g.fill(); });
        rings.draw(c, (g, p) => { g.strokeStyle = '#fff4cf'; g.lineWidth = Math.max(1, f.unit * 0.007); g.beginPath(); g.arc(0, 0, p.size / 2, 0, TAU); g.stroke(); });
        stars.draw(c, star);
      },
      dispose() {},
    };
  },
};
