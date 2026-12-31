// One complete example per kind of filter. Not in the menu: the test bench and CONTRACT.md use them.
import { easeOutBack } from './helpers.js';

// 1. Mesh overlay: paint on the skin (texture on the face mesh) plus 3D parts that turn with the head.
const mesh = {
  id: 'ref-mesh', icon: '🐯', category: 'tiere', name: { de: 'Beispiel Netz', en: 'Example mesh' },
  needs: { face: true, gl: true },
  create(ctx) {
    const paint = ctx.gfx.texture(ctx.faceCanvas(512, (c, uv, size) => {
      const glow = c.createRadialGradient(uv(4).x, uv(4).y, size * 0.05, uv(4).x, uv(4).y, size * 0.5);
      glow.addColorStop(0, 'rgba(255,176,72,0.75)'); glow.addColorStop(0.75, 'rgba(255,140,40,0.6)'); glow.addColorStop(1, 'rgba(255,140,40,0)');
      c.fillStyle = glow; c.fillRect(0, 0, size, size);
      c.strokeStyle = 'rgba(40,20,10,0.9)'; c.lineCap = 'round';
      for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
        c.lineWidth = size * (0.026 - i * 0.003);
        c.beginPath();
        const y = size * (0.5 + i * 0.075);
        c.moveTo(size * (0.5 + side * 0.46), y);
        c.quadraticCurveTo(size * (0.5 + side * 0.36), y - size * 0.02, size * (0.5 + side * 0.26), y + size * 0.015);
        c.stroke();
      }
      for (let i = -1; i <= 1; i++) { c.lineWidth = size * 0.022; c.beginPath(); c.moveTo(size * (0.5 + i * 0.07), size * 0.13); c.lineTo(size * (0.5 + i * 0.045), size * 0.24); c.stroke(); }
    }), { mipmap: true });
    const { geo } = ctx;
    const ear = ctx.gfx.geometry(geo.transform(geo.sphere(1, 24), { scale: [0.2, 0.22, 0.07] }));
    const inner = ctx.gfx.geometry(geo.transform(geo.sphere(1, 20), { scale: [0.12, 0.14, 0.05] }));
    const nose = ctx.gfx.geometry(geo.transform(geo.sphere(1, 20), { scale: [0.095, 0.065, 0.06] }));
    const wobble = [0, 1].map(() => ctx.spring(0));
    return {
      draw(f) {
        for (const face of f.faces) {
          f.faceMesh(face, { texture: paint, shade: 0.7, holes: { eyes: true, mouth: true } });
          const sway = wobble[face.slot].step(face.roll, f.dt) - face.roll;
          for (const s of [-1, 1]) {
            const rot = [-0.15, 0, s * 0.35 + sway * 0.8 - s * face.expr.browUp * 0.3];
            f.solid(face, ear, { at: [s * 0.36, -0.72, 0.02], rot, color: [0.95, 0.55, 0.16], gloss: 0.05 });
            f.solid(face, inner, { at: [s * 0.355, -0.71, 0.07], rot, color: [1, 0.86, 0.74], gloss: 0.05 });
          }
          f.solid(face, nose, { at: [0, 0.075, 0.66], color: [0.23, 0.12, 0.12], gloss: 0.9 });
        }
      },
      dispose() {},
    };
  },
};

