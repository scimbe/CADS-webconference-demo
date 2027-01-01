// How the real Caddy delivers the video filters: types, compression, revalidation. Needs Docker, only on request:
//   CADDY_TEST=1 node --test test/caddy-filters.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CADDY_IMAGE, HOST_ARGS } from './helpers/caddy.mjs';
import { ROOT } from './helpers/with-bridge.mjs';

test('static files behind the real Caddy', { skip: !process.env.CADDY_TEST }, async () => {
  const release = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-app-'));
  fs.writeFileSync(path.join(release, 'latest.json'), '{}');
  fs.writeFileSync(path.join(release, 'Familienruf-1.apk'), 'x');
  const name = `wc-caddy-filters-${process.pid}`;
  const mount = (from, to) => ['-v', `${path.join(ROOT, from)}:${to}:ro`];
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, ...HOST_ARGS, '-p', '127.0.0.1::80', ...mount('Caddyfile.selfservice', '/etc/caddy/Caddyfile'),
    ...mount('filters', '/srv/filters'), ...mount('vendor', '/srv/vendor'), '-v', `${release}:/srv/app:ro`, '-e', 'WEBCONFERENCE_BRIDGE_ADDR=127.0.0.1:9', '-e', 'WEBCONFERENCE_EDGE_WS=127.0.0.1:9', CADDY_IMAGE]);
  try {
    const port = execFileSync('docker', ['port', name, '80']).toString().trim().split(':').pop();
    const get = (route, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: route, headers }, (res) => { res.resume(); res.on('end', () => resolve(res)); }).on('error', reject));
    for (let i = 0; i < 50; i++) if (await get('/filters/picker.css').catch(() => null)) break; else await new Promise((r) => setTimeout(r, 100));
    const M = '/vendor/mediapipe/';
    for (const [file, type, gzip] of [['/filters/engine.js', 'text/javascript', true], ['/filters/picker.css', 'text/css', true], [`${M}vision_bundle.mjs`, 'text/javascript', true],
      [`${M}vision_wasm_internal.wasm`, 'application/wasm', true], [`${M}face_landmarker.task`, 'application/octet-stream', false], [`${M}selfie_segmenter.tflite`, 'application/octet-stream', false]]) {
      const r = await get(file, { 'accept-encoding': 'gzip' });
      assert.equal(r.statusCode, 200, file);
      assert.equal(r.headers['content-type']?.split(';')[0], type, file);
      assert.equal(r.headers['content-encoding'] === 'gzip', gzip, `${file} gzip`);
      assert.equal(r.headers['cache-control'], 'no-cache', file);
      assert.equal((await get(file, { 'accept-encoding': 'gzip', 'if-none-match': r.headers.etag })).statusCode, 304, `${file} is not sent twice`);
    }
    for (const [file, status, type] of [['latest.json', 200, 'application/json'], ['Familienruf-1.apk', 200, 'application/vnd.android.package-archive'], ['', 404], ['none.apk', 404]]) {
      const r = await get(`/app/${file}`); // no login, no redirect: the app asks without a cookie
      assert.equal(r.statusCode, status, file);
      if (type) assert.equal(r.headers['content-type'].split(';')[0], type, file);
    }
  } finally {
    execFileSync('docker', ['stop', '-t', '1', name], { stdio: 'ignore' });
    fs.rmSync(release, { recursive: true });
  }
});
