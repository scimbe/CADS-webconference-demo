// What Caddyfile.selfservice tells the bridge, the login gate and the edge about where a request came from. The real Caddy,
// stand-ins for the three others. Needs Docker Desktop or OrbStack, only on request:
//   CADDY_TEST=1 node --test test/caddy-proxy-secret.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const SECRET = 'a "strange" {secret}';

for (const secret of [SECRET, '']) test(`proxy secret ${secret ? 'set' : 'empty'}`, { skip: !process.env.CADDY_TEST }, async () => {
  const seen = [];
  const stand = (who, answer = {}) => http.createServer((req, res) => {
    seen.push({ who, url: req.url, secret: req.headers['x-proxy-secret'], email: req.headers['x-gate-email'] });
    res.writeHead(200, answer).end(who);
  }).on('upgrade', (req, socket) => {
    seen.push({ who, url: req.url, secret: req.headers['x-proxy-secret'], email: req.headers['x-gate-email'] });
    socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  const servers = [stand('bridge'), stand('gate', { 'x-gate-email': 'papa@x.com' }), stand('edge')];
  const [bridge, gate, edge] = await Promise.all(servers.map(listen));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-caddy-'));
  const name = `wc-caddy-secret-${process.pid}`;
  try {
    fs.writeFileSync(path.join(dir, 'Caddyfile'), fs.readFileSync(path.join(ROOT, 'Caddyfile.selfservice'), 'utf8')
      .replace(/(reverse_proxy|forward_auth) https:\/\/bunsenbrenner\.org/g, `$1 http://host.docker.internal:${gate}`));
    execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-p', '127.0.0.1::80', '-v', `${dir}:/etc/caddy:ro`, '-e', `WEBCONFERENCE_PROXY_SECRET=${secret}`,
      '-e', `WEBCONFERENCE_BRIDGE_ADDR=host.docker.internal:${bridge}`, '-e', `WEBCONFERENCE_EDGE_WS=host.docker.internal:${edge}`, 'caddy:2']);
    const port = execFileSync('docker', ['port', name, '80']).toString().trim().split(':').pop();
    const forged = { 'x-proxy-secret': 'forged', 'x-gate-email': 'chef@x.com' };
    const call = (route, { method = 'GET', ...headers } = {}) => new Promise((resolve, reject) => http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...forged, ...headers } },
      (res) => { res.resume(); res.on('end', () => resolve(res)); }).on('upgrade', (res, s) => { s.destroy(); resolve(res); }).on('error', reject).end());
    for (let i = 0; i < 50; i++) if (await call('/').catch(() => null)) break; else await new Promise((r) => setTimeout(r, 100));

    assert.equal((await call('/')).headers['strict-transport-security'], 'max-age=31536000');
    const socket = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==' };
    // route, who may be named to the bridge, headers
    for (const [route, email, headers] of [['/api/whoami', 'papa@x.com'], ['/api/ws', 'papa@x.com', socket], ['/api/whoami', 'papa@x.com', { cookie: '__Host-wc_device=x' }],
      ['/api/device/redeem', undefined, { method: 'POST' }], ['/api/access-requests', undefined, { method: 'POST' }], ['/api/play/ice', undefined]]) {
      seen.length = 0;
      await call(route, headers);
      const atBridge = seen.filter((r) => r.who === 'bridge');
      assert.equal(atBridge.at(-1)?.url, route);
      assert.equal(atBridge.at(-1).email, email, route);
      if (headers?.cookie) assert.equal(atBridge[0].url, '/internal/device-pass');
      for (const r of atBridge) assert.equal(r.secret, secret, `${route} ${r.url}`);
      for (const r of seen) if (r.who !== 'bridge') assert.equal(r.secret, undefined, `${route} to the ${r.who}`);
    }
    seen.length = 0;
    await call('/ws/channel', socket);
    assert.equal(seen.at(-1).who, 'edge');
    for (const r of seen) assert.equal(r.secret, undefined, 'the edge and the gate never see it');

    // the bridge is down: Caddy logs the failed request, but not the secret
    servers[0].close(); servers[0].closeAllConnections();
    assert.equal((await call('/api/play/ice')).statusCode, 502);
    if (secret) assert.ok(!execFileSync('sh', ['-c', `docker logs ${name} 2>&1`]).toString().includes('strange'));
  } finally {
    try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); } catch (_) {}
    for (const s of servers) { s.close(); s.closeAllConnections(); }
    fs.rmSync(dir, { recursive: true });
  }
});
