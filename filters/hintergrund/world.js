// A world = painted layers + a little live shader + sprites, with the person lit to match and set in between.
import { PersonField } from './person.js';
import { buildNoise, noiseTable } from './noise.js';

const LONG = 1024;       // long side of the painted layers
const MARGIN = 0.045;    // the layers are this much larger than the picture on each side, room for the parallax
const CELL = 256;
const ACTORS = 10;
const FADE_S = 0.8;
const GIVE_UP_S = 5;
const PAINT_MS = 40;      // painting time per frame while the scene is prepared: the picture keeps moving meanwhile

export const SOFT = 'uniform sampler2D u_soft; uniform float u_k; vec4 effect(vec2 uv) { return vec4(mix(texture(u_frame, uv).rgb, texture(u_soft, uv).rgb, u_k), 1.0); }';

// Colour of the person without the old room in it: pixels on the edge are a blend of hair and wall, so their colour is
// taken from just inside the outline.
export const CLEAN_EDGE = `
uniform sampler2D u_inner;
// The mask is coarser than the picture; five taps hide its stair steps on slanted edges.
float outline(vec2 uv) { float a = person(uv); if (u_detail < 0.5) return a; vec2 o = u_texel * min(u_res.x, u_res.y) * 0.0032;
  return a * 0.28 + 0.18 * (person(uv + o) + person(uv - o) + person(uv + vec2(o.x, -o.y)) + person(uv + vec2(-o.x, o.y))); }
vec3 personColor(vec2 uv, float a) { vec3 c = textureLod(u_camera, uv, 0.0).rgb;
  return u_detail > 0.5 ? mix(textureLod(u_inner, uv, 0.0).rgb, c, smoothstep(0.30, 0.97, a)) : c; }`;

