import { world } from './world.js';
import { sky, glow, noiseAt, field, mix, css, makeRandom, clamp, smoothstep, cumulus } from './paint.js';

const balloon = (cols) => (c) => {
  const env = () => { c.beginPath(); c.moveTo(-0.055, 0.2); c.bezierCurveTo(-0.13, 0.08, -0.29, 0.02, -0.29, -0.17); c.bezierCurveTo(-0.29, -0.36, -0.15, -0.46, 0, -0.46); c.bezierCurveTo(0.15, -0.46, 0.29, -0.36, 0.29, -0.17); c.bezierCurveTo(0.29, 0.02, 0.13, 0.08, 0.055, 0.2); c.closePath(); };
  c.save(); env(); c.clip();
  const n = 8, X = (i) => -Math.cos(i / n * Math.PI); // gores get narrower towards the sides
  for (let i = 0; i < n; i++) { c.fillStyle = cols[i % cols.length]; c.beginPath(); c.moveTo(X(i) * 0.04, -0.47); c.bezierCurveTo(X(i) * 0.3, -0.44, X(i) * 0.42, -0.02, X(i) * 0.055, 0.21); c.lineTo(X(i + 1) * 0.055, 0.21); c.bezierCurveTo(X(i + 1) * 0.42, -0.02, X(i + 1) * 0.3, -0.44, X(i + 1) * 0.04, -0.47); c.fill(); }
  c.fillStyle = 'rgba(255,255,255,0.3)'; c.fillRect(-0.3, -0.2, 0.6, 0.05);
  let g = c.createRadialGradient(0.1, -0.29, 0.02, 0, -0.17, 0.36); g.addColorStop(0, 'rgba(255,250,225,0.6)'); g.addColorStop(0.35, 'rgba(255,250,225,0.05)'); g.addColorStop(0.7, 'rgba(70,40,110,0.12)'); g.addColorStop(1, 'rgba(70,40,110,0.55)'); c.fillStyle = g; c.fillRect(-0.5, -0.5, 1, 1);
  c.restore();
  c.strokeStyle = 'rgba(90,66,60,0.9)'; c.lineWidth = 0.006; for (const s of [-1, -0.35, 0.35, 1]) { c.beginPath(); c.moveTo(s * 0.052, 0.2); c.lineTo(s * 0.042, 0.33); c.stroke(); }
  g = c.createLinearGradient(-0.05, 0, 0.05, 0); g.addColorStop(0, '#6e4630'); g.addColorStop(0.7, '#c98f5c'); g.addColorStop(1, '#a06c44'); c.fillStyle = g; c.beginPath(); c.roundRect(-0.048, 0.33, 0.096, 0.08, 0.014); c.fill(); c.fillStyle = '#7d5038'; c.fillRect(-0.052, 0.326, 0.104, 0.016);
};

