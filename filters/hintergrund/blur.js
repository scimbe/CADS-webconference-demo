// Background blur in two strengths: a gentle one, and one like a fast portrait lens with round highlights.
import { PersonField } from './person.js';
import { CLEAN_EDGE, SOFT } from './world.js';

const GENTLE = `uniform sampler2D u_soft; ${CLEAN_EDGE}
vec4 effect(vec2 uv) { float a = outline(uv);
  return vec4(mix(textureLod(u_soft, uv, 0.0).rgb, personColor(uv, a), a), 1.0); }`;

// Disc of samples on a sunflower spiral. Samples on the person are left out, so no skin or shirt colour leaks into the
// background; bright spots weigh more, which is what makes the discs of light.
const LENS = `uniform sampler2D u_soft, u_wide; uniform float u_radius; ${CLEAN_EDGE}
vec4 effect(vec2 uv) { float a = outline(uv); vec3 bg = vec3(0.0);
  if (a < 0.996) {
    vec3 base = textureLod(u_wide, uv, 0.0).rgb; int n = u_detail > 1.5 ? 18 : 11;
    if (u_detail > 0.5) {
      vec4 s = vec4(base, 1.0) * 0.5; float turn = hash(floor(uv * u_res)) * 0.5;
      for (int i = 0; i < n; i++) { float k = float(i) * 2.39996 + turn, d = sqrt((float(i) + 0.5) / float(n)) * u_radius;
        vec2 p = uv + vec2(cos(k), sin(k)) * d * u_texel; vec3 c = textureLod(u_soft, p, 0.0).rgb; float l = luma(c);
        float w = (0.25 + 3.0 * l * l * l) * (1.0 - smoothstep(0.05, 0.6, person(p))); s += vec4(c * w, w); }
      base = s.rgb / s.a; }
    bg = base; }
  return vec4(mix(bg, personColor(uv, a), a), 1.0); }`;

function blur({ id, icon, name, draw }) {
  return {
    id, icon, name, category: 'hintergrund', needs: { mask: true, gl: true },
    create(ctx) {
      const field = new PersonField(ctx);
      let shown = 0;
      return {
        draw(f) {
          field.step(f);
          // Whoever picks this wants the room hidden: without a usable mask the whole picture is blurred.
          if (!field.alive) { shown = 0; f.pass(SOFT, { u_soft: f.blurred({ radius: 0.03 }), u_k: 1 }); return; }
          shown = Math.min(1, shown + f.dt / 0.4);
          const inner = f.detail > 0 ? f.blurred({ radius: 0.012, exclude: 'background' }) : null;
          draw(f, inner, ctx.smoothstep(0, 1, shown));
        },
        dispose() {},
      };
    },
  };
}

export const blurs = [
  blur({ id: 'blur-soft', icon: '🌫️', name: { de: 'Sanft unscharf', en: 'Soft blur' },
    draw: (f, inner, k) => f.pass(GENTLE, { u_soft: f.blurred({ radius: 0.03 - 0.008 * k, exclude: 'person' }), u_inner: inner }) }),
  blur({ id: 'blur-strong', icon: '📷', name: { de: 'Stark unscharf', en: 'Strong blur' },
    draw(f, inner, k) {
      const soft = f.detail > 0 ? f.blurred({ radius: 0.016, exclude: 'person', key: 'fine' }) : null;
      f.pass(LENS, { u_wide: f.blurred({ radius: 0.06, exclude: 'person', key: 'wide' }), u_soft: soft, u_inner: inner, u_radius: f.unit * (0.03 + 0.03 * k) });
    } }),
];