// 2. Expression driven: an open mouth lets hearts out, raised brows pop a crown up. 2D only, runs without WebGL.
const expression = {
  id: 'ref-expression', icon: '💖', category: 'mimik', name: { de: 'Beispiel Mimik', en: 'Example expression' },
  needs: { face: true },
  create(ctx) {
    const heart = ctx.canvas(96, 96, (c) => {
      c.translate(48, 52); c.fillStyle = '#ff4d7e';
      c.beginPath(); c.moveTo(0, 34); c.bezierCurveTo(-60, -8, -28, -46, 0, -18); c.bezierCurveTo(28, -46, 60, -8, 0, 34); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.beginPath(); c.ellipse(-17, -14, 6, 9, 0.6, 0, 7); c.fill();
    });
    const hearts = ctx.particles({ max: 60, gravity: -60, drag: 0.8 });
    const next = [0, 0], crown = [0, 1].map(() => ctx.spring(0, { stiffness: 160, damping: 13 }));
    return {
      draw(f) {
        const c = f.ctx;
        for (const face of f.faces) {
          const s = face.size;
          if (face.trigger.mouthOpen.active && f.t >= next[face.slot]) {
            next[face.slot] = f.t + 0.07;
            const m = face.anchor.mouth;
            hearts.emit({ x: m.x, y: m.y, vx: ctx.rand(-1, 1) * s * 0.9, vy: ctx.rand(-0.2, 0.5) * s, size: s * ctx.rand(0.12, 0.26), rot: ctx.rand(-0.4, 0.4), spin: ctx.rand(-1, 1), life: 1.4 });
          }
          const up = crown[face.slot].step(face.trigger.browUp.active ? 1 : 0.35, f.dt);
          c.globalAlpha = face.presence;
          face.local(c, 0, -0.5 - 0.22 * easeOutBack(Math.min(1, up)), 0.3, () => {
            c.fillStyle = '#ffd34d'; c.strokeStyle = '#d99a12'; c.lineWidth = 0.02; c.lineJoin = 'round';
            c.beginPath(); c.moveTo(-0.34, 0.12);
            for (const [x, y] of [[-0.4, -0.2], [-0.2, -0.02], [0, -0.28], [0.2, -0.02], [0.4, -0.2], [0.34, 0.12]]) c.lineTo(x, y);
            c.quadraticCurveTo(0, 0.2, -0.34, 0.12); c.fill(); c.stroke();
          });
          c.globalAlpha = 1;
        }
        hearts.step(f.dt, f.detail);
        hearts.draw(c, heart);
      },
      dispose() {},
    };
  },
};

// 3. Background: replaces what is behind the person. Tinting the person a little with the scene's light ties both together.
const background = {
  id: 'ref-background', icon: '🌌', category: 'hintergrund', name: { de: 'Beispiel Hintergrund', en: 'Example background' },
  needs: { mask: true, gl: true },
  create() {
    const SKY = `
      vec4 effect(vec2 uv) {
        vec2 p = aspect(uv); vec3 sky = mix(vec3(0.05, 0.03, 0.16), vec3(0.32, 0.14, 0.42), uv.y);
        sky += vec3(0.35, 0.2, 0.6) * pow(fbm(p * 2.5 + vec2(u_time * 0.03, 0.0)), 2.5) * 1.6;
        for (int l = 0; l < 2; l++) { vec2 g = p * (14.0 + 9.0 * float(l)); vec2 c = floor(g); vec2 o = hash2(c + float(l) * 7.0);
          float d = length(fract(g) - 0.2 - o * 0.6); float tw = 0.6 + 0.4 * sin(u_time * 2.0 + o.x * 40.0);
          sky += step(0.72, hash(c + 3.7)) * tw * smoothstep(0.09, 0.0, d); }
        vec3 cam = texture(u_frame, uv).rgb * vec3(0.96, 0.9, 1.06);
        return vec4(mix(sky, cam, person(uv)), 1.0);
      }`;
    return {
      draw(f) {
        if (!f.hasMask) return; // until the first mask is there the camera picture stays as it is
        f.pass(SKY);
      },
      dispose() {},
    };
  },
};

// 4. Full-frame shader: a halftone comic with ink lines.
const shader = {
  id: 'ref-shader', icon: '🗯️', category: 'kunst', name: { de: 'Beispiel Shader', en: 'Example shader' },
  needs: { gl: true },
  create() {
    const COMIC = `
      float l(vec2 p) { return luma(texture(u_frame, p).rgb); }
      vec4 effect(vec2 uv) {
        vec3 c = texture(u_frame, uv).rgb; vec2 e = u_texel * max(1.0, min(u_res.x, u_res.y) / 420.0);
        float gx = l(uv + vec2(e.x, 0)) - l(uv - vec2(e.x, 0)), gy = l(uv + vec2(0, e.y)) - l(uv - vec2(0, e.y));
        float ink = smoothstep(0.10, 0.26, length(vec2(gx, gy)));
        vec3 h = rgb2hsv(c); h.y = min(1.0, h.y * 1.5); h.z = (floor(h.z * 4.0) + 0.6) / 4.4; vec3 flat3 = hsv2rgb(h);
        vec2 q = mat2(0.707, 0.707, -0.707, 0.707) * aspect(uv) * 95.0; float dotr = length(fract(q) - 0.5);
        float shade = 1.0 - luma(c); flat3 *= 1.0 - 0.28 * smoothstep(0.08, -0.08, dotr - shade * 0.55);
        return vec4(mix(flat3, vec3(0.06, 0.04, 0.10), ink), 1.0);
      }`;
    return { draw(f) { f.pass(COMIC); }, dispose() {} };
  },
};

export const filters = [mesh, expression, background, shader];
