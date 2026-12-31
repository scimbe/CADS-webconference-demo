// Shared frame of the animal and costume filters: springs, room light, fallback without WebGL.
import { filters as classic } from '../classic.js';

const wrap = (a) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

// Inertia of things on the head. sway: turn in the image plane, nod: forwards and backwards, stretch: up and down.
function makeRig(ctx) {
  const state = [0, 1].map(() => ({ id: -1 }));
  return (face, f) => {
    const s = state[face.slot], c = face.at(0, -0.6, 0);
    const now = { x: c.x / face.size, y: c.y / face.size, roll: face.roll, yaw: face.yaw, pitch: face.pitch };
    if (s.id !== face.id || Math.abs(now.x - s.x.value) > 1 || Math.abs(now.y - s.y.value) > 1 || Math.abs(wrap(now.roll - s.roll.value)) > 1) {
      for (const k in now) s[k] = ctx.spring(now[k], { stiffness: 130, damping: 8.5 });
      if (s.id !== face.id) s.grow = ctx.spring(0, { stiffness: 150, damping: 14 });
      s.id = face.id;
    }
    const lag = {};
    for (const k in now) lag[k] = s[k].step(now[k], f.dt) - now[k];
    s.sway = ctx.clamp(lag.x * 1.1 + lag.roll * 0.7, -0.5, 0.5);
    s.nod = ctx.clamp(-lag.pitch * 0.8, -0.4, 0.4);
    s.turn = ctx.clamp(lag.yaw * 0.6, -0.4, 0.4);
    s.stretch = 1 - ctx.clamp(lag.y * 0.7, -0.16, 0.16);
    s.size = Math.max(0.01, s.grow.step(1, f.dt));
    return s;
  };
}

// Brightness and tint of the room, once per second from an 8x8 copy: without it, white fur glows in a dark room.
function makeLight(ctx) {
  const small = ctx.canvas(8, 8), c = small.getContext('2d', { willReadFrequently: true }), goal = [1, 1, 1], light = [1, 1, 1];
  let next = 0, first = true;
  return (f) => {
    if (f.t >= next && f.source) {
      next = f.t + 1;
      try {
        c.drawImage(f.source, 0, 0, 8, 8);
        const d = c.getImageData(0, 0, 8, 8).data, m = [0, 0, 0];
        for (let i = 0; i < 256; i++) if (i % 4 < 3) m[i % 4] += d[i] / 64 / 255;
        const l = m[0] * 0.3 + m[1] * 0.59 + m[2] * 0.11, k = ctx.clamp(0.16 + l * 1.7, 0.2, 1.06);
        for (let i = 0; i < 3; i++) goal[i] = k * ctx.clamp((m[i] + 0.1) / (l + 0.1), 0.6, 1.5) ** 0.3;
      } catch { next = Infinity; }
    }
    for (let i = 0; i < 3; i++) light[i] = first ? goal[i] : light[i] + (goal[i] - light[i]) * Math.min(1, f.dt * 2);
    first = false;
    return light;
  };
}

// Paint for the face mesh.
export const skinOf = (ctx, canvas) => ({ texture: ctx.gfx.texture(canvas, { mipmap: true }) });

// Now and then a short twitch, different for every seed: 0..1.
export const twitch = (t, seed, every = 3.7) => { const p = (t + seed * 1.37) % (every + seed * 0.6); return p < 0.4 ? Math.sin(p / 0.4 * Math.PI) ** 2 * Math.cos(p * 22) : 0; };

// Image position back into head space.
export function toHead(face, p) {
  const m = face.head, d = [p.x - m[12], p.y - m[13], p.z - m[14]];
  return [0, 4, 8].map((c) => (d[0] * m[c] + d[1] * m[c + 1] + d[2] * m[c + 2]) / (m[c] ** 2 + m[c + 1] ** 2 + m[c + 2] ** 2));
}

// build(ctx) -> {skin, skinOptions, pose(put, face, rig, f), over(f)}
//   skin: from skinOf(). pose: 3D parts, put(geometry, options, space = face). over: 2D on top, also without a face.
// The nine old ids run without WebGL too: there, and while a WebGL context is lost, the old drawing takes over.
export function character({ needs, build, ...def }) {
  const old = classic.find((d) => d.id === def.id);
  return {
    ...def, needs: old ? { face: true } : { face: true, gl: true },
    create(ctx) {
      if (!ctx.gfx) return old.create(ctx);
      const rig = makeRig(ctx), light = makeLight(ctx), art = build(ctx), rigs = [null, null];
      return {
        draw(f) {
          const l = f.faces.length ? light(f) : null;
          // The engine takes over light and shadow of the face but not how dark the room is, hence the colour.
          const skin = l?.map((v) => Math.min(1, v));
          if (art.skin) for (const face of f.faces) f.faceMesh(face, { texture: art.skin.texture, color: skin, shade: 0.7, holes: { eyes: true, mouth: true }, ...art.skinOptions });
          for (const face of f.faces) {
            const s = rigs[face.slot] = rig(face, f);
            const put = (geometry, o = {}, space = face) => {
              const q = o.color ?? [1, 1, 1];
              f.solid(space, geometry, { rim: 0.06, gloss: 0.04, ...o, color: [q[0] * l[0], q[1] * l[1], q[2] * l[2]] });
            };
            art.pose(put, face, s, f);
          }
          art.over?.(f, rigs);
        },
        dispose() {},
      };
    },
  };
}
