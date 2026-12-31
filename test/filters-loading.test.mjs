import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { download } from '../filters/vision.js';
import { guess } from '../filters/order.js';

// A server that sends one byte every `gap` ms, `count` times, and then ends or falls silent.
const serve = (gap, count, end = true) => async (url, { signal }) => ({ ok: true, body: new ReadableStream({
  async start(c) {
    signal.addEventListener('abort', () => { try { c.error(signal.reason); } catch { /* already closed */ } });
    for (let i = 0; i < count; i++) { await new Promise((r) => setTimeout(r, gap)); if (signal.aborted) return; c.enqueue(new Uint8Array([i])); }
    if (end) c.close();
  },
}) });
const withFetch = async (fake, run) => { const real = globalThis.fetch; globalThis.fetch = fake; try { return await run(); } finally { globalThis.fetch = real; } };

test('a slow download may take far longer than the time limit as long as bytes arrive', async () => {
  const bytes = await withFetch(serve(30, 12), () => download('x', { stallMs: 150 }));
  assert.deepEqual([...bytes], [...Array(12).keys()]);
});
test('a download that falls silent fails, and hanging up ends it', async () => {
  await assert.rejects(withFetch(serve(5, 2, false), () => download('x', { stallMs: 80 })), /stalled/);
  const stop = new AbortController(); setTimeout(() => stop.abort(new Error('vision closed')), 30);
  await assert.rejects(withFetch(serve(5, 2, false), () => download('x', { signal: stop.signal, stallMs: 5000 })), /vision closed/);
});
test('order of two heads without colours: the lower chin wins over a moderately larger head', () => {
  const head = (y, size) => ({ size, at: (_, v) => ({ x: 0, y: y + v * size }) });
  assert.ok(guess(head(264, 134), head(216, 173)) > 0, 'child in front of a parent');
  assert.ok(guess(head(200, 170), head(200, 120)) > 0, 'same height: the larger one');
});
// The hand-over itself needs the built pkg/ folder and two parties (test/e2e/fallback.spec.mjs). This only guards the line.
test('falling back to the direct channel ends a running filter before the tracks are released', () => {
  const src = fs.readFileSync(new URL('../call-webrtc.js', import.meta.url), 'utf8');
  const stop = src.indexOf('stopVideoFilterCompositor();'), release = src.indexOf('if (capturedMedia) capturedMedia.stream.getTracks()');
  assert.ok(stop > src.indexOf('function attemptChannelFallback') && stop < release);
});
