// The family app's device passes (bridge/device-passes.js). The gate is Caddy's job and not running here:
// `X-Gate-Email` stands for "Caddy let this through as ...". test/caddy-device-pass.test.mjs covers Caddy itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { withBridge } from './helpers/with-bridge.mjs';

const { createDevicePasses, deviceName } = createRequire(import.meta.url)('../bridge/device-passes.js');
const OMA = 'oma@x.com';
const ADMIN = 'admin@x.com';
const DAY = 24 * 3600 * 1000;
const UA = 'Mozilla/5.0 (Linux; Android 14; SM-X200 Build/UP1A.231005.007; wv) AppleWebKit/537.36';
const secret = () => crypto.randomBytes(32).toString('base64url');
const hash = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pass-')), 'device-passes.json');

function client(base) {
  return async (route, { as, cookie, body, type = 'application/json' } = {}) => {
    const resp = await fetch(base + route, {
      method: body ? 'POST' : 'GET', redirect: 'manual', body: body && JSON.stringify(body),
      headers: { ...(body && { 'content-type': type }), ...(as && { 'x-gate-email': as }), ...(cookie && { cookie }), 'user-agent': UA },
    });
    return { status: resp.status, headers: resp.headers, body: await resp.json().catch(() => null) };
  };
}
async function signIn(call, email, cookie) {
  const verifier = secret();
  const { body: { code } } = await call('/api/device/handover', { as: email, body: { challenge: hash(verifier) } });
  const resp = await call('/api/device/redeem', { cookie, body: { code, verifier } });
  assert.equal(resp.status, 200);
  return resp.headers.get('set-cookie').split(';')[0];
}
async function mayAs(base, uri, cookie, extra = {}) {
  return new Promise((resolve, reject) => http.get(`${base}/internal/device-pass`, {
    headers: { cookie, 'x-forwarded-uri': uri, 'x-forwarded-host': 'wc.test', ...extra },
  }, (r) => { r.resume(); resolve(r.headers['x-gate-email'] || null); }).on('error', reject));
}
const withPasses = (fn) => {
  const file = tmpFile();
  return withBridge({ WEBCONFERENCE_DEVICE_PASSES_FILE: file, WEBCONFERENCE_ADMIN_EMAILS: ADMIN }, (base) => fn(base, client(base), file));
};

