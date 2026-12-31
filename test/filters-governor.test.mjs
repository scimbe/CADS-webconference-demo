import test from 'node:test';
import assert from 'node:assert/strict';
import { Governor, LEVELS } from '../filters/governor.js';

// Runs the governor for `s` seconds. fps(level) is what the device manages, camera what the camera delivers.
function run(g, s, fps, { camera = 30, cost = () => 5, from = 0 } = {}) {
  let t = from;
  const levels = [];
  while (t < from + s * 1000) {
    const f = Math.min(camera, fps(g.level));
    t += 1000 / f;
    g.sample(t, camera / f, cost(g.level));
    levels.push(g.level);
  }
  return { t, levels };
}

test('a fast device stays at the best level', () => {
  const g = new Governor(); run(g, 60, () => 60);
  assert.equal(g.level, 0);
});
test('a weak device steps down until it holds the rate, and does not swing', () => {
  const g = new Governor(), { levels } = run(g, 180, (l) => [12, 17, 27, 30][l], { cost: (l) => [40, 30, 14, 8][l] });
  assert.equal(levels.at(-1), 2);
  const changes = levels.filter((l, i) => i && l !== levels[i - 1]).length;
  assert.ok(changes <= 10, `${changes} changes in 3 minutes`);
});
test('a camera with 15 fps in the dark does not lower the quality', () => {
  const g = new Governor(); run(g, 60, () => 60, { camera: 15 });
  assert.equal(g.level, 0);
});
test('comes back up after a short overload', () => {
  const g = new Governor(), { t } = run(g, 6, () => 10);
  assert.ok(g.level >= 2);
  run(g, 60, () => 30, { from: t });
  assert.equal(g.level, 0);
});
test('a page that slept does not count as slow', () => {
  const g = new Governor(), { t } = run(g, 1, () => 30);
  g.sample(t + 60000, 1, 5);
  assert.equal(g.level, 0);
  assert.equal(LEVELS.length, 4);
});
