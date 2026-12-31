// Exercises every helper that reference.js does not use. Test material, not part of the app.
const base = (id, needs, create) => ({ id: `demo-${id}`, icon: '🧪', category: 'kunst', name: { de: id, en: id }, needs, create });

export const filters = [
  // Big eyes, small twisted mouth.
  base('warp', { face: true, gl: true }, () => ({ draw(f) {
    f.warp(f.faces.flatMap((q) => [
      { ...q.anchor.eyeL, r: q.size * 0.26, scale: 1.6 }, { ...q.anchor.eyeR, r: q.size * 0.26, scale: 1.6 },
      { ...q.anchor.mouth, r: q.size * 0.3, scale: 0.6, twist: 0.5 }, { ...q.anchor.chin, r: q.size * 0.4, dy: q.size * 0.12 }]));
  }, dispose() {} })),
  // The camera picture itself on a deformed face mesh: puffed cheeks.
  base('displace', { face: true, gl: true }, () => ({ draw(f) {
    for (const q of f.faces) f.faceMesh(q, { feather: 0, displace: (i, p) => {
      for (const c of [q.anchor.cheekL, q.anchor.cheekR]) {
        const dx = p.x - c.x, dy = p.y - c.y, k = Math.exp(-(dx * dx + dy * dy) / (q.size * 0.16) ** 2);
        p.x += Math.sign(c.x - q.anchor.noseTip.x) * k * q.size * 0.16; p.y -= k * q.size * 0.03;
      }
    } });
  }, dispose() {} })),
  base('blur', { mask: true, gl: true }, () => ({ draw(f) {
    f.pass('uniform sampler2D u_soft; vec4 effect(vec2 uv) { return vec4(mix(texture(u_soft, uv).rgb, texture(u_frame, uv).rgb, person(uv)), 1.0); }', { u_soft: f.blurred({ radius: 0.05, exclude: 'person' }) });
  }, dispose() {} })),
  // 2D between background and person: runs without WebGL too.
  base('behind', { face: true, mask: true }, () => ({ draw(f) {
    f.behindPerson((c) => { for (const q of f.faces) { const m = q.anchor.center;
      for (let i = 0; i < 12; i++) { c.fillStyle = `hsl(${i * 30},85%,60%)`; c.beginPath(); c.moveTo(m.x, m.y); c.arc(m.x, m.y, q.size * 1.3, i * Math.PI / 6 + f.t, (i + 0.5) * Math.PI / 6 + f.t); c.fill(); } } });
  }, dispose() {} })),
  // Glasses whose temples vanish behind the head, top hat, horns, ear studs, floating shapes.
  base('solids', { face: true, gl: true }, (ctx) => {
    const { geo, gfx } = ctx, star = [], heart = [];
    for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, r = i % 2 ? 0.45 : 1; star.push([r * Math.cos(a), r * Math.sin(a)]); }
    for (let i = 0; i < 40; i++) { const t = i / 40 * Math.PI * 2; heart.push([Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16]); }
    const rim = gfx.geometry(geo.torus(0.15, 0.016)), glass = gfx.geometry(geo.transform(geo.disc(0.145), { rot: [Math.PI / 2, 0, 0] }));
    const bars = gfx.geometry(geo.merge(geo.tube([[-0.06, -0.15, 0.56], [0, -0.17, 0.58], [0.06, -0.15, 0.56]], 0.013),
      ...[-1, 1].map((s) => geo.tube([[s * 0.35, -0.14, 0.54], [s * 0.52, -0.13, 0.4], [s * 0.56, -0.1, 0.0], [s * 0.54, 0.02, -0.12]], 0.014))));
    const hat = gfx.geometry(geo.lathe([[0.0001, -0.55], [0.36, -0.55], [0.37, -0.53], [0.33, 0], [0.34, 0.01], [0.6, 0.03], [0.61, 0.05], [0.5, 0.07], [0.0001, 0.07]], 40));
    const cone = gfx.geometry(geo.cone(0.09, 0.3)), can = gfx.geometry(geo.cylinder(0.4, 0.5, 1)), st = gfx.geometry(geo.extrude(star, 0.5)), he = gfx.geometry(geo.extrude(heart, 0.6));
    return { draw(f) {
      for (const q of f.faces) {
        for (const s of [-1, 1]) f.solid(q, rim, { at: [s * 0.205, -0.13, 0.54], color: [0.1, 0.3, 0.7], gloss: 0.8 });
        f.solid(q, bars, { color: [0.1, 0.3, 0.7], gloss: 0.8 });
        f.solid(q, hat, { at: [0, -0.62, 0.02], rot: [-0.12, 0, 0], color: [0.45, 0.1, 0.3] });
        for (const s of [-1, 1]) f.solid(q, cone, { at: [s * 0.52, -0.35, 0.15], rot: [0, 0, s * 0.9], color: [0.95, 0.9, 0.75] });
        for (const s of [-1, 1]) f.solid(q, glass, { at: [s * 0.205, -0.13, 0.54], color: [0.5, 0.8, 1], alpha: 0.35, gloss: 1 });
      }
      const u = f.unit * 0.07;
      [[st, [1, 0.8, 0.2]], [he, [1, 0.3, 0.45]], [can, [0.3, 0.7, 0.5]]].forEach(([g, color], i) =>
        f.solid(f.worldSpace(f.w * (0.12 + i * 0.13), f.h * 0.86, u, { rot: [0.35, f.t + i, 0], z: f.w }), g, { color, toon: i === 2 }));
    }, dispose() {} };
  }),
];