test('a code from the browser becomes a pass once, and only with the app\'s own secret', () => withPasses(async (base, call, file) => {
  const verifier = secret();
  const get = async () => (await call('/api/device/handover', { as: OMA, body: { challenge: hash(verifier) } })).body.code;
  assert.equal((await call('/api/device/redeem', { body: { code: await get(), verifier: secret() } })).status, 403);
  const code = await get();
  const ok = await call('/api/device/redeem', { body: { code, verifier } });
  assert.match(ok.headers.get('set-cookie'), /^__Host-wc_device=[\w-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Strict$/);
  assert.equal((await call('/api/device/redeem', { body: { code, verifier } })).status, 403);
  assert.equal((await call('/api/device/redeem', { body: {} })).status, 403);

  const value = ok.headers.get('set-cookie').split(';')[0].split('=')[1];
  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes(value));
  assert.match(stored, /"name":"SM-X200"/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
}));

test('nobody gets a code without a login, and no other site can ask for one', () => withPasses(async (_, call) => {
  const body = { challenge: hash('x') };
  assert.equal((await call('/api/device/handover', { body })).status, 401);
  assert.equal((await call('/api/device/handover', { body, as: 'share:abc' })).status, 401);
  assert.equal((await call('/api/device/handover', { body, as: OMA, type: 'text/plain' })).status, 415);
  assert.equal((await call('/api/device/handover', { body: { challenge: 'x' }, as: OMA })).status, 400);
  assert.equal((await call('/api/device/app-login?c=//evil.example', { as: OMA })).status, 400);
}));

test('a pass opens calls and chats, nothing else', () => withPasses(async (base, call) => {
  const cookie = await signIn(call, OMA);
  for (const uri of ['/api/whoami', '/api/incoming?email=oma%40x.com', '/api/ws?email=x', '/ws/channel', '/api/call']) {
    assert.equal(await mayAs(base, uri, cookie), OMA, uri);
  }
  for (const uri of ['/api/allowlist/add', '/api/access-requests', '/api/access-requests/approve', '/api/device/handover',
    '/api/device/list', '/api/device/revoke', '/api/device/app-login?c=x', '/api/pair/lookup', '/api/pair/deliver', '/login-return', '/',
    '/api/call/../allowlist/add', '/api/call/%2e%2e/allowlist/add', '/api/call%2f..%2fallowlist/add', '//evil/api/call/x', '']) {
    assert.equal(await mayAs(base, uri, cookie), null, uri);
  }
  assert.equal(await mayAs(base, '/api/call', '__Host-wc_device=falsch'), null);
  assert.equal(await mayAs(base, '/api/call', 'x=1'), null);
  assert.equal(await mayAs(base, '/api/call', cookie, { origin: 'https://wc.test' }), OMA);
  assert.equal(await mayAs(base, '/api/call', cookie, { origin: 'https://other.test' }), null);
  assert.equal(await mayAs(base, '/api/call', cookie, { origin: 'null' }), null);
}));

test('an admin\'s device is no admin', () => withPasses(async (_, call) => {
  const cookie = await signIn(call, ADMIN);
  assert.equal((await call('/api/is-admin', { as: ADMIN })).body.isAdmin, true);
  assert.equal((await call('/api/is-admin', { as: ADMIN, cookie })).body.isAdmin, false);
}));

test('locking: the owner their own, an admin any, strangers none; it works at once', () => withPasses(async (base, call) => {
  const [first, second] = [await signIn(call, OMA), await signIn(call, OMA)];
  const { body: { devices } } = await call('/api/device/list', { as: OMA });
  assert.equal(devices.length, 2);
  assert.deepEqual(Object.keys(devices[0]).sort(), ['createdAt', 'email', 'id', 'lastUsedAt', 'name']);
  assert.deepEqual((await call('/api/device/list', { as: 'fremd@x.com' })).body.devices, []);
  assert.equal((await call('/api/device/list')).status, 401);
  assert.equal((await call('/api/device/revoke', { as: 'fremd@x.com', body: { id: devices[0].id } })).status, 404);
  assert.equal((await call('/api/device/revoke', { as: OMA, body: { id: devices[0].id } })).status, 200);
  assert.equal([await mayAs(base, '/api/call', first), await mayAs(base, '/api/call', second)].filter(Boolean).length, 1);
  assert.equal((await call('/api/device/revoke', { as: ADMIN, body: { id: devices[1].id } })).status, 200);
  assert.equal(await mayAs(base, '/api/call', first) || await mayAs(base, '/api/call', second), null);
}));

test('signing out or in again ends the old pass', () => withPasses(async (base, call) => {
  const old = await signIn(call, OMA);
  const fresh = await signIn(call, OMA, old);
  assert.equal(await mayAs(base, '/api/call', old), null);
  assert.equal(await mayAs(base, '/api/call', fresh), OMA);
  const out = await call('/api/device/sign-out', { as: OMA, cookie: fresh, body: {} });
  assert.match(out.headers.get('set-cookie'), /^__Host-wc_device=; Path=\/; Max-Age=0;/);
  assert.equal(await mayAs(base, '/api/call', fresh), null);
}));

test('a locked device loses its open connection', () => withPasses(async (base, call) => {
  const cookie = await signIn(call, OMA);
  const socket = await new Promise((resolve, reject) => http.get(`${base}/api/ws?email=${OMA}`, {
    headers: { cookie, 'x-gate-email': OMA, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==' },
  }).on('upgrade', (_, s) => resolve(s)).on('error', reject));
  const closed = new Promise((r) => { socket.on('close', r); socket.on('error', () => {}); });
  socket.resume();
  const { body: { devices } } = await call('/api/device/list', { as: OMA });
  await call('/api/device/revoke', { as: OMA, body: { id: devices[0].id } });
  await closed;
}));

test('removing somebody locks their devices even if the control plane refuses, and the missing cookie is named at the start', async () => {
  const log = {};
  const env = { WEBCONFERENCE_DEVICE_PASSES_FILE: tmpFile(), WEBCONFERENCE_ADMIN_EMAILS: ADMIN, WEBCONFERENCE_TUNNEL_ID: 't1', CT_PORTAL_SESSION_COOKIE: '' };
  await withBridge(env, async (base) => {
    const call = client(base);
    const cookie = await signIn(call, OMA);
    assert.equal((await call('/api/allowlist/remove', { as: OMA, body: { email: OMA } })).status, 403);
    assert.equal(await mayAs(base, '/api/call', cookie), OMA);
    assert.equal((await call('/api/allowlist/remove', { as: ADMIN, body: { email: ' Oma@x.com' } })).status, 502);
    assert.equal(await mayAs(base, '/api/call', cookie), null);
  }, { log });
  assert.match(log.text, /CT_PORTAL_SESSION_COOKIE not set/);
  await withBridge({ ...env, CT_PORTAL_SESSION_COOKIE: 'x' }, async () => {}, { log });
  assert.doesNotMatch(log.text, /CT_PORTAL_SESSION_COOKIE not set/);
});

test('without the setting there are no passes', () => withBridge({}, async (base) => {
  const call = client(base);
  assert.equal((await call('/api/device/handover', { as: OMA, body: { challenge: hash('x') } })).status, 503);
  assert.equal(await mayAs(base, '/api/call', '__Host-wc_device=x'), null);
}));

test('a pass survives restarts, lasts while it is used and ends after 90 idle days', () => {
  const file = tmpFile();
  let time = 1e12;
  const open = () => createDevicePasses({ file, now: () => time });
  const passes = open();
  const v = secret();
  const cookie = passes.redeem(passes.handover(OMA, hash(v)), v, { headers: { 'user-agent': UA } }).split(';')[0];
  const req = { headers: { cookie } };
  for (let i = 0; i < 6; i++) { time += 80 * DAY; assert.equal(open().of(req)?.email, OMA); }
  time += 91 * DAY;
  assert.equal(open().of(req), null);
  assert.deepEqual(open().list(), []);

  const late = passes.handover(OMA, hash(v));
  time += 3 * 60 * 1000;
  assert.equal(passes.redeem(late, v, req), null);
  for (let i = 0; i < 12; i++) { time++; passes.redeem(passes.handover(OMA, hash(v)), v, req); }
  assert.equal(passes.list().length, 10);
});

test('device names are plain labels', () => {
  assert.equal(deviceName(UA), 'SM-X200');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15; Pixel 8)'), 'Pixel 8');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15; <b>x</b> Build/1)'), 'bxb');
  assert.equal(deviceName(undefined), 'Unknown device');
});
