// A rainbow pours out of the open mouth and falls out of the picture when the mouth closes.
import { TAU, perFace, due, glintSprite, glowSprite, stamp, ease } from './art.js';

const STREAMS = 4;
// u_a: mouth x, y, half width, height of the upper lip arch. u_b: where the stream starts and ends below the mouth, lean, alpha.
// u_c: the head's own "down", face size, seed.
const POUR = `
uniform vec4 u_a[4]; uniform vec4 u_b[4]; uniform vec4 u_c[4];
vec3 band(float u) {
  const vec3 c[6] = vec3[6](vec3(1.0, 0.27, 0.36), vec3(1.0, 0.58, 0.20), vec3(1.0, 0.87, 0.26), vec3(0.32, 0.84, 0.45), vec3(0.22, 0.62, 1.0), vec3(0.64, 0.38, 0.96));
  float x = clamp(u, 0.0, 0.999) * 6.0; int i = int(x);
  return mix(c[i], c[min(i + 1, 5)], smoothstep(0.7, 1.0, fract(x)));
}
vec4 effect(vec2 uv) {
  vec3 col = texture(u_frame, uv).rgb; vec2 p = uv * u_res;
  for (int i = 0; i < 4; i++) {
    vec4 a = u_a[i], b = u_b[i], k = u_c[i];
    if (b.w <= 0.0) continue;
    float s = k.z; vec2 q = p - a.xy; float d = q.y, e = max(d, 0.0) / s;
    float w = a.z * (1.0 + 1.5 * (1.0 - exp(-e * 1.1)));
    float x = q.x - b.z * (1.0 - exp(-e * 1.4)) - s * 0.035 * min(e * 2.0, 1.0) * sin(e * 4.5 - u_time * 5.0 + k.w);
    float u = x / w, au = abs(u);
    if (au > 1.7 || d < -s * 0.6) continue;
    float round_ = sqrt(max(0.0, 1.0 - u * u)), px = 1.5 / s;
    // Upper end: the arch of the upper lip while attached, a round drop once it has let go.
    float t = dot(q, k.xy), ut = dot(q, vec2(k.y, -k.x)) / a.z;
    float arch = t > 0.0 ? 1.0 : 1.0 - smoothstep(1.0 - 3.0 / a.w, 1.0, length(vec2(ut, t / a.w)));
    float top = b.x > 0.0 ? smoothstep(-px, px, (d - b.x) / s + 0.28 * round_ - 0.28) : arch;
    float drip = min(1.0, b.y / s) * (0.07 * sin(u * 5.0 + k.w) + 0.035 * sin(u * 11.0 + k.w * 2.0));
    float end = smoothstep(px, -px, (d - b.y) / s - 0.30 * round_ + 0.3 + drip);
    float body = top * end * b.w;
    // Soft shadow on the person, to the lower right.
    float su = abs(u - 0.09); float sh = (1.0 - smoothstep(0.85, 1.3, su)) * smoothstep(0.0, 0.25, e) * body;
    col *= 1.0 - 0.34 * sh;
    float side = 1.0 - smoothstep(1.0 - 2.5 / w, 1.0, au + 0.03 * sin(e * 13.0 - u_time * 9.0 + sign(u)));
    float m = body * side;
    if (m < 0.003) continue;
    vec3 r = band(u * 0.5 + 0.5);
    float flow = e * 2.6 - u_time * 3.4;
    float streak = noise(vec2(u * 11.0 + k.w, flow));
    if (u_detail > 0.5) streak = mix(streak, noise(vec2(u * 26.0, flow * 1.9)), 0.4);
    r *= 0.72 + 0.36 * round_ + 0.30 * (streak - 0.42);
    r += 0.42 * smoothstep(0.62, 0.95, streak) * round_;
    r += 0.34 * exp(-pow((u + 0.52 + 0.04 * sin(flow * 2.0)) * 8.0, 2.0)) * smoothstep(0.08, 0.35, e);
    r = mix(r, vec3(1.0), 0.35 * smoothstep(0.86, 1.0, au));
    r *= mix(0.42, 1.0, smoothstep(-0.9 * a.w, 0.12 * s, t + b.x));
    col = mix(col, min(r, 1.0), m * 0.96);
  }
  return vec4(col, 1.0);
}`;
const ARCS = [[1, 0.3, 0.4], [1, 0.62, 0.22], [1, 0.88, 0.3], [0.36, 0.85, 0.48], [0.28, 0.64, 1], [0.66, 0.42, 0.96]];

