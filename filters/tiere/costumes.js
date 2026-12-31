// Crowns, hats, hair and small creatures: princess, ice princess, snowman, braid, ladybug, sparkle.
import { band, blade, cap, ellipsoid, facets, plait, surface } from './shapes.js';
import { blob, coat, css, flake, flare, mixRgb } from './paint.js';
import { character, skinOf } from './rig.js';

const { max, min, sin, cos, PI, abs, hypot } = Math;
const TAU = PI * 2;

const star = (n, inner) => Array.from({ length: n * 2 }, (_, i) => { const a = i / (n * 2) * TAU - PI / 2, r = i % 2 ? inner : 1; return [cos(a) * r, sin(a) * r]; });
const gem = (geo, [rx, ry, rz], seg = 8) => geo.transform(facets(geo.lathe([[0.001, -1], [0.62, -0.72], [1, -0.1], [1, 0.1], [0.62, 0.72], [0.001, 1]], seg)), { scale: [rx, ry, rz] });

// Glints that sit on points of the head and flash one after the other.
function glints(ctx, sprite, points, size = 0.2) {
  return (f, rigs) => {
    if (!f.faces.length) return;
    const c = f.ctx;
    c.globalCompositeOperation = 'lighter';
    for (const face of f.faces) {
      const k = rigs[face.slot].size;
      points.forEach(([x, y, z], i) => {
        if (f.detail === 0 && i % 2) return;
        // Also depends on the head's direction, like a real reflection.
        const w = sin(f.t * 1.9 + i * 2.4 + face.yaw * 9 + face.pitch * 7), a = max(0, w) ** 8, p = face.at(x, y, z), o = face.at(0, y, 0);
        if (a < 0.03 || p.z < o.z) return;
        const s = face.size * size * (0.5 + 0.5 * a) * k;
        c.globalAlpha = a * face.presence;
        c.drawImage(sprite, p.x - s / 2, p.y - s / 2, s, s);
      });
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  };
}

// Texture for band(): draw(c, length, height) paints it upright, outside and inside get the same picture.
function bandTexture(ctx, length, height, draw) {
  const upright = ctx.canvas(length, height, draw);
  return ctx.gfx.texture(ctx.canvas(height * 2, length, (c) => {
    c.setTransform(0, 1, -1, 0, height, 0); c.drawImage(upright, 0, 0);
    c.setTransform(0, 1, 1, 0, height, 0); c.drawImage(upright, 0, 0);
  }), { mipmap: true });
}

const goldSheen = (c, w, h) => { // bright and dark bands: what makes polished metal look like metal
  const g = c.createLinearGradient(0, 0, w, 0);
  const stops = [[0, 0.62, 0.36, 0.1], [0.12, 0.98, 0.8, 0.36], [0.2, 0.75, 0.47, 0.14], [0.33, 1, 0.86, 0.45], [0.42, 1, 0.97, 0.78], [0.5, 0.9, 0.62, 0.2], [0.6, 1, 0.9, 0.55], [0.74, 0.72, 0.44, 0.12], [0.86, 1, 0.84, 0.42], [1, 0.6, 0.35, 0.1]];
  for (const [t, ...q] of stops) g.addColorStop(t, css(q));
  c.fillStyle = g; c.fillRect(0, 0, w, h);
};

// ---- princess ------------------------------------------------------------------------------------------------------

const princess = character({
  id: 'princess', icon: '👸', category: 'mimik', name: { de: 'Prinzessin', en: 'Princess' },
  build(ctx) {
    const { geo } = ctx, ARC = 2.5, PEAKS = 7, rx = 0.55, rz = 0.55, at = [0, -0.53, -0.09];
    const point = (t) => abs(cos((t - 0.5) * PEAKS * PI)) ** 1.6, crest = (t) => cos((t - 0.5) * PI * 0.92);
    const height = (t) => 0.07 + crest(t) ** 1.5 * (0.09 + 0.25 * point(t));
    const crown = ctx.gfx.geometry(band({ rx, rz, arc: ARC, height, thick: 0.014, flare: 0.16, nv: 190 }));
    const gold = bandTexture(ctx, 1024, 128, (c, w, h) => {
      goldSheen(c, w, h);
      const line = (y, a) => { c.fillStyle = `rgba(110,55,10,${a})`; c.fillRect(0, y, w, 3); c.fillStyle = `rgba(255,250,215,${a})`; c.fillRect(0, y + 3, w, 3); };
      line(h * 0.76, 0.6); line(h * 0.95, 0.5);
      for (let i = 0; i < PEAKS; i++) { // openwork
        const x = w * (0.5 + (i - (PEAKS - 1) / 2) / PEAKS);
        c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000';
        for (const m of [-1, 1]) { c.beginPath(); c.moveTo(x + m * 9, h * 0.7); c.quadraticCurveTo(x + m * 11, h * 0.42, x + m * 5, h * 0.24); c.quadraticCurveTo(x + m * 44, h * 0.42, x + m * 47, h * 0.7); c.fill(); }
        c.globalCompositeOperation = 'source-over';
      }
    });
    const ring = (t, up, out = 0.02) => { const a = (t - 0.5) * ARC, k = 1 + 0.16 * up; return [sin(a) * (rx * k + out), -up, cos(a) * (rz * k + out)]; };
    const peaks = Array.from({ length: PEAKS }, (_, i) => 0.5 + (i - 3) / PEAKS), balls = [], stones = [], small = [];
    for (const t of peaks) {
      balls.push(geo.transform(geo.sphere(0.021, 12), { at: ring(t, height(t) + 0.012, 0) }));
      const s = 0.55 + 0.45 * crest(t), a = (t - 0.5) * ARC;
      stones.push(geo.transform(gem(geo, [0.03 * s, 0.045 * s, 0.022]), { at: ring(t, 0.075 + 0.02 * s, 0.018), rot: [0, a, 0] }));
    }
    for (let i = 0; i < 25; i++) { const t = (i + 0.5) / 25; small.push(geo.transform(geo.sphere(0.0125, 10), { at: ring(t, 0.017, 0.014) })); }
    const [beads, gems, pearls] = [balls, stones, small].map((l) => ctx.gfx.geometry(geo.merge(...l)));
    const heart = ctx.gfx.geometry(gem(geo, [0.05, 0.068, 0.035], 10));
    const skin = skinOf(ctx, ctx.faceCanvas(512, (c, uv, S) => {
      for (const m of [-1, 1]) {
        blob(c, S * (0.5 + m * 0.27), S * 0.55, S * 0.1, S * 0.06, [1, 0.45, 0.55], 0.3);
        for (let i = 0; i < 46; i++) { const a = ctx.rand(TAU), r = ctx.rand() ** 0.7; blob(c, S * (0.5 + m * (0.31 + 0.075 * r * cos(a))), S * (0.44 + 0.045 * r * sin(a)), S * 0.006, S * 0.006, ctx.rand.pick([[1, 0.93, 0.7], [1, 0.75, 0.85], [1, 1, 1]]), ctx.rand(0.4, 1), 0.3); }
      }
    }));
    const over = glints(ctx, flare(ctx, [1, 0.9, 0.6]), [...peaks.map((t) => ring(t, 0.1, 0.05)), ...peaks.map((t) => ring(t, height(t), 0.03))].map((p) => p.map((v, i) => v + at[i])), 0.26);
    return {
      skin, skinOptions: { shade: 0.35 }, over,
      pose(put, face, s) {
        const o = { at: [0, at[1] - 0.25 * (1 - s.size), at[2]], scale: [1, s.size, 1], rot: [-0.13 + s.nod * 0.25, 0, s.sway * 0.18] };
        put(crown, { ...o, texture: gold, gloss: 0.7, rim: 0.25, glow: 0.18 });
        put(beads, { ...o, color: [1, 0.83, 0.42], gloss: 0.95, rim: 0.3 });
        put(pearls, { ...o, color: [1, 0.96, 0.92], gloss: 0.8, rim: 0.2 });
        put(gems, { ...o, color: [0.93, 0.2, 0.46], gloss: 0.95, rim: 0.5, glow: 0.2 });
        const c = cos(o.rot[0]), n = sin(o.rot[0]), y = -0.2 * s.size, z = 0.6;
        put(heart, { at: [0, o.at[1] + y * c - z * n, o.at[2] + y * n + z * c], rot: o.rot, scale: s.size, color: [0.42, 0.55, 1], gloss: 0.95, rim: 0.5, glow: 0.25 });
      },
    };
  },
});

// ---- ice princess --------------------------------------------------------------------------------------------------

const ice = character({
  id: 'ice-princess', icon: '❄️', category: 'mimik', name: { de: 'Eisprinzessin', en: 'Ice princess' },
  build(ctx) {
    const { geo, rand } = ctx, at = [0, -0.52, -0.09], ARC = 2.5;
    const crystal = (r, h) => geo.lathe([[0.001, -h], [r * 0.72, -h * 0.72], [r, -h * 0.2], [r * 0.7, 0.02]], 6);
    const front = [], back = [], tips = [];
    const N = 15;
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1) - 0.5, a = t * ARC, big = i % 2 === 1, h = (0.1 + 0.4 * cos(t * PI * 0.9) ** 2) * (i === 7 ? 1.12 : big ? 0.95 : 0.6) * rand(0.92, 1.05);
      const lean = [-0.14, a, 0], fan = t * 0.75, p = [sin(a) * 0.55, 0, cos(a) * 0.55];
      (big ? front : back).push(facets(geo.transform(geo.transform(crystal(big ? 0.052 : 0.038, h), { rot: [-0.1, rand(1), -fan] }), { rot: lean, at: p })));
      if (big) tips.push([p[0] * 1.06 + sin(fan) * -h * -0.9 * cos(a), -h * 0.85, p[2] * 1.06]);
    }
    const [tall, low] = [front, back].map((l) => ctx.gfx.geometry(geo.merge(...l)));
    const ringG = ctx.gfx.geometry(band({ rx: 0.555, rz: 0.555, arc: ARC, height: () => 0.05, thick: 0.02, nv: 60 }));
    const pearl = ctx.gfx.geometry(geo.merge(...Array.from({ length: 21 }, (_, i) => { const a = (i / 20 - 0.5) * ARC; return geo.transform(geo.sphere(0.014, 8), { at: [sin(a) * 0.58, -0.025, cos(a) * 0.58] }); })));
    const painted = flake(ctx, 128);
    const skin = skinOf(ctx, ctx.faceCanvas(512, (c, uv, S) => {
      for (const m of [-1, 1]) {
        blob(c, S * (0.5 + m * 0.37), S * 0.43, S * 0.11, S * 0.17, [0.75, 0.92, 1], 0.5);
        blob(c, S * (0.5 + m * 0.28), S * 0.56, S * 0.09, S * 0.05, [0.95, 0.6, 0.78], 0.22);
        for (const [x, y, d, q] of [[0.335, 0.47, 0.105, 0.2], [0.4, 0.375, 0.08, 0.5], [0.265, 0.535, 0.05, 0.1], [0.385, 0.565, 0.055, 0.4], [0.43, 0.49, 0.045, 0]]) {
          c.save(); c.translate(S * (0.5 + m * x), S * y); c.rotate(q); c.drawImage(painted, -S * d / 2, -S * d / 2, S * d, S * d); c.restore();
        }
        for (let i = 0; i < 70; i++) blob(c, S * (0.5 + m * rand(0.24, 0.44)), S * rand(0.3, 0.6), S * 0.005, S * 0.005, [1, 1, 1], rand(0.4, 1), 0.3);
      }
    }));
    const flakes = ctx.particles({ max: 46, gravity: 0, wind: 0 }), sprite = flake(ctx);
    const shine = glints(ctx, flare(ctx, [0.7, 0.9, 1]), tips.map((p) => p.map((v, i) => v + at[i])), 0.28);
    let next = 0;
    return {
      skin, skinOptions: { shade: 0.3 },
      pose(put, face, s, f) {
        const o = { at: [0, at[1], at[2]], scale: [1, max(0.02, s.size), 1], rot: [-0.13 + s.nod * 0.25, 0, s.sway * 0.18] };
        put(ringG, { ...o, color: [0.8, 0.92, 1], gloss: 0.9, rim: 0.5, glow: 0.15 });
        put(low, { ...o, color: [0.5, 0.76, 0.97], gloss: 0.9, rim: 0.7, glow: 0.3, alpha: 0.985 });
        put(tall, { ...o, color: [0.72, 0.9, 1], gloss: 0.95, rim: 0.8, glow: 0.35, alpha: 0.985 });
        put(pearl, { ...o, color: [1, 1, 1], gloss: 0.9 });
        if (f.t >= next) {
          next = f.t + (f.detail ? 0.11 : 0.25) / f.faces.length;
          const S = face.size, c = face.anchor.crown;
          flakes.emit({ x: c.x + rand(-1.1, 1.1) * S, y: c.y - rand(0.1, 0.5) * S, vx: rand(-0.12, 0.12) * S, vy: rand(0.22, 0.42) * S, size: S * rand(0.045, 0.13), rot: rand(6), spin: rand(-1.2, 1.2), life: rand(2.6, 4), alpha: 0.9 });
        }
      },
      over(f, rigs) { flakes.step(f.dt, f.detail); if (f.faces.length || flakes.count) flakes.draw(f.ctx, sprite); shine(f, rigs); },
    };
  },
});

