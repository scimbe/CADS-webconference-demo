// Butterflies rest on a wreath of flowers. A blink startles one of them, eyes kept shut let all of them fly. 2D only.
import { TAU, perFace, radial, glintSprite, stamp, due } from './art.js';

const KINDS = [['#ffe08a', '#ff9a2e', '#7a2d0a'], ['#b8f1ff', '#2f8dff', '#10275e'], ['#ffd0ef', '#f0489c', '#5e0f49'], ['#dcffb8', '#46c26a', '#0f4a35']];
// Seats in head space: x, y, z, resting angle, size.
const SEATS = [[-0.44, -0.5, 0.26, -0.55, 0.36], [0.13, -0.665, 0.4, 0.2, 0.38], [0.5, -0.4, 0.2, 0.75, 0.33], [-0.17, -0.7, 0.38, -0.25, 0.3], [0.02, -0.015, 0.63, 0.12, 0.26]];
const FLOWERS = [[-0.545, -0.3, 0.12, 0.2, 0], [-0.5, -0.43, 0.2, 0.25, 1], [-0.395, -0.545, 0.29, 0.29, 2], [-0.25, -0.625, 0.37, 0.24, 3], [-0.085, -0.665, 0.4, 0.31, 0], [0.085, -0.665, 0.4, 0.24, 1], [0.25, -0.625, 0.37, 0.3, 2], [0.395, -0.545, 0.29, 0.25, 0], [0.5, -0.43, 0.2, 0.28, 3], [0.545, -0.3, 0.12, 0.2, 2]];

