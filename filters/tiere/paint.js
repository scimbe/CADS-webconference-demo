// Textures for the animal filters: fur atlases for shapes.surface(), painted coats for the face mesh, small sprites.
const TAU = Math.PI * 2;
export const css = ([r, g, b], a = 1) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
export const mixRgb = (a, b, t) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t);

export const ROWS = 8;
// Shell rows for full detail and for weaker phones. Both reach the same fur length.
export const FULL = [0, 1, 2, 3, 4, 5, 6, 7], LITE = [0, 3, 5, 7];

// One row per shell. paint(c, w, h) colours the coat; bald(c, w, h) marks (any opaque colour) where no hair grows.
export function furAtlas(ctx, { w = 256, h = 128, paint, bald = null, spacing = 4.6, contrast = 1 }) {
  const { rand } = ctx, n = Math.round(w * h / (spacing * spacing)), hair = [];
  for (let i = 0; i < n; i++) hair.push([rand(w), rand(h), rand(0.75, 1.25), rand()]);
  const row = ctx.canvas(w, h), c = row.getContext('2d');
  const coat = ctx.canvas(w, h, paint), skin = bald && ctx.canvas(w, h, bald);
  return ctx.canvas(w, h * ROWS, (out) => {
    for (let j = 0; j < ROWS; j++) {
      const t = j / (ROWS - 1);
      c.globalCompositeOperation = 'copy'; c.drawImage(coat, 0, 0);
      c.globalCompositeOperation = 'source-atop';
      for (const light of [0, 1]) { // single hairs differ a little
        c.fillStyle = light ? `rgba(255,255,255,${0.2 * contrast})` : `rgba(40,20,20,${0.16 * contrast})`;
        c.beginPath();
        for (const [x, y, s, q] of hair) if (light ? q > 0.7 : q < 0.3) c.rect(x - 1.5 * s, y - 2.5 * s, 3 * s, 5 * s);
        c.fill();
      }
      c.fillStyle = `rgba(30,12,16,${0.42 * contrast * (1 - t) ** 1.6})`; // dark between the roots
      c.fillRect(0, 0, w, h);
      if (j) {
        c.globalCompositeOperation = 'destination-in';
        c.fillStyle = '#000'; c.beginPath();
        const r = spacing * (0.72 - 0.44 * t);
        for (const [x, y, s, q] of hair) if (q > t * 0.35) { c.moveTo(x + r * s, y); c.ellipse(x, y, r * s, r * s * 1.5, 0, 0, TAU); }
        c.fill();
        if (skin) { c.globalCompositeOperation = 'destination-out'; c.drawImage(skin, 0, 0); }
      } else if (skin) {
        c.globalCompositeOperation = 'source-atop'; c.drawImage(skin, 0, 0);
      }
      out.drawImage(row, 0, j * h);
    }
  });
}

// Furry paint on the face. field(x, y, side) -> [r, g, b, a] in 0..1, x = distance from the middle line, y down, both in
// texture units (eyes 0.15, 0.375; nose tip 0, 0.52; mouth 0, 0.69; brows y 0.28; edge of the face about 0.49).
export function coat(ctx, field, { size = 512, hairs = 5200, length = 0.03, extra = null } = {}) {
  const S = 72, small = ctx.canvas(S, S, (c) => {
    const img = c.createImageData(S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, q = field(Math.abs(u - 0.5), v, u < 0.5 ? -1 : 1), k = (y * S + x) * 4;
      img.data[k] = q[0] * 255; img.data[k + 1] = q[1] * 255; img.data[k + 2] = q[2] * 255; img.data[k + 3] = q[3] * fade(u, v) * 215;
    }
    c.putImageData(img, 0, 0);
  });
  return ctx.faceCanvas(size, (c, uv) => {
    c.imageSmoothingQuality = 'high';
    c.drawImage(small, 0, 0, size, size);
    c.lineCap = 'round';
    for (let i = 0; i < hairs; i++) {
      const x = ctx.rand(), y = ctx.rand(0.1, 0.96), q = field(Math.abs(x - 0.5), y, x < 0.5 ? -1 : 1), a = q[3] * fade(x, y);
      if (ctx.rand() > a * 1.3) continue;
      const g = ctx.rand(-0.13, 0.13), rgb = q.map((v) => Math.max(0, Math.min(1, v + g)));
      const way = Math.atan2(y - 0.46, (x - 0.5) * 1.1) + ctx.rand(-0.25, 0.25), l = size * length * ctx.rand(0.6, 1.3);
      c.strokeStyle = css(rgb, 0.35 + 0.5 * a); c.lineWidth = size * ctx.rand(0.0025, 0.0055);
      const px = x * size, py = y * size, dx = Math.cos(way) * l, dy = Math.sin(way) * l + l * 0.25;
      c.beginPath(); c.moveTo(px, py); c.quadraticCurveTo(px + dx * 0.5, py + dy * 0.35, px + dx, py + dy); c.stroke();
    }
    extra?.(c, uv, size);
    // The lips stay as they are, with a soft edge: painted lips look like a mask.
    c.globalCompositeOperation = 'destination-out'; c.strokeStyle = c.fillStyle = '#000'; c.lineJoin = 'round';
    uv.path(ctx.loops.lipsOuter); c.fill();
    for (const [w, a] of [[0.03, 0.3], [0.018, 0.4], [0.008, 0.6]]) { c.globalAlpha = a; c.lineWidth = size * w; c.stroke(); }
  });
}
// Soft end before the edge of the face mesh, so that no line shows.
const fade = (x, y) => { const d = ((x - 0.5) / 0.49) ** 2 + ((y - 0.53) / 0.43) ** 2, t = Math.max(0, Math.min(1, (d - 0.62) / 0.36)); return 1 - t * t * (3 - 2 * t); };

export const blob = (c, x, y, rx, ry, rgb, a, core = 0) => {
  c.save(); c.translate(x, y); c.scale(rx, ry);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, css(rgb, a)); if (core) g.addColorStop(core, css(rgb, a)); g.addColorStop(1, css(rgb, 0));
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, 1, 0, TAU); c.fill(); c.restore();
};

// Light flare for glints.
export const flare = (ctx, rgb = [1, 1, 1], size = 96) => ctx.canvas(size, size, (c) => {
  const m = size / 2;
  blob(c, m, m, m * 0.7, m * 0.7, rgb, 0.45);
  for (const [w, h] of [[m, m * 0.07], [m * 0.07, m]]) blob(c, m, m, w, h, [1, 1, 1], 0.95, 0.12);
  blob(c, m, m, m * 0.2, m * 0.2, [1, 1, 1], 1, 0.3);
});

export const flake = (ctx, size = 64) => ctx.canvas(size, size, (c) => {
  const r = size * 0.42;
  c.translate(size / 2, size / 2); c.strokeStyle = '#fff'; c.lineCap = 'round'; c.lineWidth = size * 0.055;
  c.beginPath();
  for (let i = 0; i < 6; i++) {
    c.moveTo(0, 0); c.lineTo(0, -r);
    for (const [y, l] of [[0.45, 0.24], [0.72, 0.2]]) { c.moveTo(-r * l, -r * (y + l)); c.lineTo(0, -r * y); c.lineTo(r * l, -r * (y + l)); }
    c.rotate(Math.PI / 3);
  }
  c.stroke();
});