// ---- snowman -------------------------------------------------------------------------------------------------------

const snowman = character({
  id: 'snowman', icon: '⛄', category: 'mimik', name: { de: 'Schneemann', en: 'Snowman' },
  build(ctx) {
    const { geo, rand } = ctx;
    const felt = (rgb) => ctx.gfx.texture(ctx.canvas(256, 256, (c, w, h) => { c.fillStyle = css(rgb); c.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { c.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.14)'; c.fillRect(rand(w), rand(h), rand(1, 4), 1.3); } }), { mipmap: true });
    // Lathe profiles run from the top to the bottom, with doubled points where an edge stays crisp.
    const hat = ctx.gfx.geometry(geo.merge(
      geo.lathe([[0.001, -0.5], [0.25, -0.5], [0.385, -0.495], [0.405, -0.475], [0.4, -0.44], [0.365, -0.25], [0.355, -0.1], [0.36, 0]], 40),
      geo.lathe([[0.3, -0.02], [0.5, -0.016], [0.6, -0.035], [0.635, -0.045], [0.645, -0.03], [0.625, -0.012], [0.5, 0.016], [0.3, 0.02]], 44)));
    const ribbon = ctx.gfx.geometry(geo.lathe([[0.362, -0.155], [0.373, -0.145], [0.373, -0.03], [0.365, -0.02]], 40));
    const snow = ctx.gfx.geometry(surface((u, v) => { // a lump of snow on the hat
      const a = u * TAU, r = v * 0.37 * (1 + 0.06 * sin(a * 3 + 1) + 0.04 * sin(a * 5));
      return [cos(a) * r, -0.5 - 0.075 * (1 - v ** 3) + 0.05 * max(0, sin(a * 4 + 2)) * v ** 6, sin(a) * r];
    }, 48, 10));
    const drift = ctx.gfx.geometry(geo.merge(...[[1.1, 0.2], [1.55, 0.15], [2.2, 0.12], [0.4, 0.14], [3.0, 0.16]].map(([a, l]) => geo.transform(geo.sphere(1, 16), { scale: [l * 0.75, 0.035, 0.075], rot: [0, PI / 2 - a, 0], at: [cos(a) * 0.53, -0.045, sin(a) * 0.53] }))));
    const leaf = (rot) => geo.transform(blade({ length: 0.17, width: (t) => 0.045 * sin(PI * min(1, 0.05 + 0.95 * t)) * (0.72 + 0.4 * abs(sin(t * PI * 3.5))) + 0.001, thick: () => 0.004, cup: 0.5, nu: 10, nv: 24, bend: () => [0, 0.2] }), { rot });
    const holly = ctx.gfx.geometry(geo.merge(leaf([0, 0, 1.15]), leaf([0, 0, -0.9]), leaf([0, 0, 0.1])));
    const berries = ctx.gfx.geometry(geo.merge(...[[-0.028, 0.012], [0.03, 0.008], [0.002, -0.032]].map(([x, y]) => geo.transform(geo.sphere(0.031, 14), { at: [x, y, 0.04] }))));
    const carrot = ctx.gfx.geometry(surface((u, v) => {
      const a = u * TAU, t = 1 - (1 - v) ** 1.4, r = (0.088 * (1 - t) ** 0.72 + 0.004) * min(1, 0.55 + v * 9) * (1 + 0.035 * sin(v * 46 + 1.6 * sin(a)));
      return [cos(a) * r + 0.16 * t * t, sin(a) * r * 0.95 + 0.1 * t - 0.04 * t * t, 0.5 * t];
    }, 22, 60));
    const carrotSkin = ctx.gfx.texture(ctx.canvas(128, 256, (c, w, h) => {
      const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, css([0.93, 0.42, 0.1])); g.addColorStop(1, css([1, 0.6, 0.2])); c.fillStyle = g; c.fillRect(0, 0, w, h);
      for (let i = 0; i < 46; i++) { c.fillStyle = `rgba(150,50,5,${rand(0.15, 0.4)})`; c.fillRect(rand(w), rand(h * 0.9), rand(12, 44), rand(1, 3)); }
    }), { mipmap: true });
    // Scarf: hangs at the neck, below the chin.
    const wool = ctx.gfx.texture(ctx.canvas(256, 512, (c, w, h) => {
      for (let y = 0; y < h; y += 64) { c.fillStyle = css(y % 128 ? [0.95, 0.93, 0.88] : [0.8, 0.16, 0.2]); c.fillRect(0, y, w, 64); }
      for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 16) { c.strokeStyle = 'rgba(40,0,10,0.3)'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 8, y + 7); c.lineTo(x + 16, y); c.stroke(); }
    }), { mipmap: true });
    const wrapS = ctx.gfx.geometry(surface((u, v) => {
      const a = (v - 0.5) * PI * 1.0, q = u * TAU, r = 0.295 + 0.055 * cos(q), k = (0.1 + 0.01 * sin(v * 17)) * (0.35 + 0.65 * Math.sqrt(max(0, cos((v - 0.5) * PI))));
      return [sin(a) * r * 1.06, 0.12 * cos(a) + 0.04 + k * sin(q), cos(a) * r];
    }, 16, 48));
    const tail = ctx.gfx.geometry(blade({ length: 0.5, width: (t) => 0.105 + 0.02 * t, thick: () => 0.03, cup: -0.1, bend: (t) => [PI - 0.12 + 0.12 * sin(t * 5), 0.12 * sin(t * 4)] }));
    const fringe = ctx.gfx.geometry(geo.merge(...Array.from({ length: 7 }, (_, i) => geo.tube([[-0.1 + i * 0.034, 0, 0], [-0.102 + i * 0.035, 0.04, 0.006], [-0.105 + i * 0.036, 0.085, 0]], 0.013, 6))));
    const dark = felt([0.2, 0.2, 0.25]), red = felt([0.8, 0.16, 0.2]);
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const cheek = ctx.smoothstep(0.1, 0.03, hypot(x - 0.26, (y - 0.56) * 1.2)), rim = ctx.smoothstep(0.2, 0.4, x) * ctx.smoothstep(0.2, 0.4, y), chin = ctx.smoothstep(0.76, 0.86, y), brow = ctx.smoothstep(0.25, 0.17, y);
      return [...mixRgb([0.95, 0.98, 1], [1, 0.5, 0.5], cheek * 0.8), max(cheek * 0.7, rim * 0.8, chin * 0.85, brow * 0.7)];
    }, { hairs: 0, extra: (c, uv, S) => {
      for (let i = 0; i < 900; i++) { const a = rand(TAU), r = rand(0.6, 1); blob(c, S * (0.5 + 0.44 * r * cos(a)), S * (0.53 + 0.38 * r * sin(a)), S * rand(0.003, 0.009), S * rand(0.003, 0.009), [1, 1, 1], rand(0.3, 0.9), 0.3); }
    } }));
    const flakes = ctx.particles({ max: 50 }), soft = ctx.canvas(32, 32, (c) => blob(c, 16, 16, 15, 15, [1, 1, 1], 1, 0.35));
    const swing = [0, 1].map(() => ctx.spring(0, { stiffness: 45, damping: 5 }));
    let next = 0;
    return {
      skin, skinOptions: { shade: 0.6 },
      pose(put, face, s, f) {
        const k = s.size, S = face.size, drop = 0.5 * (1 - k);
        // The scarf follows the neck: it turns only half as much as the head.
        const n = face.at(0, 0.5, -0.1), body = f.worldSpace(n.x, n.y + S * 0.31, S, { rot: [face.pitch * 0.3, face.yaw * 0.4, face.roll * 0.12], z: n.z, alpha: face.presence, push: face.push });
        put(wrapS, { texture: wool, scale: k, at: [0, 0, 0], gloss: 0 }, body);
        const w = swing[face.slot].step(s.sway * 1.4, f.dt), a = [0.12, 0.13, 0.325];
        put(tail, { texture: wool, at: a, scale: k, rot: [0, 0, w], gloss: 0 }, body);
        put(fringe, { at: [a[0] - sin(w) * 0.49 * k + 0.02, a[1] + cos(w) * 0.49 * k, a[2]], rot: [0, 0, w], scale: k, color: [0.95, 0.93, 0.88], gloss: 0 }, body);
        const o = { at: [0.03, -0.63 - drop, -0.07], rot: [-0.16 + s.nod * 0.4, 0, 0.11 + s.sway * 0.35], scale: [k * 1.08, k * s.stretch * 0.96, k * 1.08] };
        put(hat, { ...o, texture: dark, gloss: 0.08, rim: 0.2 });
        put(ribbon, { ...o, texture: red, gloss: 0.15 });
        put(snow, { ...o, color: [0.97, 0.99, 1], gloss: 0.1, glow: 0.3 });
        put(drift, { ...o, color: [0.97, 0.99, 1], gloss: 0.1, glow: 0.3 });
        const c = cos(o.rot[2]), q = sin(o.rot[2]), h = [-0.18, -0.09, 0.39], hp = { at: [o.at[0] + h[0] * c - h[1] * q, o.at[1] + h[0] * q + h[1] * c, o.at[2] + h[2] - h[1] * 0.16], rot: [0, -0.35, o.rot[2]], scale: k };
        put(holly, { ...hp, color: [0.13, 0.5, 0.24], gloss: 0.6 });
        put(berries, { ...hp, color: [0.9, 0.1, 0.15], gloss: 0.9 });
        put(carrot, { texture: carrotSkin, at: [0, 0.085, 0.57], scale: [k, k, k], rot: [s.nod * 0.3, s.turn * 0.5, s.sway * 0.4], gloss: 0.25 });
        if (f.t >= next) {
          next = f.t + (f.detail ? 0.09 : 0.2) / f.faces.length;
          const p = face.anchor.crown;
          flakes.emit({ x: p.x + rand(-1.3, 1.3) * S, y: p.y - rand(0.2, 0.7) * S, vx: rand(-0.1, 0.1) * S, vy: rand(0.3, 0.55) * S, size: S * rand(0.03, 0.075), life: rand(2.5, 4), alpha: 0.9 });
        }
      },
      over(f) { flakes.step(f.dt, f.detail); if (f.faces.length || flakes.count) flakes.draw(f.ctx, soft); },
    };
  },
});

