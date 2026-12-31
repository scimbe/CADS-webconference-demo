// Soap bubbles from the mouth: they grow while it is open and let go when it closes. A rubber duck rides on the foam.
import { TAU, perFace, resizer, turn, glowSprite } from './art.js';

const MAX = 12;
const FILM = `
uniform vec4 u_b[12]; uniform vec4 u_k[12];
vec4 effect(vec2 uv) {
  vec3 col = texture(u_frame, uv).rgb; vec2 p = uv * u_res;
  for (int i = 0; i < 12; i++) {
    vec4 b = u_b[i]; if (b.w <= 0.0) continue;
    vec2 d = (p - b.xy) / b.z; if (dot(d, d) > 1.35) continue;
    vec4 k = u_k[i]; float wob = k.y * sin(u_time * 9.0 + k.x);
    d *= vec2(1.0 + wob, 1.0 - wob);
    float q = dot(d, d); if (q >= 1.0) continue;
    float z = sqrt(1.0 - q), rim = pow(1.0 - z, 1.7), r = sqrt(q);
    // The film bends the picture only near the rim.
    vec3 c = texture(u_frame, (p - d * b.z * 0.42 * q * q) * u_texel).rgb; c = mix(col, c, smoothstep(0.1, 0.5, r));
    float flow = u_detail > 0.5 ? noise(d * 2.3 + vec2(k.x, u_time * 0.35)) : 0.5 + 0.5 * sin(d.x * 3.0 + u_time + k.x);
    float thick = d.y * 0.55 + flow * 0.75 + rim * 1.1 + k.x;
    vec3 film = 0.5 + 0.5 * cos(TAU_ * (thick + vec3(0.0, 0.34, 0.67)));
    c = c * (1.0 - 0.28 * rim) + film * (0.07 + 0.62 * rim) + 0.16 * smoothstep(0.86, 0.985, r);
    // Reflected window, upper left and, upside down, lower right.
    vec2 h = mat2(0.78, -0.62, 0.62, 0.78) * d; float bend = h.x * h.x * 0.55;
    float win = smoothstep(0.30, 0.24, abs(h.x)) * smoothstep(0.10, 0.06, abs(h.y + 0.68 - bend)) * smoothstep(0.012, 0.035, abs(h.x));
    float low = smoothstep(0.22, 0.10, abs(h.x)) * smoothstep(0.05, 0.02, abs(h.y - 0.78 + bend));
    c += 0.85 * win + 0.4 * low;
    col = mix(col, min(c, 1.0), b.w * smoothstep(1.0, 1.0 - 2.5 / b.z, r));
  }
  return vec4(col, 1.0);
}`.replace('TAU_', '6.2831853');