const glsl = (scene, front, person) => `
uniform sampler2D u_far, u_mid, u_near, u_sprites, u_noise, u_field, u_soft;
uniform vec2 u_shift; uniform float u_in, u_lod, u_unit;
uniform vec4 u_actA[${ACTORS}]; uniform vec4 u_actB[${ACTORS}]; uniform int u_nBack, u_nAll;
uniform vec3 u_ambient, u_key; uniform vec2 u_keyDir; uniform float u_rim, u_wrap;
uniform vec4 u_lamps[4]; uniform vec4 u_extra;
${CLEAN_EDGE}
vec2 at(vec2 uv, float depth) { return (uv - 0.5) * ${(1 - 2 * MARGIN).toFixed(3)} + 0.5 - u_shift * depth; }
vec4 noiseTex(vec2 p) { return textureLod(u_noise, p, 0.0); }
vec4 layer(sampler2D s, vec2 p) { return textureLod(s, p, u_lod); }
vec4 spritesAt(vec2 uv, int from, int to) { vec4 o = vec4(0.0); vec2 p = uv * u_res / u_unit;
  for (int i = from; i < to; i++) { vec4 A = u_actA[i], B = u_actB[i]; vec2 d = p - A.xy; float s = A.z;
    if (dot(d, d) > s * s * 0.5) continue;
    float c = cos(A.w), n = sin(A.w); d = vec2(d.x * c + d.y * n, d.y * c - d.x * n) / s; d.x *= B.y;
    d.y += sin(d.x * 7.0 + u_time * 9.0 + float(i) * 2.0) * B.w * max(0.0, 0.25 - d.x) ;
    vec2 q = d + 0.5; if (q.x < 0.01 || q.y < 0.01 || q.x > 0.99 || q.y > 0.99) continue;
    vec2 cell = vec2(mod(B.x, 4.0), floor(B.x / 4.0));
    o = over(textureLod(u_sprites, (cell + q) / vec2(4.0, 2.0), max(0.0, log2(${CELL}.0 / (s * u_unit)))) * B.z, o); }
  return o; }
// Falling dots (snow, dust) on a drifting grid. n: grid lines, r: radius in cells.
float flakes(vec2 p, float n, float speed, float r, float soft, float seed) {
  p = p * n + vec2(sin(u_time * 0.5 + seed) * 0.4 + u_time * 0.12, -u_time * speed) + seed * 7.3; vec2 c = floor(p), h = hash2(c + seed);
  vec2 o = 0.5 + (h - 0.5) * vec2(0.74 - 2.0 * r, 1.0 - 2.0 * r) + vec2(sin(u_time * (0.8 + h.x) + h.y * 6.0), 0.0) * 0.12;
  return smoothstep(r, r * (1.0 - soft), length(p - c - o)) * step(0.42, h.y) * (0.55 + 0.45 * h.x); }
${scene}
${front ?? 'vec4 front(vec2 uv, float a) { return vec4(0.0); }'}
${person ?? 'vec3 onPerson(vec3 c, vec3 src, vec2 uv, vec4 fld) { return c; }'}
vec4 effect(vec2 uv) {
  float a = outline(uv); vec3 col = vec3(0.0);
  if (a < 0.996) { vec4 s = spritesAt(uv, 0, u_nBack); col = scene(uv, s); }
  if (a > 0.004) {
    vec4 fld = textureLod(u_field, uv, 0.0); vec2 n = (fld.gb - 0.502) * 2.0; float edge = 1.0 - smoothstep(0.45, 0.92, fld.r);
    vec3 src = personColor(uv, a), c = src * u_ambient;
    c *= 1.0 + 0.30 * dot(n, u_keyDir);                                          // the side facing the light is brighter
    float r = min(0.5, max(0.0, dot(n, u_keyDir)) * edge * edge);
    c += u_key * (src * 0.8 + 0.2) * r * u_rim;                                    // light along the outline
    vec3 w = textureLod(u_far, at(uv, 0.2), 5.0).rgb;
    c = 1.0 - (1.0 - c) * (1.0 - w * edge * u_wrap);                             // the bright surroundings spill over
    for (int i = 0; i < 4; i++) { vec4 l = u_lamps[i]; if (l.w <= 0.0) break; vec2 d = (uv * u_res / u_unit - l.xy) / l.z; c += (src * 0.9 + 0.05) * vec3(1.0, 0.78, 0.30) * exp(-dot(d, d)) * l.w; }
    c = onPerson(c, src, uv, fld);
    col = mix(col, clamp(c, 0.0, 1.0), a);
  }
  col = over(spritesAt(uv, u_nBack, u_nAll), vec4(col, 1.0)).rgb;
  col = over(front(uv, a), vec4(col, 1.0)).rgb;
  if (u_in < 1.0) col = mix(textureLod(u_soft, uv, 0.0).rgb, col, u_in);
  return vec4(col + (hash(uv * u_res + fract(u_time) * 60.0) - 0.5) / 90.0, 1.0);  // hides steps in smooth skies
}`;