// ---- braid ---------------------------------------------------------------------------------------------------------

const braid = character({
  id: 'braid', icon: '🎀', category: 'mimik', name: { de: 'Zöpfe', en: 'Braids' },
  build(ctx) {
    const { geo, rand } = ctx;
    const hair = ctx.gfx.texture(ctx.canvas(128, 256, (c, w, h) => {
      c.fillStyle = css([0.88, 0.66, 0.33]); c.fillRect(0, 0, w, h);
      for (let i = 0; i < 260; i++) {
        c.strokeStyle = css(rand.pick([[1, 0.87, 0.55], [0.6, 0.38, 0.15], [0.95, 0.76, 0.42], [0.74, 0.5, 0.22]]), rand(0.2, 0.55)); c.lineWidth = rand(0.8, 2.4);
        const x = rand(w); c.beginPath(); c.moveTo(x, 0); c.bezierCurveTo(x + rand(-14, 14), h * 0.3, x + rand(-14, 14), h * 0.7, x, h); c.stroke();
      }
    }), { mipmap: true });
    // Plaited band over the hair, from ear to ear.
    const over = ctx.gfx.geometry(plait(geo, (t) => {
      const a = (t - 0.5) * PI * 1.06, x = sin(a), y = cos(a), out = [x * 0.6, -y * 0.55, 0.58];
      return { p: [x * 0.6, -0.14 - y * 0.75, 0.02 + 0.13 * y], side: [0, -0.3, 0.95], out };
    }, { turns: 5.5, width: 0.055, depth: 0.03, strand: 0.052, taper: (t) => min(1, 0.1 + 16 * min(t, 1 - t)) ** 0.6, points: 130, sides: 7 }));
    const hang = ctx.gfx.geometry(plait(geo, (t) => ({ p: [0.05 * sin(t * 2.4), t * 1.02, 0.03 * sin(t * 3)], side: [1, 0, 0], out: [0, 0, 1] }),
      { turns: 3.6, width: 0.07, depth: 0.042, strand: 0.066, taper: (t) => (1 - 0.42 * t) * min(1, 0.12 + t * 14) ** 0.6, points: 84 }));
    const brush = ctx.gfx.geometry(geo.merge(...Array.from({ length: 16 }, (_, i) => { const a = i * 2.4, r = 0.011 * (i % 4), x = cos(a) * r, z = sin(a) * r; return geo.tube([[x, 0, z], [x * 2.6, 0.07, z * 2.4], [x * 1.6, 0.17 + 0.03 * sin(i * 5), z]], (t) => 0.021 * (1 - t) ** 0.6 + 0.001, 5); })));
    const loop = (m) => geo.transform(surface((u, v) => { // half a bow
      const t = 0.03 + v * 0.97, q = u * TAU, w = 0.075 * sin(t * PI * 0.62) ** 0.8, end = t > 0.8 ? Math.sqrt(max(0.0004, 1 - ((t - 0.8) / 0.2) ** 2)) : 1;
      return [t * 0.17, w * cos(q) * (0.6 + 0.4 * end), 0.052 * sin(q) * sin(t * PI) ** 0.7 * end + 0.03 * sin(t * PI)];
    }, 20, 16), { rot: [0, 0, m > 0 ? -0.18 : PI + 0.18] });
    const tie = (m) => geo.transform(blade({ length: 0.2, width: (t) => 0.022 + 0.03 * t, thick: () => 0.006, cup: 0.3, nu: 10, bend: (t) => [PI, 0.3 * sin(t * 4)] }), { rot: [0, 0, -m * 0.4] });
    const bow = ctx.gfx.geometry(geo.merge(loop(1), loop(-1), tie(1), tie(-1), geo.transform(geo.sphere(1, 14), { scale: [0.032, 0.036, 0.034], at: [0, 0, 0.03] })));
    const petals = (n, r, w) => geo.merge(...Array.from({ length: n }, (_, i) => geo.transform(geo.sphere(1, 12), { scale: [w, r / 2, 0.012], at: [sin(i / n * TAU) * r * 0.55, -cos(i / n * TAU) * r * 0.55, 0], rot: [0, 0, i / n * TAU] })));
    const flower = ctx.gfx.geometry(petals(6, 0.085, 0.03)), middle = ctx.gfx.geometry(geo.transform(geo.sphere(1, 12), { scale: [0.026, 0.026, 0.02], at: [0, 0, 0.012] }));
    const spots = [[-0.75, [1, 0.72, 0.8], 0.85], [-0.42, [0.99, 0.97, 0.95], 1.1], [-0.08, [1, 0.62, 0.74], 0.9], [0.28, [0.99, 0.97, 0.95], 0.85], [0.6, [0.86, 0.75, 1], 1.1]];
    const swing = [0, 1, 2, 3].map(() => ctx.spring(0, { stiffness: 38, damping: 3.6 })), out = [0, 1, 2, 3].map(() => ctx.spring(0, { stiffness: 38, damping: 4 }));
    const last = [{}, {}];
    return {
      pose(put, face, s, f) {
        const k = s.size, S = face.size, L = last[face.slot];
        put(over, { texture: hair, scale: k, gloss: 0.35, rim: 0.12, glow: 0.2 });
        spots.forEach(([a, color, size], i) => {
          if (f.detail === 0 && i % 2) return;
          const o = { at: [sin(a) * 0.63, -0.14 - cos(a) * 0.8, 0.12 + 0.15 * cos(a)], rot: [-0.45, a * 0.5, a + 0.3 * i], scale: size * k };
          put(flower, { ...o, color, gloss: 0.1, glow: 0.12 }); put(middle, { ...o, color: [1, 0.78, 0.25], gloss: 0.2 });
        });
        // The braids hang down whatever the head does, and swing when it moves.
        if (L.id !== face.id) { L.id = face.id; L.x = face.anchor.center.x; L.v = 0; for (const m of [0, 1]) { swing[face.slot * 2 + m].value = swing[face.slot * 2 + m].velocity = 0; } }
        const v = f.dt > 0 ? (face.anchor.center.x - L.x) / S / f.dt : L.v; L.x = face.anchor.center.x;
        const push = ctx.clamp((v - L.v) * 0.35, -0.6, 0.6); L.v += (v - L.v) * min(1, f.dt * 14);
        for (const m of [-1, 1]) {
          const i = face.slot * 2 + (m > 0 ? 1 : 0), w = swing[i].step(push, f.dt) + 0.02 * sin(f.t * 1.3 + m), q = out[i].step(s.nod, f.dt), p = face.at(m * 0.56, -0.02, 0.05);
          const space = f.worldSpace(p.x, p.y, S, { rot: [q * 0.5, 0, w - m * 0.06], z: max(p.z, face.head[14] - 0.25 * S) + 0.16 * S, alpha: face.presence, push: face.push });
          put(hang, { texture: hair, scale: [m * k, k, k], gloss: 0.35, rim: 0.12, glow: 0.2 }, space);
          const x = m * 0.05 * sin(2.4) * k;
          put(brush, { texture: hair, at: [x, 1.0 * k, 0], scale: k, gloss: 0.3 }, space);
          const o = { at: [m * 0.01, 0.0, 0.1], rot: [0.1, m * 0.3, m * 0.3], scale: 1.35 * k };
          put(flower, { ...o, color: [1, 0.72, 0.8], gloss: 0.1, glow: 0.12 }, space); put(middle, { ...o, color: [1, 0.78, 0.25], gloss: 0.2 }, space);
          put(bow, { at: [x, 0.97 * k, 0.055], scale: k, color: [0.93, 0.42, 0.6], gloss: 0.3, rim: 0.2 }, space);
        }
      },
    };
  },
});

