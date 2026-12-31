// Small tools handed to filters through ctx: seeded randomness, springs, particles, canvases.
import { UV } from './face-topology.js';

export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const easeOutBack = (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;

export function makeRandom(seed) {
  let s = seed >>> 0 || 1;
  const next = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rand = (a = 1, b) => (b === undefined ? next() * a : a + next() * (b - a));
  rand.pick = (list) => list[Math.floor(next() * list.length)];
  rand.int = (a, b) => Math.floor(a + next() * (b - a + 1));
  return rand;
}

// Damped spring, frame-rate independent. Ears, antennae and hats that lag behind the head look alive.
export class Spring {
  constructor(value = 0, { stiffness = 120, damping = 12 } = {}) { this.value = value; this.velocity = 0; this.k = stiffness; this.c = damping; }

  step(target, dt) {
    let left = Math.min(dt, 0.1);
    while (left > 0) {
      const h = Math.min(left, 1 / 120);
      this.velocity += ((target - this.value) * this.k - this.velocity * this.c) * h;
      this.value += this.velocity * h;
      left -= h;
    }
    return this.value;
  }
}

const PARTICLE = { x: 0, y: 0, vx: 0, vy: 0, life: 1, size: 20, grow: 0, rot: 0, spin: 0, alpha: 1, kind: 0 };

// Fixed pool: nothing is allocated while it runs. `max` shrinks with the detail level.
export class Particles {
  constructor({ max = 80, gravity = 0, drag = 0, wind = 0 } = {}) {
    this.pool = Array.from({ length: max }, () => ({ ...PARTICLE, age: 0, on: false }));
    this.gravity = gravity; this.drag = drag; this.wind = wind;
    this.limit = max;
    this.next = 0;
  }

  get count() { let n = 0; for (const p of this.pool) if (p.on) n++; return n; }

  emit(props) {
    for (let i = 0; i < this.limit; i++) {
      const p = this.pool[(this.next + i) % this.limit];
      if (p.on) continue;
      Object.assign(p, PARTICLE, props);
      p.age = 0; p.on = true;
      this.next = (this.next + i + 1) % this.limit;
      return p;
    }
    return null;
  }

  step(dt, detail = 2) {
    this.limit = Math.max(4, Math.round(this.pool.length * [0.35, 0.65, 1][detail]));
    const drag = Math.exp(-this.drag * dt);
    for (const p of this.pool) {
      if (!p.on) continue;
      p.age += dt;
      if (p.age >= p.life) { p.on = false; continue; }
      p.vy += this.gravity * dt; p.vx = p.vx * drag + this.wind * dt; p.vy *= drag;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.spin * dt; p.size += p.grow * dt;
    }
  }

  // sprite: a canvas, an array of canvases (chosen by p.kind) or a function (ctx, p) that draws around 0,0.
  // Fades in over the first 10 % and out over the last 35 % of the life; p.alpha is the maximum.
  draw(ctx, sprite) {
    ctx.save();
    const base = ctx.getTransform(), alpha = ctx.globalAlpha;
    for (const p of this.pool) {
      if (!p.on || p.size <= 0.5) continue;
      const t = p.age / p.life;
      ctx.globalAlpha = alpha * p.alpha * Math.min(1, t / 0.1, (1 - t) / 0.35);
      ctx.setTransform(base);
      ctx.translate(p.x, p.y);
      if (p.rot) ctx.rotate(p.rot);
      if (typeof sprite === 'function') { sprite(ctx, p); continue; }
      const img = Array.isArray(sprite) ? sprite[p.kind % sprite.length] : sprite;
      const h = p.size * img.height / img.width;
      ctx.drawImage(img, -p.size / 2, -h / 2, p.size, h);
    }
    ctx.restore();
  }
}

export function makeCanvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  if (draw) draw(c.getContext('2d'), c.width, c.height);
  return c;
}

// Canvas in the texture layout of the face mesh. draw(ctx, uv, size): uv(i) is where landmark i lies on it.
export function faceCanvas(size, draw) {
  return makeCanvas(size, size, (c) => {
    const uv = (i) => ({ x: UV[i * 2] * size, y: UV[i * 2 + 1] * size });
    uv.path = (ids, close = true) => { c.beginPath(); ids.forEach((i, k) => { const p = uv(i); c[k ? 'lineTo' : 'moveTo'](p.x, p.y); }); if (close) c.closePath(); };
    draw(c, uv, size);
  });
}
