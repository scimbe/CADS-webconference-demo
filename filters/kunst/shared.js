// GLSL shared by the "kunst" filters. `u_soft` is always a blurred copy of the camera from f.blurred().
export const SOFT = `
uniform sampler2D u_soft;
float unit() { return min(u_res.x, u_res.y); }
float lum(vec2 p) { return luma(texture(u_camera, p).rgb); }
float softLum(vec2 p) { return luma(texture(u_soft, p).rgb); }
// Exposure: lifts dark rooms, calms bright ones. Six wide samples, so it drifts instead of pumping.
float gain() {
  float l = softLum(vec2(0.5, 0.36)) + softLum(vec2(0.5, 0.58)) + softLum(vec2(0.3, 0.45)) + softLum(vec2(0.7, 0.45)) + softLum(vec2(0.18, 0.2)) + softLum(vec2(0.82, 0.2));
  return clamp(0.52 / (l / 6.0 + 0.02), 0.75, 2.4);
}
// Flattens skin and walls but keeps edges: the soft picture where it agrees with the camera, the camera elsewhere.
vec3 calm(vec2 uv) {
  vec3 c = texture(u_camera, uv).rgb, s = texture(u_soft, uv).rgb; vec3 d = c - s;
  return mix(s, c, smoothstep(0.035, 0.13, length(d)));
}
// Drawn line on the dark side of an edge, relative to the local brightness so that it also works in the evening.
float ink(vec2 uv, float width) {
  vec2 e = u_texel * max(0.7, unit() / 480.0 * width);
  float a = lum(uv) * 0.2 + (lum(uv + e * vec2(0.9, 0.4)) + lum(uv + e * vec2(-0.4, 0.9)) + lum(uv + e * vec2(-0.9, -0.4)) + lum(uv + e * vec2(0.4, -0.9))) * 0.2;
  float b = softLum(uv);
  return (b - a) / (b + 0.10);
}
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
`;
// Exposure that follows the light across the room, so that a face in the shadow keeps its eyes and mouth. Only for looks
// without natural colours: skin must not get lighter in the others.
export const LOCAL = `
uniform sampler2D u_wide;
float localGain(vec2 uv) {
  float g = gain(), l = luma(texture(u_wide, uv).rgb);
  return clamp(mix(g, 0.50 / (l + 0.05), 0.65), 0.7, 4.0);
}
`;

// The outline of up to two faces as distances around a centre: exact for every pose, open mouths included.
//   oval(i, p): 0 at the centre of face i, 1 on its outline, above 1 outside. Unknown faces are far away.
export const OVAL = `
uniform vec4 u_ovalAt[2]; uniform float u_oval[64];
float oval(int i, vec2 p) {
  if (u_ovalAt[i].w <= 0.0) return 9.0;
  vec2 d = p - u_ovalAt[i].xy; float a = fract((atan(d.y, d.x) - u_ovalAt[i].z) / (2.0 * PI)) * 32.0; int k = int(a) % 32;
  return length(d) / mix(u_oval[i * 32 + k], u_oval[i * 32 + (k + 1) % 32], fract(a));
}
`;
export class Ovals {
  constructor(ctx) { this.loop = ctx.loops.oval; this.at = new Float32Array(8); this.r = new Float32Array(64); this.uniforms = { u_ovalAt: this.at, u_oval: this.r }; }

  // centre(face) -> {x, y}, somewhere inside the face.
  update(faces, centre = (face) => face.anchor.center) {
    this.at.fill(0); this.r.fill(1);
    faces.forEach((face, i) => {
      const c = centre(face), P = face.points, n = this.loop.length;
      this.at.set([c.x, c.y, face.roll, face.presence], i * 4);
      for (let k = 0; k < 32; k++) { // where the ray hits the outline
        const a = k / 32 * Math.PI * 2 + face.roll, dx = Math.cos(a), dy = Math.sin(a);
        let best = 0;
        for (let j = 0; j < n; j++) {
          const p = this.loop[j] * 3, q = this.loop[(j + 1) % n] * 3, px = P[p] - c.x, py = P[p + 1] - c.y, ex = P[q] - P[p], ey = P[q + 1] - P[p + 1];
          const det = dx * ey - dy * ex;
          if (Math.abs(det) < 1e-6) continue;
          const u = (px * dy - py * dx) / det, t = (px * ey - py * ex) / det;
          if (u >= -0.001 && u <= 1.001 && t > best) best = t;
        }
        this.r[i * 32 + k] = Math.max(best, face.size * 0.12);
      }
    });
    return this.uniforms;
  }
}
export const wide = (f) => f.blurred({ radius: 0.06, key: 'wide' });

export const simple = (id, icon, de, en, needs, create) => ({ id, icon, category: 'kunst', name: { de, en }, needs: { ...needs, gl: true }, create });