// ---- ladybug -------------------------------------------------------------------------------------------------------

const ladybug = character({
  id: 'ladybug', icon: '🐞', category: 'tiere', name: { de: 'Marienkäfer', en: 'Ladybug' },
  build(ctx) {
    const { geo } = ctx, centre = [0, -0.2, -0.12], radius = [0.655, 0.83, 0.69];
    const shell = ctx.gfx.geometry(cap({ centre, radius, brim: (a) => -0.36 - 0.13 * max(0, sin(a)) ** 2 + 0.26 * max(0, -sin(a)), nu: 56, nv: 26 }));
    const coatT = ctx.gfx.texture(ctx.canvas(1024, 512, (c, w, h) => { // u around the head (0.25 front, 0.75 back), v from the top to the brim
      const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, css([0.95, 0.16, 0.13])); g.addColorStop(0.8, css([0.82, 0.07, 0.09])); g.addColorStop(1, css([0.5, 0.02, 0.05])); c.fillStyle = g; c.fillRect(0, 0, w, h);
      const dot = (u, v, r) => { for (const d of [-1, 0, 1]) blob(c, w * (u + d), h * v, w * r / (TAU * max(0.18, sin(v * 1.75))), h * r / 1.7, [0.09, 0.07, 0.09], 1, 0.94); };
      for (const m of [-1, 1]) { dot(0.25 + m * 0.085, 0.63, 0.13); dot(0.25 + m * 0.2, 0.36, 0.12); dot(0.25 + m * 0.215, 0.76, 0.12); dot(0.25 + m * 0.33, 0.58, 0.13); dot(0.25 + m * 0.42, 0.85, 0.12); dot(0.25 + m * 0.43, 0.4, 0.1); }
      for (const u of [0.25, 0.75]) { c.fillStyle = css([0.12, 0.04, 0.06]); c.fillRect(w * u - 3, 0, 6, h); c.fillStyle = 'rgba(255,190,180,0.5)'; c.fillRect(w * u + 3, 0, 2, h * 0.9); }
      c.fillStyle = css([0.1, 0.08, 0.1]); c.fillRect(0, h * 0.89, w, h * 0.11);
      c.fillStyle = 'rgba(255,255,255,0.25)'; c.fillRect(0, h * 0.885, w, 3);
    }), { mipmap: true });
    const line = Array.from({ length: 15 }, (_, i) => { const t = i / 14; return [0.2 * t * t + 0.03 * sin(t * PI), -0.3 * t, 0.12 * t * t]; });
    const feeler = ctx.gfx.geometry(geo.tube(line, (t) => 0.02 - 0.007 * t, 8)), knob = ctx.gfx.geometry(geo.transform(geo.sphere(0.062, 20), { at: line[14] }));
    const skin = skinOf(ctx, coat(ctx, (x, y) => {
      const b = ctx.smoothstep(0.12, 0.03, hypot(x - 0.28, (y - 0.55) * 1.1));
      return [0.96, 0.32, 0.3, b * 0.62];
    }, { hairs: 0, extra: (c, uv, S) => { for (const m of [-1, 1]) for (const [x, y, r] of [[0.23, 0.565, 0.017], [0.295, 0.525, 0.021], [0.315, 0.6, 0.015]]) blob(c, S * (0.5 + m * x), S * y, S * r, S * r, [0.1, 0.06, 0.07], 0.92, 0.85); } }));
    const tip = [0, 1, 2, 3].map(() => ctx.spring(0, { stiffness: 210, damping: 6 }));
    const nose = ctx.gfx.geometry(ellipsoid([0.07, 0.055, 0.05]));
    return {
      skin, skinOptions: { shade: 0.5 },
      pose(put, face, s, f) {
        const k = s.size;
        put(shell, { texture: coatT, scale: 0.7 + 0.3 * k, rot: [s.nod * 0.12, 0, s.sway * 0.12], gloss: 0.88, rim: 0.2 });
        put(shell, { scale: (0.7 + 0.3 * k) * 0.975, rot: [s.nod * 0.12, 0, s.sway * 0.12], color: [0.16, 0.07, 0.09], gloss: 0, rim: 0 }); // dark lining
        for (const m of [-1, 1]) {
          const w = tip[face.slot * 2 + (m > 0 ? 1 : 0)].step(s.sway * 1.7 + m * (0.25 * face.expr.browUp + 0.16 * sin(f.t * 2.1 + m)), f.dt), bend = ctx.clamp(w, -0.6, 0.6);
          const o = { at: [m * 0.2, -0.93, 0.13], scale: [m * k, k * s.stretch, k], rot: [s.nod * 1.5, 0, bend] };
          put(feeler, { ...o, color: [0.13, 0.1, 0.12], gloss: 0.6 });
          put(knob, { ...o, color: [0.92, 0.13, 0.12], gloss: 0.9 });
        }
        put(nose, { at: [0, 0.08, 0.645], scale: k, color: [0.14, 0.1, 0.12], gloss: 0.9 });
      },
    };
  },
});

