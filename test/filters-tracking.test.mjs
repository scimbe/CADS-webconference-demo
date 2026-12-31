import test from 'node:test';
import assert from 'node:assert/strict';
import { FaceTracker, BLEND_NAMES } from '../filters/face.js';
import { CANONICAL } from '../filters/face-topology.js';

const W = 640, H = 480, SIZE = 160; // face width in pixels
// A detection of the canonical head, as the model reports it: x and z relative to the width, y to the height, z away.
function detection({ x = 320, y = 240, noise = () => 0, blend = {} } = {}) {
  const points = new Float32Array(478 * 3), b = new Float32Array(52);
  for (let i = 0; i < 478; i++) {
    const c = i < 468 ? i : 168; // iris points are not needed here
    points[i * 3] = (x + CANONICAL[c * 3] * SIZE + noise() * SIZE) / W;
    points[i * 3 + 1] = (y + CANONICAL[c * 3 + 1] * SIZE + noise() * SIZE) / H;
    points[i * 3 + 2] = -CANONICAL[c * 3 + 2] * SIZE / W;
  }
  for (const [k, v] of Object.entries(blend)) b[BLEND_NAMES.indexOf(k)] = v;
  return { points, blend: b, matrix: null };
}
function run(tr, seconds, make, { from = 0, each } = {}) {
  for (let i = 0; i < seconds * 30; i++) {
    const t = from + i / 30, d = make(t);
    if (d) tr.update([].concat(d), t, W, H);
    each?.(tr.frame(t, t, 1 / 30, W), t);
  }
  return from + seconds;
}
const smile = (v) => ({ mouthSmileLeft: v, mouthSmileRight: v });

test('smoothing: noise at rest shrinks, a moving face is followed without visible lag', () => {
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.02; };
  const spread = (list) => { const m = list.reduce((a, b) => a + b) / list.length; return Math.sqrt(list.reduce((s, v) => s + (v - m) ** 2, 0) / list.length); };
  const raw = [], smooth = [];
  run(new FaceTracker(), 4, () => { const d = detection({ noise }); raw.push(d.points[12] * W); return d; }, { each: ([f], t) => { if (t > 1) smooth.push(f.points[12]); } });
  assert.ok(spread(smooth) < spread(raw) * 0.75, `${spread(smooth)} of ${spread(raw)}`);

  const path = (t) => 320 + 80 * Math.sin(t * 2.5);
  let worst = 0;
  run(new FaceTracker(), 4, (t) => detection({ x: path(t) }), { each: ([f], t) => { if (t > 1) worst = Math.max(worst, Math.abs(f.points[12] - (path(t) + CANONICAL[12] * SIZE)) / SIZE); } });
  assert.ok(worst < 0.05, `off by ${worst} face widths`);
});
test('pose: head space comes back where the points are', () => {
  const tr = new FaceTracker(); let face;
  run(tr, 0.5, () => detection({ x: 200 }), { each: ([f]) => { face = f; } });
  assert.ok(Math.abs(face.at(0, 0, 0).x - 200) < 2 && Math.abs(face.at(0, 0, 0).y - 240) < 2);
  assert.ok(Math.abs(face.size - SIZE) < 2);
  assert.ok(Math.max(Math.abs(face.roll), Math.abs(face.yaw), Math.abs(face.pitch)) < 0.02);
});
test('triggers: one justOn per expression, hysteresis in between, heldFor counts', () => {
  const tr = new FaceTracker(), on = [], off = []; let held = 0, active = [];
  const level = (t) => (t < 1 ? 0 : t < 2 ? 0.6 : t < 3 ? 0.33 : t < 4 ? 0 : 0.6); // 0.33 lies between the two thresholds
  run(tr, 5, (t) => detection({ blend: smile(level(t)) }), { each: ([f], t) => {
    const g = f.trigger.smile;
    if (g.justOn) on.push(t); if (g.justOff) off.push(t);
    if (t > 2.5 && t < 2.6) active.push(g.active);
    held = Math.max(held, g.heldFor);
  } });
  assert.deepEqual(on.map(Math.round), [1, 4]);
  assert.deepEqual(off.map(Math.round), [3]);
  assert.ok(active.length && active.every(Boolean), 'stays on between the thresholds');
  assert.ok(held > 1.8 && held < 2.1, `held for ${held}`);
});
test("a person's own neutral face counts as neutral", () => {
  let fired = false;
  run(new FaceTracker(), 3, () => detection({ blend: smile(0.25) }), { each: ([f]) => { fired ||= f.trigger.smile.active; } });
  assert.equal(fired, false);
});
test('a face keeps its identity through short gaps, fades when lost, and two faces keep their slots', () => {
  const tr = new FaceTracker(); let id, seen;
  const keep = { each: (faces) => { seen = faces.map((f) => ({ id: f.id, slot: f.slot, presence: f.presence, x: f.points[12] })); } };
  let t = run(tr, 1, () => detection(), keep); id = seen[0].id;
  t = run(tr, 0.2, () => null, { from: t, ...keep });
  assert.equal(seen[0].presence, 1);
  t = run(tr, 0.2, () => detection(), { from: t, ...keep });
  assert.equal(seen[0].id, id);
  t = run(tr, 1, () => null, { from: t, ...keep });
  assert.equal(seen.length, 0);
  t = run(tr, 1, () => [detection({ x: 160 }), detection({ x: 480 })], { from: t, ...keep });
  assert.equal(seen.length, 2); const before = seen;
  assert.notEqual(before[0].id, id);
  run(tr, 1, () => [detection({ x: 480 }), detection({ x: 160 })], { from: t, ...keep }); // the model swaps their order
  assert.deepEqual(seen.map((f) => [f.id, f.slot]), before.map((f) => [f.id, f.slot]));
  assert.ok(Math.abs(seen[0].x - before[0].x) < 2);
});