export function world({ id, icon, name, layers, sprites = [], scene, front, person, light, stage }) {
  const program = glsl(scene, front, person);
  return {
    id, icon, name, category: 'hintergrund', needs: { mask: true, gl: true },
    create(ctx) {
      const field = new PersonField(ctx);
      const atlas = () => ctx.gfx.texture(ctx.canvas(sprites.length ? CELL * 4 : 4, sprites.length ? CELL * 2 : 4, (c) => {
        sprites.forEach((draw, i) => {
          c.save(); c.translate((i % 4 + 0.5) * CELL, (Math.floor(i / 4) + 0.5) * CELL);
          c.beginPath(); c.rect(-CELL / 2 + 2, -CELL / 2 + 2, CELL - 4, CELL - 4); c.clip();
          c.scale(CELL, CELL); draw(c); c.restore();
        });
      }), { mipmap: true });
      const sheet = ctx.canvas(1, 1), tex = {};
      const play = stage?.(ctx) ?? {};
      const A = new Float32Array(ACTORS * 4), B = new Float32Array(ACTORS * 4), lamps = new Float32Array(16);
      let ratio = 0, job = null, noise, sprite, fade = 0, waited = 0;

      function* paint() {
        yield* buildNoise();
        noise ??= ctx.gfx.texture(noiseTable(), { repeat: true });
        sprite ??= atlas();
        yield;
        const W = Math.round(ratio >= 1 ? LONG : LONG * ratio), H = Math.round(ratio >= 1 ? LONG / ratio : LONG);
        for (const key of ['far', 'mid', 'near']) {
          sheet.width = W; sheet.height = H;
          const c = sheet.getContext('2d');
          c.lineCap = 'round'; c.lineJoin = 'round';
          if (layers[key]) yield* layers[key](c, W, H, Math.min(W, H), W > H, sheet);
          if (tex[key]) tex[key].update(sheet); else tex[key] = ctx.gfx.texture(sheet, { mipmap: true });
          yield;
        }
        sheet.width = sheet.height = 1; // the picture is on the graphics card now
      }

      // Actors use the unit "short side = 1": {x, y, size, rot, cell, flip, alpha, wave, front}.
      function place(list) {
        const back = list.filter((a) => !a.front), all = [...back, ...list.filter((a) => a.front)].slice(0, ACTORS);
        all.forEach((a, i) => { A.set([a.x, a.y, a.size, a.rot ?? 0], i * 4); B.set([a.cell ?? 0, a.flip ? -1 : 1, a.alpha ?? 1, a.wave ?? 0], i * 4); });
        return [Math.min(back.length, all.length), all.length];
      }

      return {
        draw(f) {
          field.step(f);
          const r = f.w / f.h;
          if (Math.abs(r - ratio) > 0.01) { ratio = r; job = paint(); fade = 0; }
          for (const t0 = performance.now(); job && performance.now() - t0 < PAINT_MS;) if (job.next().done) job = null;
          const ready = field.alive && !job;
          waited = field.alive ? 0 : waited + f.dt;
          fade = ctx.clamp(fade + (ready ? 1 : -1) * f.dt / FADE_S);
          if (job || (!ready && fade <= 0)) {
            // No mask yet: the room stays blurred instead of flashing up. If none ever comes, better a plain picture.
            const k = 1 - ctx.smoothstep(GIVE_UP_S, GIVE_UP_S + 1, waited);
            if (k > 0) f.pass(SOFT, { u_soft: f.blurred({ radius: 0.04 }), u_k: k });
            return;
          }
          const sx = ctx.clamp((field.px - 0.5) * -0.09 + Math.sin(f.t * 0.17) * 0.006, -MARGIN, MARGIN);
          const sy = ctx.clamp((field.py - 0.6) * -0.05 + Math.sin(f.t * 0.13 + 1) * 0.004, -MARGIN, MARGIN);
          const scene = { w: f.w / f.unit, h: f.h / f.unit, wide: f.w > f.h, person: field, shift: [sx, sy] };
          const show = play.act?.(f, scene) ?? {};
          const [nBack, nAll] = place(show.actors ?? []);
          lamps.fill(0);
          (show.lamps ?? []).slice(0, 4).forEach((l, i) => lamps.set(l, i * 4));
          const now = ctx.smoothstep(0, 1, fade);
          f.pass(program, {
            u_far: tex.far, u_mid: tex.mid, u_near: tex.near, u_sprites: sprite, u_noise: noise, u_field: field.tex,
            u_soft: now < 1 ? f.blurred({ radius: 0.04 }) : null, u_in: now,
            u_inner: f.detail > 0 ? f.blurred({ radius: 0.012, exclude: 'background' }) : null,
            u_shift: [sx, sy], u_unit: f.unit, u_lod: Math.max(0, Math.log2(LONG / Math.max(f.w, f.h))),
            u_actA: A, u_actB: B, u_nBack: nBack, u_nAll: nAll, u_lamps: lamps, u_extra: show.extra ?? [0, 0, 0, 0],
            u_ambient: light.ambient, u_key: light.key, u_keyDir: light.dir, u_rim: light.rim ?? 0.5, u_wrap: light.wrap ?? 0.35,
          });
          if (play.over && now > 0) { const c = f.ctx; c.globalAlpha = now; play.over(f, c, scene); }
        },
        dispose() {},
      };
    },
  };
}
