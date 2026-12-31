// node --test test/*.test.mjs -- who may talk to the bridge at all, what it logs, and calls against a slow control
// plane. Real bridge processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from './helpers/with-bridge.mjs';

const STUB = path.join(ROOT, 'test', 'helpers', 'stub-grant-bin.js');
const A = 'a'.repeat(64), B = 'b'.repeat(64), SIG = 'c'.repeat(128);
const MAMA = 'mama@x.com', OMA = 'oma@x.com';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wc-hard-'));

// http.request instead of fetch: it sends any header and path as given
function send(base, route, { body, as, ...headers } = {}) {
  return new Promise((resolve, reject) => {
    const { hostname: host, port } = new URL(base);
    const req = http.request({
      host, port, path: route, method: body ? 'POST' : 'GET', headers: { ...(body && { 'content-type': 'application/json' }), ...(as && { 'x-gate-email': as }), ...headers },
    }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body && (typeof body === 'string' ? body : JSON.stringify(body)));
  });
}
const upgrade = (base, email, headers) => new Promise((resolve) => {
  http.get(`${base}/api/ws?email=${email}`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==', ...headers } })
    .on('upgrade', (r, s) => { s.destroy(); resolve(r.statusCode); }).on('error', () => resolve(0));
});
const register = (base, email, key) => send(base, '/api/register', { as: email, body: { email, holderPub: key, noisePub: key } });

test('with the login required, a request without one acts as nobody', async () => {
  await withBridge({ WEBCONFERENCE_REQUIRE_LOGIN: '1', CT_VIDEO_CALL_GRANT_BIN: STUB }, async (base) => {
    await register(base, MAMA, A);
    await register(base, OMA, B);
    const { body: { channel } } = await send(base, '/api/call', { as: MAMA, body: { fromEmail: MAMA, toEmail: OMA } });
    for (const [route, body] of [['/api/register', { email: OMA, holderPub: A, noisePub: A }], ['/api/sync/push', { email: OMA }], ['/api/cancel', { channel }],
      ['/api/call', { fromEmail: OMA, toEmail: MAMA }], [`/api/sync/pull?email=${OMA}`], [`/api/incoming?email=${OMA}`], [`/api/call-status?channel=${channel}`]]) {
      assert.equal((await send(base, route, { body })).status, 403, route);
    }
    for (const route of [`/api/presence?email=${OMA}`, `/api/contacts?emails=${OMA}`, '/api/pair/lookup?code=AAAAAAAA', '/api/pair/poll?code=AAAAAAAA']) {
      assert.equal((await send(base, route)).status, 401, route);
      assert.notEqual((await send(base, route, { as: MAMA })).status, 401, route);
    }
    assert.equal(await upgrade(base, OMA), 0);
    assert.equal(await upgrade(base, OMA, { 'x-gate-email': OMA }), 101);
    assert.equal((await send(base, `/api/incoming?email=${OMA}`, { as: OMA })).body.incoming.channel, channel);
    assert.equal((await send(base, '/api/access-requests', { body: { email: 'neu@x.com' } })).status, 200); // the way in stays open
  });
});

test('with a proxy secret only requests that carry it get in, and it is never logged', async () => {
  const secret = crypto.randomBytes(16).toString('hex');
  const log = {};
  await withBridge({ WEBCONFERENCE_PROXY_SECRET: secret, WEBCONFERENCE_ADMIN_EMAILS: MAMA }, async (base) => {
    const ok = { 'x-proxy-secret': secret };
    for (const headers of [{}, { 'x-proxy-secret': 'falsch' }, { 'x-proxy-secret': '' }]) {
      for (const route of ['/api/whoami', '/api/access-requests', '/internal/device-pass', '/api/play/status']) {
        assert.equal((await send(base, route, { as: MAMA, ...headers })).status, 403, route);
      }
      assert.equal(await upgrade(base, MAMA, { 'x-gate-email': MAMA, ...headers }), 0);
    }
    assert.equal((await send(base, '/api/access-requests', { as: MAMA, ...ok })).status, 200);
    assert.equal(await upgrade(base, MAMA, { 'x-gate-email': MAMA, ...ok }), 101);
    assert.equal(await upgrade(base, 'x', { 'x-gate-email': MAMA, ...ok }), 0); // rejected with a log line
    assert.notEqual((await send(base, '/healthz')).status, 403);
  }, { log });
  assert.ok(!log.text.includes(secret));
});

test('another website cannot use somebody\'s login, the games\' sites keep their own route', async () => {
  await withBridge({ WEBCONFERENCE_ADMIN_EMAILS: MAMA }, async (base) => {
    const host = new URL(base).host;
    const body = '{"email":"fremd@x.com"}';
    for (const origin of ['https://other.example', 'null', 'http://127.0.0.1:1']) {
      assert.equal((await send(base, '/api/access-requests/decline', { as: MAMA, origin, body, 'content-type': 'text/plain' })).status, 403, origin);
      assert.equal(await upgrade(base, MAMA, { 'x-gate-email': MAMA, origin }), 0, origin);
    }
    assert.equal((await send(base, '/api/access-requests/decline', { as: MAMA, origin: `https://${host}`, body })).status, 200);
    assert.equal((await send(base, '/api/access-requests/decline', { as: MAMA, body })).status, 200); // the app's own requests
    assert.equal((await send(base, '/api/whoami', { as: MAMA, origin: 'https://wc.test', 'x-forwarded-host': 'wc.test' })).status, 200);
    assert.equal(await upgrade(base, MAMA, { 'x-gate-email': MAMA, origin: `https://${host}` }), 101);
    assert.equal((await send(base, '/api/device/app-login?c=x', { as: MAMA, origin: 'null' })).status, 400); // reached: a bad challenge
    assert.equal((await send(base, '/api/play/status?token=x', { origin: 'https://other.example' })).body.code, 'off');
  });
});

test('health: fine at first, 503 while state cannot be written, only under its exact name', async () => {
  const dir = tmp();
  await withBridge({}, async (base) => {
    // lowSpace depends on the machine this runs on
    assert.equal((await send(base, '/healthz')).body.failedWrites, 0);
    fs.mkdirSync(path.join(dir, 'access-requests.json')); // nothing can be renamed over a directory
    await send(base, '/api/access-requests', { body: { email: 'a@x.com' } });
    const sick = await send(base, '/healthz');
    assert.equal(sick.status, 503);
    assert.equal(sick.body.failedWrites, 1);
    fs.rmdirSync(path.join(dir, 'access-requests.json'));
    await send(base, '/api/access-requests', { body: { email: 'b@x.com' } });
    assert.equal((await send(base, '/healthz')).body.failedWrites, 0);
    for (const route of ['/healthz?x', '/api/../healthz', '//healthz']) assert.notEqual((await send(base, route)).body?.failedWrites, 0, route);
  }, { dir });
});

test('the operator key is on no command line and in no log, also when the helper fails', async () => {
  const dir = tmp();
  const key = crypto.randomBytes(32).toString('hex');
  const helper = path.join(dir, 'helper.js');
  fs.writeFileSync(helper, `#!/usr/bin/env node
const fs = require('fs'), at = process.argv.indexOf('--operator-private-file');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))}, JSON.stringify({ argv: process.argv, key: fs.readFileSync(process.argv[at + 1], 'utf8'), mode: fs.statSync(process.argv[at + 1]).mode & 0o777 }));
console.error('helper broke'); process.exit(3);`, { mode: 0o755 });
  for (const [bin, expected] of [[helper, 'helper broke'], [path.join(dir, 'missing'), 'ENOENT']]) {
    const log = {};
    await withBridge({ CT_CHANNEL_OPERATOR_KEY: key, CT_VIDEO_CALL_GRANT_BIN: bin, PLAY_OIDC_CLIENT_ID: 'c', PLAY_OIDC_CLIENT_SECRET: 's', PLAY_OPERATOR_KEY: key }, async (base) => {
      await register(base, MAMA, A);
      await register(base, OMA, B);
      assert.equal((await send(base, '/api/call', { as: MAMA, body: { fromEmail: MAMA, toEmail: OMA } })).status, 500);
      const { body: { token } } = await send(base, '/api/play/open', { body: { holderPub: A, noisePub: A } });
      assert.equal((await send(base, '/api/play/join', { body: { token, holderPub: B, noisePub: B } })).status, 500);
    }, { log });
    assert.equal(log.text.split(expected).length, 3, log.text); // once for the call, once for the game
    assert.ok(!log.text.includes(key));
  }
  const seen = JSON.parse(fs.readFileSync(path.join(dir, 'seen.json')));
  assert.equal(seen.key, key);
  assert.equal(seen.mode, 0o600);
  assert.ok(!seen.argv.includes(key));
  assert.ok(!fs.existsSync(seen.argv[seen.argv.indexOf('--operator-private-file') + 1]), 'the file goes with the bridge');
});

async function withSlowPlane(fn) {
  const plane = { hold: null, reached: null, status: 200 };
  const server = http.createServer(async (req, res) => {
    req.resume();
    plane.reached?.();
    await plane.hold;
    res.writeHead(plane.status).end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = { CT_VIDEO_CALL_GRANT_BIN: STUB, CT_OIDC_TOKEN: 'x', CT_AGENT_CP_URL: `http://127.0.0.1:${server.address().port}` };
  try {
    await withBridge(env, async (base) => {
      await register(base, MAMA, A);
      await register(base, OMA, B);
      const attest = (channel, role) => send(base, '/api/attest', { as: role === 'caller' ? MAMA : OMA,
        body: { channel, role, holderPub: role === 'caller' ? A : B, noisePub: role === 'caller' ? A : B, attestation: SIG } });
      const call = async () => (await send(base, '/api/call', { as: MAMA, body: { fromEmail: MAMA, toEmail: OMA } })).body.channel;
      await fn({ base, plane, attest, call });
    });
  } finally { server.close(); server.closeAllConnections(); }
}

test('a call cancelled while the other side is answering stays cancelled', () => withSlowPlane(async ({ base, plane, attest, call }) => {
  for (const [route, as, state] of [['/api/cancel', MAMA, 'cancelled'], ['/api/decline', OMA, 'declined']]) {
    const channel = await call();
    await attest(channel, 'caller');
    let release;
    plane.hold = new Promise((r) => { release = r; });
    const reached = new Promise((r) => { plane.reached = r; });
    const answer = attest(channel, 'callee');
    await reached;
    assert.equal((await send(base, route, { as, body: { channel } })).status, 200);
    release();
    assert.equal((await answer).body.status.state, state);
    assert.equal((await attest(channel, 'callee')).body.status.state, state); // and an answer that comes even later
    assert.equal((await send(base, `/api/call-status?channel=${channel}`, { as: MAMA })).body.status.state, state);
  }
  const channel = await call(); // the next call is not affected
  await attest(channel, 'caller');
  assert.equal((await attest(channel, 'callee')).body.status.state, 'accepted_and_registered');
}));

test('a control plane that hangs ends in a clear failure', { timeout: 30_000 }, () => withSlowPlane(async ({ plane, attest, call }) => {
  const channel = await call();
  await attest(channel, 'caller');
  plane.hold = new Promise(() => {});
  const { status, body } = await attest(channel, 'callee');
  assert.equal(status, 200);
  assert.equal(body.status.state, 'pending_core_credential');
}));

test('grants outlast a long call', async () => {
  const dir = tmp();
  const helper = path.join(dir, 'helper.js');
  fs.writeFileSync(helper, `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'argv'))}, process.argv.join(' ')); process.exit(1);`, { mode: 0o755 });
  await withBridge({ CT_VIDEO_CALL_GRANT_BIN: helper }, async (base) => {
    await register(base, MAMA, A);
    await register(base, OMA, B);
    await send(base, '/api/call', { as: MAMA, body: { fromEmail: MAMA, toEmail: OMA } });
  });
  assert.match(fs.readFileSync(path.join(dir, 'argv'), 'utf8'), /--ttl-secs 14400$/);
});

test('the TURN user name does not name anybody', async () => {
  await withBridge({ TURN_SHARED_SECRET: 's' }, async (base) => {
    const turn = async (as) => (await send(base, '/api/ice-config', { as })).body.iceServers[1];
    const { username, credential } = await turn(OMA);
    assert.match(username, /^\d+:[0-9a-f]{16}$/);
    assert.equal(credential, crypto.createHmac('sha1', 's').update(username).digest('base64'));
    assert.equal((await turn(OMA)).username.split(':')[1], username.split(':')[1]);
    assert.notEqual((await turn(MAMA)).username.split(':')[1], username.split(':')[1]);
  });
});

test('access requests: junk locks nobody out, old ones go, a full list keeps who is waiting', async () => {
  const dir = tmp();
  const DAY = 24 * 3600 * 1000;
  const waiting = Array.from({ length: 200 }, (_, i) => ({ email: `p${i}@x.com`, createdAt: Date.now() - DAY }));
  fs.writeFileSync(path.join(dir, 'access-requests.json'), JSON.stringify([{ email: 'alt@x.com', createdAt: Date.now() - 15 * DAY }, ...waiting]));
  await withBridge({ WEBCONFERENCE_ADMIN_EMAILS: MAMA }, async (base) => {
    const ask = async (email) => (await send(base, '/api/access-requests', { body: { email } })).status;
    for (let i = 0; i < 40; i++) assert.equal(await ask(i % 2 ? 'unsinn' : 7), 400);
    for (let i = 0; i < 40; i++) assert.equal(await ask('p5@x.com'), 200);
    const refused = await send(base, '/api/access-requests', { body: { email: 'oma-neu@x.com' } });
    assert.deepEqual([refused.status, refused.body.code], [429, 'full']);
    const { requests, full } = (await send(base, '/api/access-requests', { as: MAMA })).body;
    const list = requests.map((r) => r.email);
    assert.equal(list.length, 200);
    assert.ok(full && list.includes('p0@x.com') && !list.includes('alt@x.com'));
    assert.equal((await send(base, '/api/access-requests/clear', { as: OMA, body: {} })).status, 403);
    assert.equal((await send(base, '/api/access-requests/clear', { as: MAMA, body: {} })).status, 200);
    assert.equal(await ask('oma-neu@x.com'), 200);
    assert.equal((await send(base, '/api/access-requests', { as: MAMA })).body.full, false);
    for (let i = 0; i < 28; i++) assert.equal(await ask(`n${i}@x.com`), 200);
    assert.equal(await ask('zuviel@x.com'), 429);
  }, { dir });
});

test('pairing attempts of one person do not use up everybody\'s', async () => {
  await withBridge({}, async (base) => {
    const lookup = async (as) => (await send(base, '/api/pair/lookup?code=AAAAAAAA', { as })).status;
    for (let i = 0; i < 20; i++) assert.equal(await lookup(MAMA), 404);
    assert.equal(await lookup(MAMA), 429);
    assert.equal(await lookup(OMA), 404);
  });
});

test('a letter cut in two by the network arrives whole', async () => {
  await withBridge({ WEBCONFERENCE_ADMIN_EMAILS: MAMA }, async (base) => {
    const body = Buffer.from(JSON.stringify({ email: 'jürgen@x.com' }));
    const cut = body.indexOf(0xc3) + 1;
    const s = net.connect(new URL(base).port, '127.0.0.1');
    s.setNoDelay(true);
    s.write(`POST /api/access-requests HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
    s.write(body.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 100));
    s.write(body.subarray(cut));
    await new Promise((r) => s.resume().on('close', r));
    assert.equal((await send(base, '/api/access-requests', { as: MAMA })).body.requests[0].email, 'jürgen@x.com');
  });
});
