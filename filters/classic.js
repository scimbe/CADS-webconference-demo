// The nine original stickers, drawn as before but on the new tracker: they follow the head's position, size and tilt,
// for two faces. A group file that defines the same id replaces the drawing here (see registry.js).

function drawEar(ctx, x, y, w, h, tiltDeg) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((tiltDeg * Math.PI) / 180);
  ctx.fillStyle = '#f4d7e3';
  ctx.beginPath();
  ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffb6cf';
  ctx.beginPath();
  ctx.ellipse(0, h * 0.05, w * 0.28, h * 0.32, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function drawSparkle(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(255, 221, 100, 0.9)';
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(r * 0.15, -r * 0.15, r, 0);
    ctx.quadraticCurveTo(r * 0.15, r * 0.15, 0, r);
    ctx.quadraticCurveTo(-r * 0.15, r * 0.15, -r, 0);
    ctx.quadraticCurveTo(-r * 0.15, -r * 0.15, 0, -r);
  }
  ctx.fill();
  ctx.restore();
}
// Live-requested: generic crown shape (a jagged band + round jewels), not
// modeled on any specific franchise's design -- same "geometric shape, not
// a raster likeness" approach as drawEar/drawSparkle above.
function drawCrown(ctx, x, y, w, h, fillColor, jewelColor) {
  ctx.save();
  ctx.translate(x - w / 2, y - h);
  ctx.fillStyle = fillColor;
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(0, h * 0.35);
  ctx.lineTo(w * 0.17, h * 0.7);
  ctx.lineTo(w * 0.33, h * 0.1);
  ctx.lineTo(w * 0.5, h * 0.55);
  ctx.lineTo(w * 0.67, h * 0.1);
  ctx.lineTo(w * 0.83, h * 0.7);
  ctx.lineTo(w, h * 0.35);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = jewelColor;
  for (const fx of [0.17, 0.5, 0.83]) {
    ctx.beginPath();
    ctx.arc(w * fx, h * 0.62, w * 0.045, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
// Six-armed ice-crystal shape -- deliberately not a snowflake emoji glyph or
// any specific character's iconography, just a generic winter/ice motif.
function drawSnowflake(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = 'rgba(210, 240, 255, 0.95)';
  ctx.lineWidth = Math.max(1.5, r * 0.12);
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(0, -r * 0.55);
    ctx.lineTo(-r * 0.22, -r * 0.75);
    ctx.moveTo(0, -r * 0.55);
    ctx.lineTo(r * 0.22, -r * 0.75);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}
// A single braided plait draped over one shoulder -- alternating offset
// segments (a common procedural-braid technique: tapering ellipses that
// zig-zag left/right, each with a faint diagonal cross-line to read as
// "woven" rather than a solid rope) plus a tie band near the top and a
// small tuft at the tip. Live-requested (2026-08-16, reference: a generic
// long-braid hairstyle photo) -- same "geometric shape anchored to real
// landmarks, not a raster likeness of any specific character" approach as
// drawCrown/drawSnowflake above; hair/tie colors are plain generic tones,
// not modeled on any particular franchise's palette.
function drawBraid(ctx, x, y, length, width, tiltDeg, hairColor, tieColor) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((tiltDeg * Math.PI) / 180);
  const segments = 9;
  const segH = length / segments;
  for (let i = 0; i < segments; i++) {
    const t = i / segments;
    const segY = i * segH;
    const segW = width * (1 - t * 0.6); // taper toward the tip
    const offsetX = (i % 2 === 0 ? -1 : 1) * segW * 0.22; // alternating weave
    ctx.fillStyle = hairColor;
    ctx.beginPath();
    ctx.ellipse(offsetX, segY + segH / 2, segW / 2, segH * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.14)';
    ctx.lineWidth = Math.max(1, segW * 0.08);
    ctx.beginPath();
    ctx.moveTo(offsetX - segW * 0.38, segY + segH * 0.18);
    ctx.lineTo(offsetX + segW * 0.38, segY + segH * 0.82);
    ctx.stroke();
  }
  ctx.fillStyle = tieColor;
  ctx.beginPath();
  ctx.ellipse(0, width * 0.18, width * 0.4, width * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = hairColor;
  ctx.beginPath();
  ctx.ellipse(0, length, width * 0.16, width * 0.26, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function drawClassic(ctx, face, style) {
  // The drawings expect an upright face box, so work in a frame that is turned with the head.
  const s = face.size, c = face.anchor.center, cos = Math.cos(face.roll), sin = Math.sin(face.roll);
  const turn = (p) => ({ x: (p.x - c.x) * cos + (p.y - c.y) * sin, y: -(p.x - c.x) * sin + (p.y - c.y) * cos });
  const leftEye = turn(face.anchor.eyeL), rightEye = turn(face.anchor.eyeR), noseTip = turn(face.anchor.noseTip);
  const mid = turn(face.at(0, 0.02, 0.1));
  const box = { x: mid.x - s * 0.5, y: mid.y - s * 0.6, width: s, height: s * 1.2, top: mid.y - s * 0.6 };
  const eyeSpan = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y) || s * 0.4;
  ctx.translate(c.x, c.y);
  ctx.rotate(face.roll);
  if (style === 'bunny') {
    const earWidth = eyeSpan * 0.55;
    const earHeight = box.height * 0.85;
    const earY = box.top - earHeight * 0.6;
    drawEar(ctx, leftEye.x - eyeSpan * 0.35, earY, earWidth, earHeight, -12);
    drawEar(ctx, rightEye.x + eyeSpan * 0.35, earY, earWidth, earHeight, 12);
    ctx.fillStyle = '#ff8fb3';
    ctx.beginPath();
    ctx.ellipse(noseTip.x, noseTip.y, eyeSpan * 0.12, eyeSpan * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    for (const side of [-1, 1]) {
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(noseTip.x + side * eyeSpan * 0.15, noseTip.y + i * 6);
        ctx.lineTo(noseTip.x + side * eyeSpan * 0.65, noseTip.y + i * 11);
        ctx.stroke();
      }
    }
  } else if (style === 'sparkle') {
    ctx.strokeStyle = 'rgba(255, 210, 80, 0.85)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(box.x + box.width / 2, box.y + box.height / 2, box.width * 0.62, box.height * 0.7, 0, 0, Math.PI * 2);
    ctx.stroke();
    const spots = [
      { x: box.x - box.width * 0.15, y: box.y + box.height * 0.1 },
      { x: box.x + box.width * 1.1, y: box.y + box.height * 0.2 },
      { x: box.x + box.width * 0.18, y: box.y - box.height * 0.18 },
      { x: box.x + box.width * 0.82, y: box.y - box.height * 0.12 },
    ];
    for (const s of spots) drawSparkle(ctx, s.x, s.y, eyeSpan * 0.2);
  } else if (style === 'princess') {
    const crownWidth = eyeSpan * 1.8;
    const crownHeight = box.height * 0.32;
    drawCrown(ctx, box.x + box.width / 2, box.top + crownHeight * 0.15, crownWidth, crownHeight, '#f6c453', '#ff6fa5');
  } else if (style === 'ice-princess') {
    // Generalized winter/ice theme -- icy palette + snowflake motif, not
    // any specific character's braid, dress, or color design.
    const crownWidth = eyeSpan * 1.7;
    const crownHeight = box.height * 0.3;
    drawCrown(ctx, box.x + box.width / 2, box.top + crownHeight * 0.15, crownWidth, crownHeight, '#cdeeff', '#8fd8ff');
    drawSnowflake(ctx, box.x - box.width * 0.08, box.y + box.height * 0.15, eyeSpan * 0.28);
    drawSnowflake(ctx, box.x + box.width * 1.08, box.y + box.height * 0.25, eyeSpan * 0.22);
  } else if (style === 'snowman') {
    // Generic snowman face: coal eyes + a carrot nose + a simple hat brim --
    // not modeled on any specific character's proportions or body.
    ctx.fillStyle = '#1c2733';
    ctx.beginPath();
    ctx.arc(leftEye.x, leftEye.y, eyeSpan * 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(rightEye.x, rightEye.y, eyeSpan * 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ff8a3d';
    ctx.beginPath();
    ctx.moveTo(noseTip.x, noseTip.y - eyeSpan * 0.06);
    ctx.lineTo(noseTip.x + eyeSpan * 0.32, noseTip.y);
    ctx.lineTo(noseTip.x, noseTip.y + eyeSpan * 0.06);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#22262b';
    ctx.beginPath();
    ctx.ellipse(box.x + box.width / 2, box.top - box.height * 0.02, box.width * 0.42, box.height * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(box.x + box.width * 0.28, box.top - box.height * 0.24, box.width * 0.44, box.height * 0.24);
  } else if (style === 'mouse-ears') {
    // A generic small animal's round ears (gray fur, pink inner ear) --
    // same construction as the existing bunny filter's own ears, deliberately
    // NOT a solid-black silhouette or any specific character's bow/color.
    const earR = eyeSpan * 0.42;
    const earY = box.top - box.height * 0.12;
    for (const side of [-1, 1]) {
      const ex = box.x + box.width / 2 + side * eyeSpan * 0.7;
      ctx.fillStyle = '#8c92a6';
      ctx.beginPath();
      ctx.arc(ex, earY, earR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f3b8c9';
      ctx.beginPath();
      ctx.arc(ex, earY, earR * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#6b7182';
    ctx.beginPath();
    ctx.ellipse(noseTip.x, noseTip.y, eyeSpan * 0.06, eyeSpan * 0.045, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'pup') {
    const earWidth = eyeSpan * 0.5;
    const earHeight = box.height * 0.55;
    const earY = box.top + earHeight * 0.15;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(box.x + box.width / 2 + side * eyeSpan * 0.85, earY);
      ctx.rotate((side * 18 * Math.PI) / 180);
      ctx.fillStyle = '#a9754f';
      ctx.beginPath();
      ctx.ellipse(0, 0, earWidth / 2, earHeight / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#7a5439';
      ctx.beginPath();
      ctx.ellipse(0, earHeight * 0.08, earWidth * 0.32, earHeight * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = '#2b2420';
    ctx.beginPath();
    ctx.ellipse(noseTip.x, noseTip.y, eyeSpan * 0.11, eyeSpan * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#2b2420';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(noseTip.x, noseTip.y + eyeSpan * 0.06);
    ctx.lineTo(noseTip.x, noseTip.y + eyeSpan * 0.18);
    ctx.stroke();
    ctx.fillStyle = '#ff8fa3';
    ctx.beginPath();
    ctx.ellipse(noseTip.x, noseTip.y + eyeSpan * 0.32, eyeSpan * 0.09, eyeSpan * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === 'braid') {
    // Generic single braid draped over one shoulder -- see drawBraid's own
    // header comment for the "not any specific character's design" note.
    const braidWidth = eyeSpan * 0.5;
    const braidLength = box.height * 1.5;
    const anchorX = box.x + box.width * 0.78;
    const anchorY = box.top + box.height * 0.72;
    drawBraid(ctx, anchorX, anchorY, braidLength, braidWidth, 6, '#f2d98a', '#e8a6c1');
  } else if (style === 'ladybug') {
    // Generic "ladybug" costume face paint: a red domino mask across the
    // eyes, black polka dots on both cheeks, and a pair of small bobbing
    // antennae -- a widely-recognized generic costume motif (red + black
    // spots + antennae), not modeled on any specific character's face
    // paint, hairstyle, or color design.
    const maskW = eyeSpan * 1.9;
    const maskH = box.height * 0.24;
    ctx.fillStyle = 'rgba(196, 30, 40, 0.88)';
    ctx.beginPath();
    ctx.ellipse((leftEye.x + rightEye.x) / 2, (leftEye.y + rightEye.y) / 2, maskW / 2, maskH / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = Math.max(2, eyeSpan * 0.05);
    ctx.stroke();
    const dotR = eyeSpan * 0.09;
    ctx.fillStyle = '#1a1a1a';
    const cheekDots = [
      { x: box.x + box.width * 0.14, y: box.y + box.height * 0.62 },
      { x: box.x + box.width * 0.22, y: box.y + box.height * 0.78 },
      { x: box.x + box.width * 0.86, y: box.y + box.height * 0.62 },
      { x: box.x + box.width * 0.78, y: box.y + box.height * 0.78 },
    ];
    for (const d of cheekDots) {
      ctx.beginPath();
      ctx.arc(d.x, d.y, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = Math.max(2, eyeSpan * 0.06);
    ctx.lineCap = 'round';
    const antBaseY = box.top + box.height * 0.08;
    for (const side of [-1, 1]) {
      const bx = box.x + box.width / 2 + side * eyeSpan * 0.35;
      const tipX = bx + side * eyeSpan * 0.22;
      const tipY = antBaseY - box.height * 0.32;
      ctx.beginPath();
      ctx.moveTo(bx, antBaseY);
      ctx.quadraticCurveTo(bx + side * eyeSpan * 0.15, antBaseY - box.height * 0.18, tipX, tipY);
      ctx.stroke();
      ctx.fillStyle = 'rgba(196, 30, 40, 0.95)';
      ctx.beginPath();
      ctx.arc(tipX, tipY, eyeSpan * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

const STYLES = [
  ['bunny', '\u{1F430}', 'Hasenohren', 'Bunny ears', 'tiere'],
  ['sparkle', '\u2728', 'Glitzer', 'Sparkle', 'kunst'],
  ['princess', '\u{1F478}', 'Prinzessin', 'Princess', 'mimik'],
  ['ice-princess', '\u2744\uFE0F', 'Eisprinzessin', 'Ice princess', 'mimik'],
  ['snowman', '\u26C4', 'Schneemann', 'Snowman', 'mimik'],
  ['mouse-ears', '\u{1F42D}', 'Mausohren', 'Mouse ears', 'tiere'],
  ['pup', '\u{1F436}', 'Hund', 'Puppy', 'tiere'],
  ['braid', '\u{1FAA2}', 'Zopf', 'Braid', 'mimik'],
  ['ladybug', '\u{1F41E}', 'Marienk\u00E4fer', 'Ladybug', 'tiere'],
];

export const filters = STYLES.map(([id, icon, de, en, category]) => ({
  id, icon, category, name: { de, en }, needs: { face: true },
  create: () => ({
    draw(f) {
      for (const face of f.faces) {
        const ctx = f.ctx;
        ctx.save();
        ctx.globalAlpha = face.presence;
        drawClassic(ctx, face, id);
        ctx.restore();
      }
    },
    dispose() {},
  }),
}));