export const clouds = world({
  id: 'above-clouds', icon: '☁️', name: { de: 'Über den Wolken', en: 'Above the clouds' },
  light: { ambient: [1.02, 0.99, 0.99], key: [1.0, 0.86, 0.68], dir: [0.8, -0.6], rim: 0.6, wrap: 0.35 },
  layers: {
    *far(c, W, H, k) {
      sky(c, W, H, [[0, '#2f7cd8'], [0.3, '#72b6f0'], [0.55, '#c9e4f6'], [0.7, '#ffe6cf'], [0.8, '#fff0dc'], [1, '#eef0fa']]);
      glow(c, W * 0.88, H * 0.3, k * 0.75, [255, 236, 200], 0.55, 'screen'); glow(c, W * 0.88, H * 0.3, k * 0.15, [255, 254, 244], 1, 'screen');
      yield* field(c, 0, 0, W, H * 0.6, 3, (x, y, o) => { const w = noiseAt(x / k * 0.1, y / k * 0.2, 1), n = noiseAt(x / k * 0.12 + w * 0.12, y / k * 0.5 + w * 0.2, 0); o[0] = o[1] = o[2] = 255; o[3] = smoothstep(0.5, 0.95, n) * 0.6 * smoothstep(H * 0.6, H * 0.3, y); });
    },
    *mid(c, W, H, k, wide) {
      const rand = makeRandom(3);
      const heap = (x, y, s, seed) => {
        const bumps = []; for (let i = 0; i < 11; i++) { const t = i / 10 * 2 - 1, h = (1 - t * t) * rand(0.6, 1.15); bumps.push([x + t * s * 1.5, y - h * s * 0.75, s * rand(0.4, 0.62) * (1 - Math.abs(t) * 0.3)]); if (i % 2) bumps.push([x + t * s * 1.1, y - h * s * 0.2, s * 0.62]); }
        return cumulus(c, bumps, { light: [255, 252, 244], shade: [152, 176, 218], sun: [0.65, -0.65], seed, rough: 1.1, grid: 2.5 });
      };
      yield* heap(W * (wide ? 0.14 : 0.1), H * 0.72, k * 0.25, 0.2); yield* heap(W * (wide ? 0.9 : 0.95), H * 0.76, k * 0.2, 0.7); yield* heap(W * 0.52, H * 0.8, k * 0.13, 0.45);
      const g = c.createLinearGradient(0, H * 0.62, 0, H * 0.86); g.addColorStop(0, 'rgba(250,238,236,0)'); g.addColorStop(1, 'rgba(250,240,240,0.9)'); c.globalCompositeOperation = 'source-atop'; c.fillStyle = g; c.fillRect(0, 0, W, H);
    },
  },
  sprites: [balloon(['#f2545b', '#ffd166']), balloon(['#2ca6a4', '#f7f3e3']), balloon(['#7b5cd6', '#ff9f68'])],
  scene: `vec4 bank(vec2 p, float base, float amp, float speed, float seed, vec3 lit, vec3 dark) {                    // one row of rolling cloud
      vec2 q = vec2(p.x + u_time * speed, seed); float top = base - amp * noiseTex(vec2(q.x * 0.30, seed)).b;
      float n = noiseTex(vec2(q.x, p.y) * 0.62 + vec2(seed, u_time * speed * 0.3)).b - 0.62, d = p.y - top + n * amp * 0.9;
      if (d < 0.0) return vec4(0.0);
      float e = noiseTex(vec2(q.x + 0.035, p.y - 0.035) * 0.62 + vec2(seed, u_time * speed * 0.3)).b - 0.62;
      float l = clamp(1.0 + (n - e) * 3.4 - d * 4.2 + max(0.0, n) * 1.2, 0.0, 1.0), a = smoothstep(0.0, 0.05, d); return vec4(mix(dark, lit, l), 1.0) * a; }
    vec3 scene(vec2 uv, vec4 cst) {
      vec2 p = aspect(uv) + u_shift * vec2(0.5, 0.3); float h = 0.5 * u_res.y / u_unit;
      vec3 c = layer(u_far, at(uv, 0.15) + vec2(0.012 * sin(u_time * 0.03), 0.0)).rgb;
      c = over(bank(p, h * 0.44, 0.10, 0.004, 0.13, vec3(1.0, 0.95, 0.90), vec3(0.78, 0.83, 0.95)), vec4(c, 1.0)).rgb;
      c = over(layer(u_mid, at(uv, 0.4) + vec2(0.008 * sin(u_time * 0.05), 0.0)), vec4(c, 1.0)).rgb;
      c = over(cst, vec4(c, 1.0)).rgb;
      if (u_detail > 0.5) c = over(bank(p, h * 0.66, 0.13, 0.009, 0.52, vec3(1.0, 0.97, 0.94), vec3(0.62, 0.72, 0.91)), vec4(c, 1.0)).rgb;
      return over(bank(p, h * 0.86, 0.15, 0.015, 0.81, vec3(1.0, 0.98, 0.95), vec3(0.58, 0.69, 0.90)), vec4(c, 1.0)).rgb; }`,
  // The person sits in the cloud: it covers the lower edge of the picture and is deeper at the sides.
  front: `vec4 front(vec2 uv, float a) { if (uv.y < 0.55) return vec4(0.0); vec2 p = aspect(uv) + u_shift; float h = 0.5 * u_res.y / u_unit, side = smoothstep(0.1, 0.75, abs(uv.x - 0.5) * 2.0);
      vec4 b = bank(p, h * 1.02 - 0.12 * side, 0.13, 0.026, 0.29, vec3(1.0, 0.99, 0.97), vec3(0.66, 0.76, 0.94));
      float wisp = smoothstep(0.45, 0.9, noiseTex(p * vec2(0.3, 0.7) + vec2(u_time * 0.035, 0.1)).r) * smoothstep(0.70, 1.0, uv.y) * 0.45; return over(b, vec4(wisp)); }`,
  stage: () => ({ act(f, s) {
    const fly = (i, x, y, size, v) => ({ x: ((x * s.w + f.t * v + 0.25) % (s.w + 0.5) + s.w + 0.5) % (s.w + 0.5) - 0.25, y: y * s.h + 0.014 * Math.sin(f.t * 0.45 + i * 2), size, rot: 0.035 * Math.sin(f.t * 0.6 + i), cell: i });
    const up = s.wide ? 0 : -0.08;
    return { actors: [fly(2, 0.7, 0.2 + up, 0.11, 0.004), fly(1, 0.87, 0.4 + up, 0.2, 0.006), fly(0, 0.15, 0.3 + up, 0.36, 0.008)] };
  } }),
});