export const bubbles = {
  id: 'soap-bubbles', icon: '🧼', category: 'mimik', name: { de: 'Seifenblasen', en: 'Bubbles' },
  needs: { face: true, gl: true },
  create(ctx) {
    const { geo, gfx, rand } = ctx, ball = (r, at, scale = 1) => geo.transform(geo.sphere(r, 18), { at, scale });
    const heap = [];
    for (let i = 0; i < 15; i++) { const a = i / 15 * TAU; heap.push(ball(rand(0.1, 0.145), [Math.cos(a) * 0.4, -0.64 + rand(-0.03, 0.03) - 0.05 * Math.sin(a), Math.sin(a) * 0.38 - 0.02])); }
    for (let i = 0; i < 9; i++) { const a = i / 9 * TAU + 0.3; heap.push(ball(rand(0.12, 0.155), [Math.cos(a) * 0.23, -0.76, Math.sin(a) * 0.22])); }
    heap.push(ball(0.16, [0, -0.8, 0]));
    const foam = gfx.geometry(geo.merge(...heap));
    const duck = gfx.geometry(geo.merge(ball(0.13, [0, 0, 0], [1.05, 0.72, 1.25]), geo.transform(geo.cone(0.06, 0.12, 14), { at: [0, -0.03, -0.12], rot: [0.9, 0, 0] }), ball(0.092, [0, -0.135, 0.06])));
    const wing = gfx.geometry(ball(0.075, [0, 0, 0], [0.35, 0.65, 1.1]));
    const beak = gfx.geometry(ball(0.045, [0, 0, 0], [1.15, 0.42, 1.0]));
    const eye = gfx.geometry(ball(0.017, [0, 0, 0]));
    const drop = glowSprite(ctx, '255,255,255', 48);
    const pops = ctx.particles({ max: 60, gravity: 320, drag: 1.2 });
    const rings = ctx.particles({ max: 8 });
    const pool = Array.from({ length: MAX }, () => ({ on: false, x: 0, y: 0, r: 1, vx: 0, vy: 0, age: 0, life: 1, goal: 1, seed: 0, wob: 0, held: -1, alpha: 0 }));
    const state = perFace(() => ({ nod: ctx.spring(0, { stiffness: 60, damping: 4 }), pause: 0 }));
    const B = new Float32Array(MAX * 4), K = new Float32Array(MAX * 4);
    const resize = resizer();
    let ambient = 0;
    const blow = (limit, props) => {
      const b = pool.slice(0, limit).find((q) => !q.on);
      return b && Object.assign(b, { on: true, age: 0, life: rand(3.5, 6), seed: rand(1), wob: 0.05, held: -1, alpha: 0, vx: 0, vy: 0 }, props);
    };
    const burst = (b, unit) => {
      b.on = false;
      rings.emit({ x: b.x, y: b.y, size: b.r * 2, grow: b.r * 3, life: 0.22, alpha: 0.7 });
      const n = Math.min(12, 5 + Math.round(b.r / unit * 40));
      for (let i = 0; i < n; i++) { const a = i / n * TAU + rand(0.4), v = b.r * rand(1.5, 3); pops.emit({ x: b.x + Math.cos(a) * b.r, y: b.y + Math.sin(a) * b.r, vx: Math.cos(a) * v, vy: Math.sin(a) * v - unit * 0.15, size: unit * rand(0.012, 0.024), life: rand(0.3, 0.6) }); }
    };
    return {
      draw(f) {
        resize(f, pool, ['r', 'goal']);
        const limit = [6, 9, 12][f.detail];
        for (const b of pool) if (b.held >= 0 && !f.faces.some((q) => q.slot === b.held)) b.held = -1;
        for (const face of f.faces) {
          const s = face.size, me = state(face), m = face.anchor.mouth, x = face.expr;
          const dir = face.at(0, 0.32, 1.1), blowing = face.trigger.mouthOpen.active || face.trigger.pucker.active;
          let mine = pool.find((b) => b.on && b.held === face.slot);
          me.pause -= f.dt;
          if (blowing && !mine && me.pause <= 0) mine = blow(limit, { held: face.slot, r: s * 0.05, x: m.x, y: m.y, goal: s * (face.trigger.mouthOpen.active ? rand(0.17, 0.3) : rand(0.08, 0.13)) });
          if (mine) {
            mine.r += (mine.goal - mine.r) * (1 - Math.exp(-3.2 * f.dt));
            const push = 0.55 * mine.r;
            mine.x = m.x + (dir.x - m.x) * 0.35; mine.y = m.y + push + (dir.y - m.y) * 0.2;
            if (!blowing || mine.r > mine.goal * 0.93) {
              mine.held = -1; mine.wob = 0.13; mine.age = 0.3; me.pause = 0.12;
              me.side = -(me.side ?? 1); // alternately to both sides, so that the face stays visible
              mine.vx = (dir.x - m.x) * 0.9 + me.side * rand(0.9, 1.8) * s; mine.vy = s * rand(-0.1, 0.3);
            }
          }
          const n = me.nod.step(face.roll + x.browUp * 0.25, f.dt) - face.roll, bob = 0.015 * Math.sin(f.t * 2.6);
          f.solid(face, foam, { color: [0.97, 0.985, 1], gloss: 0.12, glow: 0.3, rim: 0.2 });
          const space = { at: [0.02, -0.955 + bob, 0.08], rot: [0.1 * Math.sin(f.t * 2.1), 0.5 + 0.35 * Math.sin(f.t * 0.7), n * 0.8] };
          const part = (g, at, opts) => f.solid(face, g, { ...space, at: turn(space, at), ...opts });
          part(duck, [0, 0, 0], { color: [1, 0.84, 0.13], gloss: 0.7, rim: 0.1 });
          for (const d of [-1, 1]) {
            part(wing, [d * 0.135, -0.015, -0.03], { color: [1, 0.77, 0.08], gloss: 0.6, rim: 0.1 });
            part(eye, [d * 0.045, -0.16, 0.137], { color: [0.08, 0.07, 0.1], gloss: 1 });
          }
          part(beak, [0, -0.125, 0.158], { color: [1, 0.45, 0.1], gloss: 0.6 });
          if (x.blink > 0.5 && face.trigger.blink.heldFor > 0.25) for (const b of pool) if (b.on && b.held < 0) burst(b, f.unit); // a long blink pops them all
        }
        ambient += f.dt;
        if (ambient > 1.1) { ambient = 0; blow(limit - 3, { x: rand(0.05, 0.95) * f.w, y: f.h + f.unit * 0.08, r: f.unit * rand(0.022, 0.05), vy: -f.unit * 0.28, life: rand(4, 7) }); }
        B.fill(0); K.fill(0);
        let any = false;
        pool.forEach((b, i) => {
          if (!b.on) return;
          b.age += f.dt; b.alpha = Math.min(1, b.alpha + f.dt * 6); b.wob += (0.018 - b.wob) * (1 - Math.exp(-1.6 * f.dt));
          if (b.held < 0) {
            const drag = Math.exp(-1.5 * f.dt);
            b.vx = b.vx * drag + Math.sin(f.t * 1.3 + b.seed * 20) * f.unit * 0.05 * f.dt; b.vy = b.vy * drag - f.unit * 0.17 * f.dt;
            b.x += b.vx * f.dt; b.y += b.vy * f.dt;
            if (b.age > b.life || b.y < -b.r) { burst(b, f.unit); return; }
          }
          any = true;
          B.set([b.x, b.y, b.r, b.alpha], i * 4); K.set([b.seed, b.wob, 0, 0], i * 4);
        });
        if (any) f.pass(FILM, { u_b: B, u_k: K });
        const c = f.ctx;
        pops.gravity = f.unit * 0.9;
        pops.step(f.dt, f.detail); rings.step(f.dt, 2);
        pops.draw(c, drop);
        rings.draw(c, (g, p) => { g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, f.unit * 0.004); g.beginPath(); g.arc(0, 0, p.size / 2, 0, TAU); g.stroke(); });
      },
      dispose() {},
    };
  },
};
