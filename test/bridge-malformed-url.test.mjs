// node --test test/*.test.mjs -- CADS-webconference-demo#161: a request target the WHATWG URL parser rejects
// (here a scheme-relative target with an invalid host) must answer 400 / drop the socket, never kill the bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { withBridge } from './helpers/with-bridge.mjs';

function raw(port, text) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    let out = '';
    s.on('data', (d) => { out += d; });
    s.on('close', () => resolve(out));
    s.on('error', () => resolve(out));
    setTimeout(() => { s.destroy(); }, 3000);
  });
}

test('a malformed request target is answered with 400 and the bridge stays up', async () => {
  await withBridge({}, async (base) => {
    const port = new URL(base).port;
    const res = await raw(port, 'GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    assert.match(res, /^HTTP\/1\.1 400/);
    const ok = await fetch(`${base}/api/media-fallback`);
    assert.equal(ok.status, 200, 'bridge still serves after the malformed request');
  });
});

test('a malformed target on a WebSocket upgrade drops the socket and the bridge stays up', async () => {
  await withBridge({}, async (base) => {
    const port = new URL(base).port;
    await raw(port, 'GET //[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    const ok = await fetch(`${base}/api/media-fallback`);
    assert.equal(ok.status, 200, 'bridge still serves after the malformed upgrade');
  });
});