export const rainbow = {
  id: 'rainbow-mouth', icon: '🌈', category: 'mimik', name: { de: 'Regenbogen', en: 'Rainbow' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx, rand } = ctx;
    const arcs = ARCS.map((_, k) => {
      const R = 0.545 - k * 0.032, pts = Array.from({ length: 29 }, (_, i) => { const a = Math.PI * (1 + i / 28); return [Math.cos(a) * R, Math.sin(a) * R * 0.84, 0]; });
      return gfx.geometry(geo.tube(pts, 0.0185, 10));
    });
    const cloud = gfx.geometry(geo.merge(...[[0, 0, 0, 0.115], [-0.105, 0.03, 0, 0.082], [0.105, 0.03, 0, 0.085], [-0.045, -0.06, 0.02, 0.08], [0.06, -0.055, 0.02, 0.075], [0, 0.05, 0.06, 0.08]]
      .map(([x, y, z, r]) => geo.transform(geo.sphere(r, 18), { at: [x, y, z] }))));
    const glint = glintSprite(ctx), blush = glowSprite(ctx, '255,96,128');
    const sparks = ctx.particles({ max: 46, gravity: 0, drag: 0.6 });
    const A = new Float32Array(16), B = new Float32Array(16), C = new Float32Array(16);
    const streams = Array.from({ length: STREAMS }, () => ({ on: false, slot: -1, attached: false, tail: 0, vTail: 0, front: 0, vFront: 0, x: 0, y: 0, w: 1, arch: 1, lean: 0, dx: 0, dy: 1, s: 1, seed: 0 }));
    const state = perFace(() => ({ sway: ctx.spring(0, { stiffness: 70, damping: 6 }), glow: 0 }));

    const release = (slot) => { for (const st of streams) if (st.attached && st.slot === slot) { st.attached = false; st.tail = 1; st.vTail = st.s * 0.8; } };
    return {
      draw(f) {
        for (const slot of [0, 1]) if (!f.faces.some((q) => q.slot === slot)) release(slot);
        for (const face of f.faces) {
          const s = face.size, me = state(face), open = face.trigger.mouthOpen;
          if (open.justOff) release(face.slot);
          let mine = streams.find((st) => st.attached && st.slot === face.slot);
          if (open.active && !mine) {
            mine = streams.find((st) => !st.on) ?? streams.reduce((a, b) => (a.tail > b.tail ? a : b));
            Object.assign(mine, { on: true, slot: face.slot, attached: true, tail: 0, vTail: 0, front: 0, vFront: s * 1.6, seed: rand(TAU), w: 1 });
          }
          if (mine) {
            const l = face.p(78), r = face.p(308), up = face.anchor.lipTop, m = face.anchor.mouth, down = face.at(0, 1, 0), o = face.at(0, 0, 0);
            const n = Math.hypot(down.x - o.x, down.y - o.y) || 1;
            mine.s = s; mine.x = m.x; mine.y = m.y; mine.dx = (down.x - o.x) / n; mine.dy = (down.y - o.y) / n;
            mine.w = Math.max(s * 0.09, Math.hypot(l.x - r.x, l.y - r.y) * 0.5);
            mine.arch = Math.max(s * 0.03, Math.hypot(up.x - m.x, up.y - m.y) * 1.05);
            mine.lean = s * (mine.dx * 0.55 + Math.sin(face.yaw) * 0.5);
            const e = Math.min(mine.front, f.h - m.y) / s;
            for (let k = due(me, 'spark', f.dt, 15); k > 0; k--) {
              const y = rand(0.1, 1) * e, side = rand.pick([-1, 1]) * rand(0.6, 1.25), w = mine.w * (1 + 1.5 * (1 - Math.exp(-y * 1.1)));
              sparks.emit({ x: m.x + mine.lean * (1 - Math.exp(-y * 1.4)) + side * w, y: m.y + y * s, vx: side * s * 0.25, vy: s * rand(0.2, 0.7), size: s * rand(0.08, 0.2), life: rand(0.35, 0.8), spin: rand(-2, 2) });
            }
          }
          me.glow = ease(me.glow, Math.max(open.active ? 1 : 0, face.expr.smile * 0.8), 8, f.dt);
          // Bow with clouds, lagging a little behind the head.
          const lag = me.sway.step(face.roll, f.dt) - face.roll;
          const at = [lag * 0.25, -0.56, 0.02], rot = [-0.16, 0, lag * 0.6];
          arcs.forEach((g, k) => f.solid(face, g, { at, rot, color: ARCS[k], gloss: 0.45, glow: 0.18 + 0.3 * me.glow, rim: 0.05 }));
          for (const d of [-1, 1]) {
            const bob = 0.012 * Math.sin(f.t * 2.2 + d);
            f.solid(face, cloud, { at: [at[0] + d * 0.465, -0.545 + bob, 0.09], rot: [0, d * 0.35, lag * 0.4], scale: [d * 1.12, 1.12, 1.12], color: [0.99, 0.99, 1], gloss: 0.04, glow: 0.35, rim: 0.12 });
          }
        }
        A.fill(0); B.fill(0); C.fill(0);
        let any = false;
        streams.forEach((st, i) => {
          if (!st.on) return;
          st.vFront += st.s * 7 * f.dt; st.front += st.vFront * f.dt;
          if (!st.attached) { st.vTail += st.s * 8 * f.dt; st.tail += st.vTail * f.dt; }
          st.front = Math.max(Math.min(st.front, f.h * 2 + st.s), st.tail);
          if (st.y + st.tail > f.h + st.s * 0.4) { st.on = false; return; }
          any = true;
          A.set([st.x, st.y, st.w, st.arch], i * 4); B.set([st.tail, st.front, st.lean, 1], i * 4); C.set([st.dx, st.dy, st.s, st.seed], i * 4);
        });
        if (any) f.pass(POUR, { u_a: A, u_b: B, u_c: C });
        const c = f.ctx;
        for (const face of f.faces) {
          const g = state(face).glow * 0.6 * face.presence;
          for (const k of [face.anchor.cheekL, face.anchor.cheekR]) if (k.z > face.at(0, 0, 0).z) stamp(c, blush, k.x, k.y, face.size * 0.36, g);
        }
        sparks.step(f.dt, f.detail);
        c.globalCompositeOperation = 'lighter';
        sparks.draw(c, glint);
        c.globalCompositeOperation = 'source-over';
      },
      dispose() {},
    };
  },
};
