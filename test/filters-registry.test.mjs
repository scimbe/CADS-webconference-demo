import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, checkFilter, getFilter, listFilters, problems } from '../filters/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const all = listFilters();

test('every definition is accepted, and there are at least 20', () => {
  assert.deepEqual(problems, []);
  assert.ok(all.length >= 20, `${all.length} filters`);
});
test('ids, names and icons are unique, names fit under an icon', () => {
  for (const of of [(f) => f.id, (f) => f.name.de, (f) => f.name.en, (f) => f.icon]) {
    const seen = all.map(of);
    assert.deepEqual(seen.filter((v, i) => seen.indexOf(v) !== i), []);
  }
  for (const f of all) for (const n of [f.name.de, f.name.en]) assert.ok(n.length <= 20, n);
});
test('the nine old ids still exist and run without WebGL', () => {
  for (const id of ['bunny', 'sparkle', 'princess', 'ice-princess', 'snowman', 'mouse-ears', 'pup', 'braid', 'ladybug']) {
    assert.ok(getFilter(id), id);
    assert.ok(!getFilter(id).needs.gl, `${id} must not demand WebGL`);
  }
});
test('every category has filters; examples and demos are not offered', () => {
  for (const c of CATEGORIES) assert.ok(all.some((f) => f.category === c.id), c.id);
  assert.deepEqual(all.filter((f) => /^(ref|demo)-/.test(f.id)), []);
});
test('checkFilter names what is wrong', () => {
  const good = { id: 'x', name: { de: 'X', en: 'X' }, icon: 'x', category: 'tiere', needs: { face: true }, create() {} };
  assert.equal(checkFilter(good), null);
  for (const bad of [{ id: 'X Y' }, { name: { de: 'X' } }, { icon: '' }, { category: 'y' }, { needs: { sound: true } }, { create: null }]) assert.ok(checkFilter({ ...good, ...bad }), JSON.stringify(bad));
});
test('delivery: every file the filters import exists, and the image copies all of it', () => {
  const docker = read('Caddy.Dockerfile'), seen = new Set();
  const visit = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    if (!f.startsWith('filters/')) return;
    for (const m of read(f).matchAll(/(?:from\s*|import\(\s*|new URL\(\s*)['"](\.{1,2}\/[^'"]*[a-z])['"]/g)) visit(path.posix.join(path.posix.dirname(f), m[1]));
  };
  for (const f of ['filters/picker.js', 'filters/picker.css', 'filters/registry.js', 'filters/engine.js', 'filters/vision-worker.js']) visit(f);
  for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'face_landmarker.task', 'selfie_segmenter.tflite']) visit(`vendor/mediapipe/${f}`);
  for (const f of seen) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} is missing`);
  assert.ok(seen.size > 40, `${seen.size} files`);
  for (const dir of ['filters', 'vendor']) assert.match(docker, new RegExp(`^COPY ${dir} /srv/${dir}$`, 'm'));
});
test('vendored files are the ones named in their README', async () => {
  const { createHash } = await import('node:crypto');
  const rows = [...read('vendor/mediapipe/README.md').matchAll(/^\| `([^`]+)` \|.*`([0-9a-f]{64})` \|$/gm)];
  assert.equal(rows.length, 5);
  for (const [, file, sha] of rows) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'vendor/mediapipe', file))).digest('hex'), sha, file);
});