// ---- sparkle -------------------------------------------------------------------------------------------------------

const sparkle = character({
  id: 'sparkle', icon: '✨', category: 'kunst', name: { de: 'Sternenglitzer', en: 'Sparkle' },
  build(ctx) {
    const { geo, rand } = ctx;
    const big = ctx.gfx.geometry(geo.transform(geo.extrude(star(5, 0.5), 0.5, 0.3), { scale: 0.12 })), ball = ctx.gfx.geometry(geo.sphere(0.022, 12));
    const colours = [[1, 0.8, 0.28], [1, 0.62, 0.75], [1, 0.9, 0.5], [0.62, 0.8, 1], [1, 0.8, 0.28], [0.8, 0.68, 1]];
    const skin = skinOf(ctx, ctx.faceCanvas(512, (c, uv, S) => {
      for (const m of [-1, 1]) {
        blob(c, S * (0.5 + m * 0.3), S * 0.475, S * 0.13, S * 0.07, [1, 0.8, 0.5], 0.4);
        for (let i = 0; i < 260; i++) { const a = rand(TAU), r = rand() ** 0.8, s = rand(0.003, 0.0085) * S; blob(c, S * (0.5 + m * (0.3 + 0.12 * r * cos(a))), S * (0.475 + 0.06 * r * sin(a) - 0.05 * r * cos(a)), s, s, rand.pick([[1, 0.88, 0.5], [1, 1, 1], [1, 0.72, 0.82], [0.75, 0.88, 1]]), rand(0.5, 1), 0.4); }
        for (const [x, y, r, q] of [[0.275, 0.505, 0.04, colours[0]], [0.36, 0.43, 0.03, colours[1]], [0.2, 0.56, 0.022, colours[3]], [0.345, 0.555, 0.02, colours[5]]]) {
          c.save(); c.translate(S * (0.5 + m * x), S * y); c.rotate(m * 0.3); c.scale(S * r, S * r); c.beginPath(); star(5, 0.48).forEach((p, i) => c[i ? 'lineTo' : 'moveTo'](...p)); c.closePath();
          c.fillStyle = css(q); c.lineJoin = 'round'; c.strokeStyle = css(q); c.lineWidth = 0.3; c.stroke(); c.fill(); c.restore();
        }
      }
    }));
    const twinkle = flare(ctx, [1, 0.88, 0.6]), dust = ctx.particles({ max: 60, gravity: 0, drag: 0.6 });
    const N = 15, next = [0, 0], places = [];
    return {
      skin, skinOptions: { shade: 0.35 },
      pose(put, face, s, f) {
        const n = f.detail ? N : 8, k = s.size;
        places.length = 0;
        for (let i = 0; i < n; i++) {
          const a = i / n * TAU + f.t * 0.75, r = 0.8 * (0.6 + 0.4 * k), x = cos(a) * r, z = sin(a) * r - 0.05, y = -0.62 + 0.1 * sin(a) + 0.05 * sin(a * 3 + f.t);
          // Behind the head a star fades out before the hair, whose real outline is not known.
          const see = z < 0 ? ctx.smoothstep(0.58, 0.76, abs(x)) : 1;
          if (see < 0.02) continue;
          if (i % 3 === 2) put(ball, { at: [x, y, z], scale: k * see * 1.3, color: [1, 0.9, 0.6], gloss: 0.9, glow: 0.4 });
          else put(big, { at: [x, y, z], scale: k * see * (i % 3 ? 0.75 : 1.1), rot: [0.15 * sin(f.t + i), 0.75 * sin(f.t * 1.6 + i * 1.7) + x * 0.5, 0.25 * sin(f.t * 1.3 + i * 2)], color: colours[i % 6], gloss: 0.9, glow: 0.32, rim: 0.3 });
          if (see > 0.9) places.push(face.at(x, y, z));
        }
        if (f.t >= next[face.slot] && places.length) {
          next[face.slot] = f.t + (f.detail ? 0.045 : 0.11);
          const p = rand.pick(places), S = face.size;
          dust.emit({ x: p.x + rand(-0.04, 0.04) * S, y: p.y + rand(-0.04, 0.04) * S, vx: rand(-0.08, 0.08) * S, vy: rand(0, 0.16) * S, size: S * rand(0.05, 0.17), life: rand(0.5, 1.1), rot: rand(0.4) });
        }
      },
      over(f) {
        dust.step(f.dt, f.detail);
        if (!dust.count) return;
        const c = f.ctx; c.globalCompositeOperation = 'lighter'; dust.draw(c, twinkle); c.globalCompositeOperation = 'source-over';
      },
    };
  },
});

export const costumes = [ladybug, princess, ice, snowman, braid, sparkle];
