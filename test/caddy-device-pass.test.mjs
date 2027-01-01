// Caddyfile.selfservice with the real Caddy, the real bridge and a stand-in for the login gate: who gets through as whom.
// Needs Docker, so it only runs on request:
//   CADDY_TEST=1 node --test test/caddy-device-pass.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CADDY_IMAGE, HOST, HOST_ARGS, listen } from './helpers/caddy.mjs';
import { ROOT, withBridge } from './helpers/with-bridge.mjs';

const OMA = 'oma@x.com';

test('device passes behind the real Caddy', { skip: !process.env.CADDY_TEST }, async () => {
  let checks = 0;
  let hangs = false;
  const gate = http.createServer((req, res) => {
    checks++;
    if (hangs) return; // took the request and never answers
    const who = /gate=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    res.writeHead(who ? 200 : 401, who ? { 'x-gate-email': who } : {}).end();
  });
  const edge = http.createServer((req, res) => res.end(`edge as ${req.headers['x-gate-email']}`));
  const [gatePort, edgePort] = [await listen(gate), await listen(edge)];
  let name;
  try {
    const env = { WEBCONFERENCE_ADMIN_EMAILS: OMA, WEBCONFERENCE_BRIDGE_LISTEN: `${HOST}:0` };
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'wc-caddy-'));
    env.WEBCONFERENCE_DEVICE_PASSES_FILE = path.join(dir, 'passes.json');
    await withBridge(env, async (base) => {
      const config = fs.readFileSync(path.join(ROOT, 'Caddyfile.selfservice'), 'utf8')
        .replace(/(reverse_proxy|forward_auth) https:\/\/bunsenbrenner\.org/g, `$1 http://host.docker.internal:${gatePort}`);
      fs.writeFileSync(path.join(dir, 'Caddyfile'), config);
      name = `wc-caddy-test-${process.pid}`;
      execFileSync('docker', ['run', '-d', '--rm', '--name', name, ...HOST_ARGS, '-p', '127.0.0.1::80', '-v', `${dir}:/etc/caddy:ro`,
        '-e', `WEBCONFERENCE_BRIDGE_ADDR=host.docker.internal:${new URL(base).port}`,
        '-e', `WEBCONFERENCE_EDGE_WS=host.docker.internal:${edgePort}`, CADDY_IMAGE]);
      const port = execFileSync('docker', ['port', name, '80']).toString().trim().split(':').pop();
      // http.request sends the path as it is, fetch would tidy it up
      const call = (route, { body, ...headers } = {}) => new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: route, method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15000), headers: { ...(body && { 'content-type': 'application/json' }), ...headers } }, (res) => {
          let text = '';
          res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on('error', reject);
        req.end(body && JSON.stringify(body));
      });
      for (let i = 0; i < 50; i++) if (await call('/api/whoami').catch(() => null)) break; else await new Promise((r) => setTimeout(r, 100));

      // no login: to the login page, whatever the client claims
      const login = await call(`/api/device/app-login?c=${'a'.repeat(43)}`, { 'x-gate-email': OMA });
      assert.equal(login.status, 302);
      assert.equal(new URL(login.headers.location).searchParams.get('return'), `/api/device/app-login?c=${'a'.repeat(43)}`);
      // logged in: on to the confirmation page
      assert.equal((await call(`/api/device/app-login?c=${'a'.repeat(43)}`, { cookie: `gate=${OMA}` })).headers.location, `/app-login.html?c=${'a'.repeat(43)}`);

      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      assert.equal((await call('/api/device/handover', { body: { challenge }, 'x-gate-email': OMA })).status, 302);
      const { code } = JSON.parse((await call('/api/device/handover', { body: { challenge }, cookie: `gate=${OMA}` })).text);
      const redeemed = await call('/api/device/redeem', { body: { code, verifier } });
      assert.equal(redeemed.status, 200);
      const cookie = redeemed.headers['set-cookie'][0].split(';')[0];

      const before = checks;
      assert.equal(JSON.parse((await call('/api/whoami', { cookie })).text).email, OMA);
      assert.equal(JSON.parse((await call('/api/whoami', { cookie, 'x-gate-email': 'chef@x.com' })).text).email, OMA);
      assert.equal((await call('/ws/channel', { cookie })).text, `edge as ${OMA}`);
      assert.equal(checks, before, 'a valid pass needs no gate');

      for (const route of ['/api/access-requests', '/api/device/list', '/api/call/../access-requests', '/api/call/%2e%2e/access-requests',
        '/api//access-requests', '/login-return']) {
        assert.equal((await call(route, { cookie })).status, 302, route);
      }
      assert.equal((await call('/api/device/revoke', { cookie, body: { id: 'x' } })).status, 302);
      for (const route of ['/internal/device-pass', '/api/play/../../internal/device-pass', '/api/play/..%2f..%2finternal%2fdevice-pass']) {
        const resp = await call(route, { cookie, 'x-forwarded-uri': '/api/call' });
        assert.equal(resp.headers['x-gate-email'], undefined, route);
        assert.notEqual(resp.status, 204, route);
      }
      for (const route of ['/internal/notice/server', '/api/play/../../internal/notice/server', '/api/play/..%2f..%2finternal%2fnotice%2fserver']) {
        assert.ok(!(await call(route, { cookie, body: {} })).text.includes('sent'), route);
      }
      const forged = '__Host-wc_device=falsch';
      assert.equal((await call('/api/whoami', { cookie: forged, 'x-gate-email': OMA })).status, 302);
      // a useless pass must not get in the way of a real login
      assert.equal(JSON.parse((await call('/api/whoami', { cookie: `${forged}; gate=papa@x.com` })).text).email, 'papa@x.com');
      assert.equal((await call('/api/device/redeem', { body: { code, verifier }, 'x-gate-email': OMA })).status, 403);

      const upgrade = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: `/api/ws?email=${OMA}`,
        headers: { cookie, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==' } }, (r) => resolve(r.statusCode))
        .on('upgrade', (r, s) => { s.destroy(); resolve(r.statusCode); }).on('error', reject));
      assert.equal(upgrade, 101);

      // the gate hangs: a browser gets an answer all the same, and a device pass does not notice
      hangs = true;
      const from = Date.now();
      const waiting = ['/api/whoami', '/login-return'].map((route) => call(route, { cookie: `gate=${OMA}` }).then((r) => ({ status: r.status, after: Date.now() - from })));
      assert.equal(JSON.parse((await call('/api/whoami', { cookie })).text).email, OMA);
      assert.ok(Date.now() - from < 5000);
      for (const { status, after } of await Promise.all(waiting)) {
        assert.ok([502, 504].includes(status), String(status));
        assert.ok(after < 12000, `${after} ms`);
      }
    });
  } finally {
    if (name) try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); } catch (_) {}
    for (const s of [gate, edge]) { s.close(); s.closeAllConnections(); }
  }
});