export const butterflies = {
  id: 'butterflies', icon: '🦋', category: 'mimik', name: { de: 'Schmetterlinge', en: 'Butterflies' },
  needs: { face: true },
  create(ctx) {
    const { rand } = ctx;
    // Right pair of wings; the left pair is the same picture mirrored.
    const wings = KINDS.map(([light, base, dark]) => ctx.canvas(128, 176, (c, w) => {
      const wing = (path, x, y, r) => {
        path(); c.fillStyle = radial(c, x, y, r, [[0, light], [0.5, base], [0.86, base], [1, dark]]); c.fill();
        c.save(); path(); c.clip();
        c.strokeStyle = dark; c.globalAlpha = 0.45; c.lineWidth = 1.6;
        for (let i = 0; i < 6; i++) { const a = -1.15 + i * 0.42; c.beginPath(); c.moveTo(0, 88); c.quadraticCurveTo(w * 0.4, 88 + Math.sin(a) * 40, Math.cos(a) * w * 1.1, 88 + Math.sin(a) * w * 1.1); c.stroke(); }
        c.globalAlpha = 1; path(); c.strokeStyle = dark; c.lineWidth = 11; c.stroke(); c.restore();
      };
      wing(() => { c.beginPath(); c.moveTo(1, 90); c.bezierCurveTo(14, 104, 60, 92, 82, 108); c.bezierCurveTo(108, 130, 74, 176, 48, 164); c.bezierCurveTo(22, 152, 10, 118, 1, 90); }, 30, 112, 74);
      wing(() => { c.beginPath(); c.moveTo(1, 90); c.bezierCurveTo(10, 40, 62, -4, 108, 8); c.bezierCurveTo(134, 20, 122, 74, 96, 92); c.bezierCurveTo(66, 108, 22, 102, 1, 90); }, 40, 62, 96);
      c.fillStyle = 'rgba(255,255,255,0.9)';
      for (const [x, y, r] of [[107, 24, 4.5], [113, 42, 3.8], [109, 60, 3.2], [98, 14, 3], [76, 144, 3.4], [84, 130, 2.8], [62, 156, 2.8]]) { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); }
      c.fillStyle = dark; c.beginPath(); c.ellipse(74, 48, 11, 9, 0.4, 0, TAU); c.fill();
      c.fillStyle = light; c.beginPath(); c.ellipse(74, 48, 5.5, 4.5, 0.4, 0, TAU); c.fill();
      const sheen = c.createLinearGradient(0, 0, w, 120); sheen.addColorStop(0.2, 'rgba(255,255,255,0)'); sheen.addColorStop(0.45, 'rgba(255,255,255,0.28)'); sheen.addColorStop(0.62, 'rgba(255,255,255,0)');
      c.globalCompositeOperation = 'source-atop'; c.fillStyle = sheen; c.fillRect(0, 0, w, 176);
    }));
    const body = ctx.canvas(48, 128, (c) => {
      c.translate(24, 0); c.strokeStyle = '#2a1a22'; c.lineWidth = 2.2; c.lineCap = 'round';
      for (const d of [-1, 1]) { c.beginPath(); c.moveTo(d * 2, 38); c.quadraticCurveTo(d * 5, 16, d * 16, 8); c.stroke(); c.beginPath(); c.arc(d * 16, 8, 3, 0, TAU); c.fillStyle = '#2a1a22'; c.fill(); }
      const g = c.createLinearGradient(-8, 0, 8, 0); g.addColorStop(0, '#2a1a22'); g.addColorStop(0.4, '#7a5b5e'); g.addColorStop(1, '#1d1118'); c.fillStyle = g;
      c.beginPath(); c.arc(0, 42, 7.5, 0, TAU); c.fill(); c.beginPath(); c.ellipse(0, 62, 7.5, 14, 0, 0, TAU); c.fill(); c.beginPath(); c.ellipse(0, 95, 5.5, 27, 0, 0, TAU); c.fill();
    });
    const flower = [['#ffffff', '#ffd5e6', '#e48bb3', '#ffc93c', 8], ['#ffd9ec', '#ff7fb5', '#b83277', '#ffe27a', 6], ['#e9ddff', '#a984f2', '#5f3bb0', '#ffd457', 7], ['#fff3c9', '#ffc84a', '#d17f12', '#a8541a', 9]].map(([a, b, d, core, n]) => ctx.canvas(128, 128, (c) => {
      c.translate(64, 66);
      c.fillStyle = radial(c, 2, 6, 60, [[0, 'rgba(20,30,20,0.4)'], [0.7, 'rgba(20,30,20,0.22)'], [1, 'rgba(20,30,20,0)']]); c.fillRect(-64, -66, 128, 128);
      for (let ring = 0; ring < 2; ring++) for (let i = 0; i < n; i++) {
        const len = ring ? 34 : 52;
        c.save(); c.rotate((i + ring * 0.5) / n * TAU); c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-len * 0.5, -len * 0.45, -len * 0.36, -len, 0, -len * 0.96); c.bezierCurveTo(len * 0.36, -len, len * 0.5, -len * 0.45, 0, 0);
        const g = c.createLinearGradient(0, 0, 0, -len); g.addColorStop(0, d); g.addColorStop(0.45, b); g.addColorStop(1, a);
        c.fillStyle = g; c.fill(); c.strokeStyle = d; c.globalAlpha = 0.35; c.lineWidth = 1.2; c.stroke(); c.restore();
      }
      c.fillStyle = radial(c, -4, -5, 17, [[0, '#fff6d0'], [0.4, core], [1, '#9a5a12']]); c.beginPath(); c.arc(0, 0, 13, 0, TAU); c.fill();
      c.fillStyle = 'rgba(120,60,10,0.45)'; for (let i = 0; i < 14; i++) { const q = i * 2.4, r = Math.sqrt(i) * 3; c.beginPath(); c.arc(Math.cos(q) * r, Math.sin(q) * r, 1.3, 0, TAU); c.fill(); }
    }));
    const leaf = ctx.canvas(96, 48, (c) => {
      const g = c.createLinearGradient(0, 8, 0, 44); g.addColorStop(0, '#9fd66b'); g.addColorStop(1, '#2f7a3a'); c.fillStyle = g;
      c.beginPath(); c.moveTo(2, 24); c.quadraticCurveTo(40, -8, 94, 24); c.quadraticCurveTo(40, 56, 2, 24); c.fill();
      c.strokeStyle = 'rgba(230,255,200,0.6)'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(6, 24); c.lineTo(88, 24); for (let i = 0; i < 5; i++) { c.moveTo(18 + i * 13, 24); c.lineTo(28 + i * 13, 14); c.moveTo(18 + i * 13, 24); c.lineTo(28 + i * 13, 34); } c.stroke();
    });
    const glint = glintSprite(ctx, '255,236,170', 64);
    const dust = ctx.particles({ max: 60, drag: 1.4 });
    // One swarm per person. `fly` 0 = sitting, 1 = in the air; the flight itself is a path around the head.
    const state = perFace((face) => ({ turn: 0, swarm: SEATS.map((seat, i) => ({ seat, kind: (i + face.slot * 2) % 4, away: 0, air: 0, phase: rand(TAU), dir: i % 2 ? 1 : -1, flap: rand(TAU), x: 0, y: 0, tilt: 0 })) }));

    const start = (b, face, seconds) => {
      if (b.away > 0) return;
      b.away = seconds; b.phase = Math.atan2(b.seat[1] + 0.2, b.seat[0]);
      const p = face.at(b.seat[0], b.seat[1], b.seat[2]);
      for (let k = 0; k < 6; k++) dust.emit({ x: p.x, y: p.y, vx: rand(-0.7, 0.7) * face.size, vy: rand(-0.7, 0.4) * face.size, size: face.size * rand(0.05, 0.11), life: rand(0.5, 1), spin: 2 });
    };
    return {
      draw(f) {
        const c = f.ctx;
        for (const face of f.faces) {
          const me = state(face), s = face.size, { blink } = face.trigger;
          if (blink.justOn) { start(me.swarm[me.turn % 5], face, rand(2.4, 3.4)); me.turn += 2; }
          if (blink.heldFor > 0.3) me.swarm.forEach((b, i) => start(b, face, 3.2 + i * 0.45));
          c.globalAlpha = face.presence;
          FLOWERS.forEach(([x, y, z, size, k], i) => { const a = Math.atan2(y + 0.1, x); sticker3(face, c, leaf, x * 1.09, y * 1.04, z, size * 0.85, a + (i % 2 ? 0.7 : -0.6)); });
          FLOWERS.forEach(([x, y, z, size, k], i) => sticker3(face, c, flower[k], x, y, z, size, i + 0.06 * Math.sin(f.t * 1.4 + i)));
          for (const b of me.swarm) {
            b.away = Math.max(0, b.away - f.dt);
            const flying = b.away > 0.55;
            b.air += ((flying ? 1 : 0) - b.air) * (1 - Math.exp(-(flying ? 3.5 : 5) * f.dt));
            if (b.air < 0.004) b.air = 0;
            b.phase += f.dt * b.dir * 1.9; b.flap += f.dt * (3 + 24 * Math.min(1, b.air * 2));
            const [sx, sy, sz, rot, size] = b.seat, seat = face.at(sx, sy, sz);
            const r = 0.86 + 0.16 * Math.sin(b.phase * 2.3 + b.seat[0] * 9);
            const o = face.anchor.center, fx = o.x + Math.cos(b.phase) * s * r * 1.12, fy = o.y - s * 0.12 + Math.sin(b.phase) * s * r * 0.85 + Math.sin(b.flap * 0.5) * s * 0.03;
            const margin = s * 0.12, k = b.air * b.air * (3 - 2 * b.air);
            const x = ctx.lerp(seat.x, ctx.clamp(fx, margin, f.w - margin), k), y = ctx.lerp(seat.y, ctx.clamp(fy, margin, f.h - margin), k);
            const heading = Math.atan2(Math.cos(b.phase) * b.dir, -Math.sin(b.phase) * b.dir) + Math.PI / 2;
            const turnBy = Math.atan2(Math.sin(heading - rot - face.roll), Math.cos(heading - rot - face.roll));
            const a = rot + face.roll + turnBy * k * 0.55;
            // Sitting: wings breathe slowly. Flying: full beats.
            const open = b.air > 0.05 ? 0.28 + 0.72 * Math.abs(Math.sin(b.flap)) : 0.72 + 0.26 * Math.sin(b.flap * 0.55) ** 3;
            const S = size * s * (1 + 0.25 * k);
            if (k > 0.3) for (let n = due(b, 'due', f.dt, 7); n > 0; n--) dust.emit({ x, y, vx: rand(-0.1, 0.1) * s, vy: s * 0.12, size: s * rand(0.04, 0.09), life: rand(0.5, 0.9) });
            c.save(); c.translate(x, y); c.rotate(a);
            c.globalAlpha = face.presence * 0.22; c.fillStyle = '#1a1420'; c.beginPath(); c.ellipse(S * 0.05, S * (0.08 + k * 0.1), S * 0.42 * open + S * 0.05, S * 0.36, 0, 0, TAU); if (k < 0.5) c.fill();
            c.globalAlpha = face.presence;
            const ww = S * 0.56, wh = ww * 176 / 128;
            for (const d of [-1, 1]) { c.save(); c.transform(d * open, (1 - open) * -0.22, 0, 1, 0, 0); c.drawImage(wings[b.kind], 0, -wh * 0.5, ww, wh); c.restore(); }
            c.drawImage(body, -S * 0.1, -S * 0.32, S * 0.2, S * 0.53);
            c.restore();
          }
          c.globalAlpha = 1;
        }
        dust.step(f.dt, f.detail);
        c.globalCompositeOperation = 'lighter'; dust.draw(c, glint); c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};

// Flowers stay round: they are little balls, not stickers, so only their place follows the head.
function sticker3(face, c, sprite, x, y, z, size, rot) {
  const p = face.at(x, y, z), near = p.z - face.at(0, -0.4, 0).z;
  if (near < -face.size * 0.12) return; // behind the head
  stamp(c, sprite, p.x, p.y, size * face.size, Math.min(1, (near + face.size * 0.12) / (face.size * 0.08)), rot + face.roll);
}
