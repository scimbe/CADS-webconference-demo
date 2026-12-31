// node --test test/*.test.mjs -- waking the Android family app: a real bridge process against a local stand-in for
// Google's token endpoint and FCM.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from './helpers/with-bridge.mjs';

const MAMA = 'a'.repeat(64);
const OMA = 'b'.repeat(64);
const TOKEN = 'device-token-of-grandma-0001';
const KEY = crypto.randomBytes(32).toString('base64');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

function decrypt(blob, key = KEY) {
  const raw = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, -16)), d.final()]).toString());
}

async function withPush(fn, extraEnv = {}) {
  const google = { sent: [], tokenRequests: 0, answer: { status: 200, body: { name: 'ok' } } };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.url === '/token') {
      google.tokenRequests++;
      const [head, claims, sig] = new URLSearchParams(body).get('assertion').split('.');
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig, 'base64url'));
      res.writeHead(ok ? 200 : 401).end(JSON.stringify({ access_token: 'access', expires_in: 3600 }));
      return;
    }
    assert.equal(req.url, '/v1/projects/family/messages:send');
    assert.equal(req.headers.authorization, 'Bearer access');
    google.sent.push(JSON.parse(body).message);
    res.writeHead(google.answer.status).end(JSON.stringify(google.answer.body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-push-'));
  const env = {
    CT_VIDEO_CALL_GRANT_BIN: path.join(ROOT, 'test', 'helpers', 'stub-grant-bin.js'),
    WEBCONFERENCE_PUSH_DEVICES_FILE: path.join(dir, 'push-devices.json'),
    WEBCONFERENCE_FCM_API_BASE: base,
    WEBCONFERENCE_FCM_SERVICE_ACCOUNT: JSON.stringify({
      project_id: 'family', client_email: 'bridge@family', token_uri: `${base}/token`,
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    }),
    ...extraEnv,
  };
  try { await fn({ env, google }); } finally { server.close(); server.closeAllConnections(); }
}

async function post(base, route, body, as) {
  const headers = { 'content-type': 'application/json', ...(as && { 'x-gate-email': as }) };
  const resp = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: resp.status, body: await resp.json() };
}
const registerMama = (b) => post(b, '/api/register', { email: 'mama@x.com', holderPub: MAMA, noisePub: MAMA }, 'mama@x.com');
const registerDevice = (b, over = {}) =>
  post(b, '/api/push/register', { email: 'oma@x.com', token: TOKEN, key: KEY, holderPub: OMA, ...over }, 'oma@x.com');
const call = (b, over = {}) => post(b, '/api/call', { fromEmail: 'mama@x.com', toEmail: 'oma@x.com', ...over }, 'mama@x.com');
async function until(check) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), 'did not happen within 2s');
}

test('a call wakes a closed app, also after a bridge restart, and Google cannot read who calls', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => assert.equal((await registerDevice(b)).status, 200));
    // new process: the directory is empty, only the device file is left
    await withBridge(env, async (b) => {
      await registerMama(b);
      const { body } = await call(b);
      assert.equal(body.status, 'ringing');
      const [message] = google.sent;
      assert.equal(message.token, TOKEN);
      assert.deepEqual(message.android, { priority: 'HIGH', ttl: '45s' });
      assert.ok(!JSON.stringify(message).includes('mama'));
      const { callId, ...wake } = decrypt(message.data.e);
      assert.deepEqual(wake, { type: 'call', channel: body.channel, from: 'mama@x.com' });
      assert.ok(callId);

      const incoming = await fetch(`${b}/api/incoming?email=oma@x.com`, { headers: { 'x-gate-email': 'oma@x.com' } });
      assert.equal((await incoming.json()).incoming.channel, body.channel, 'the woken app finds the call');

      await post(b, '/api/cancel', { channel: body.channel }, 'mama@x.com');
      await until(() => google.sent.length === 2);
      const { at, ...end } = decrypt(google.sent[1].data.e);
      assert.deepEqual(end, { type: 'end', callId, missed: true, from: 'mama@x.com' });
      assert.ok(Math.abs(Date.now() - at) < 60000);
      assert.equal(google.sent[1].android.ttl, `${3 * 24 * 3600}s`, 'a phone that is off learns it later');
      assert.equal(google.tokenRequests, 1, 'the access token is reused');
    });
  });
});

test('declining stops the ringing on the other devices', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      const { body } = await call(b);
      await post(b, '/api/decline', { channel: body.channel }, 'oma@x.com');
      await until(() => google.sent.length === 2);
      assert.equal(decrypt(google.sent[1].data.e).type, 'end');
      assert.equal(decrypt(google.sent[1].data.e).missed, undefined, 'turned down is not missed');
    });
  });
});

test('somebody who is online is pushed as well, their phone may just have been locked', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await post(b, '/api/register', { email: 'oma@x.com', holderPub: OMA, noisePub: OMA }, 'oma@x.com');
      await registerDevice(b);
      assert.equal((await call(b)).body.status, 'ringing');
      await until(() => google.sent.length === 1);
    });
  });
});

test('an uninstalled app is forgotten and the caller is told offline', async () => {
  await withPush(async ({ env, google }) => {
    google.answer = { status: 404, body: { error: { details: [{ errorCode: 'UNREGISTERED' }] } } };
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      assert.equal((await call(b)).body.status, 'offline');
      const incoming = await fetch(`${b}/api/incoming?email=oma@x.com`, { headers: { 'x-gate-email': 'oma@x.com' } });
      assert.equal((await incoming.json()).incoming, null);
      assert.equal((await call(b)).body.status, 'offline');
      assert.equal(google.sent.length, 1, 'no second attempt for a dead token');
      assert.equal(fs.readFileSync(env.WEBCONFERENCE_PUSH_DEVICES_FILE, 'utf8'), '{}');
    });
  });
});

test('a chat delivery never rings', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      assert.equal((await call(b, { kind: 'chat-delivery' })).body.status, 'offline');
      assert.equal(google.sent.length, 0);
    });
  });
});

test('a chat delivery from somebody else does not hide the call the phone was woken for', async () => {
  await withPush(async ({ env }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      const ringing = (await call(b)).body.channel;
      await post(b, '/api/register', { email: 'oma@x.com', holderPub: OMA, noisePub: OMA }, 'oma@x.com');
      const PAPA = 'c'.repeat(64);
      await post(b, '/api/register', { email: 'papa@x.com', holderPub: PAPA, noisePub: PAPA }, 'papa@x.com');
      await post(b, '/api/call', { fromEmail: 'papa@x.com', toEmail: 'oma@x.com', kind: 'chat-delivery' }, 'papa@x.com');
      const incoming = await fetch(`${b}/api/incoming?email=oma@x.com`, { headers: { 'x-gate-email': 'oma@x.com' } });
      assert.equal((await incoming.json()).incoming.channel, ringing);
    });
  });
});

test('only the signed-in owner can register or remove a device', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      const device = { email: 'oma@x.com', token: TOKEN, key: KEY, holderPub: OMA };
      assert.equal((await post(b, '/api/push/register', device)).status, 401);
      assert.equal((await post(b, '/api/push/register', device, 'eve@x.com')).status, 403);
      assert.equal((await registerDevice(b, { key: 'short' })).status, 400);
      assert.equal((await registerDevice(b, { token: 'has spaces in it, not a token' })).status, 400);
      await registerMama(b);
      await registerDevice(b);
      await post(b, '/api/push/unregister', { email: 'eve@x.com', token: TOKEN }, 'eve@x.com');
      assert.equal((await call(b)).body.status, 'ringing', 'eve could not remove it');
      await post(b, '/api/push/unregister', { email: 'oma@x.com', token: TOKEN }, 'oma@x.com');
      assert.equal((await call(b)).body.status, 'offline');
      assert.equal(google.sent.length, 1);
    });
  });
});

test('without a service account everything stays as it was', async () => {
  for (const secret of ['', 'not json']) {
    await withPush(async ({ env, google }) => {
      await withBridge(env, async (b) => {
        assert.equal((await registerDevice(b)).status, 503);
        await registerMama(b);
        assert.equal((await call(b)).body.status, 'offline');
        assert.equal(google.sent.length, 0);
      });
    }, { WEBCONFERENCE_FCM_SERVICE_ACCOUNT: secret });
  }
});

test('a locked device is not woken any more', async () => {
  await withPush(async ({ env, google }) => {
    const passes = path.join(path.dirname(env.WEBCONFERENCE_PUSH_DEVICES_FILE), 'device-passes.json');
    await withBridge({ ...env, WEBCONFERENCE_DEVICE_PASSES_FILE: passes }, async (b) => {
      const as = 'oma@x.com';
      const verifier = 'v'.repeat(43);
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const { body: { code } } = await post(b, '/api/device/handover', { challenge }, as);
      const send = (route, body, cookie) => fetch(b + route, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-gate-email': as, ...(cookie && { cookie }) }, body: JSON.stringify(body),
      });
      const cookie = (await send('/api/device/redeem', { code, verifier })).headers.get('set-cookie').split(';')[0];
      const registered = await send('/api/push/register', { email: as, token: TOKEN, key: KEY, holderPub: OMA }, cookie);
      assert.equal(registered.headers.get('set-cookie').split(';')[0], cookie); // same pass, fresh lifetime
      await registerMama(b);
      assert.equal((await call(b)).body.status, 'ringing');
      const { devices } = await (await fetch(`${b}/api/device/list`, { headers: { 'x-gate-email': as } })).json();
      await post(b, '/api/device/revoke', { id: devices[0].id }, as);
      google.sent.length = 0;
      assert.equal((await call(b)).body.status, 'offline');
      assert.equal(google.sent.length, 0);
    });
  });
});

test('a card that rang out or a busy line counts as missed, giving up twice counts once', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      const { body } = await call(b);
      await post(b, '/api/decline', { channel: body.channel, unanswered: true }, 'oma@x.com');
      await post(b, '/api/cancel', { channel: body.channel }, 'mama@x.com');
      await until(() => google.sent.length === 3);
      assert.deepEqual(google.sent.slice(1).map((m) => decrypt(m.data.e).missed), [true, undefined]);
    });
  });
});

const MAIL = (env) => ({ ...env, WEBCONFERENCE_MAILBOX_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'wc-mail-')) });
test('a group message carries its tag to the app, a quiet change wakes nobody', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(MAIL(env), async (b) => {
      await registerDevice(b);
      await post(b, '/api/register', { email: 'oma@x.com', holderPub: OMA, noisePub: OMA }, 'oma@x.com');
      const tag = 'c'.repeat(32);
      const send = async (body) => {
        const { body: { id } } = await post(b, '/api/mailbox/start', { parts: 1, ...body }, 'mama@x.com');
        await fetch(`${b}/api/mailbox/part?id=${id}&n=0`, { method: 'POST', headers: { 'x-gate-email': 'mama@x.com' }, body: 'x' });
      };
      const sealed = [{ noisePub: OMA, data: 'x' }];
      await send({ to: [{ email: 'oma@x.com', sealed, tag }], quiet: true });
      await send({ to: [{ email: 'oma@x.com', sealed, tag }] });
      await send({ to: 'oma@x.com', sealed });
      await until(() => google.sent.length === 2);
      const got = google.sent.map((m) => decrypt(m.data.e)).sort((a, z) => (z.tag ? 1 : 0) - (a.tag ? 1 : 0));
      assert.deepEqual(got, [{ type: 'mail', from: 'mama@x.com', tag }, { type: 'mail', from: 'mama@x.com' }]);
    });
  });
});

test('"I have added you" reaches a phone once, and not somebody who knows the sender already', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerDevice(b);
      const add = (from) => post(b, '/api/contact-requests', { fromEmail: from, toEmail: 'oma@x.com' }, from);
      await post(b, '/api/sync/push', { email: 'oma@x.com', contacts: { entries: { 'papa@x.com': { present: true, ts: 1 } } } }, 'oma@x.com');
      await add('papa@x.com');
      await add('mama@x.com');
      await post(b, '/api/contact-requests/clear', { email: 'oma@x.com', fromEmail: 'mama@x.com' }, 'oma@x.com');
      await add('mama@x.com');
      await add('tante@x.com');
      await until(() => google.sent.length === 2);
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual(google.sent.map((m) => decrypt(m.data.e)).map((m) => `${m.type} ${m.from}`).sort(), ['mail mama@x.com', 'mail tante@x.com']);
    });
  });
});

test('the administrators\' phones are told, only when switched on, without saying whom it is about', async () => {
  const notice = (b, what, headers) => fetch(`${b}/internal/notice/${what}`, { method: 'POST', headers });
  await withPush(async ({ env, google }) => {
    await withBridge({ ...env, WEBCONFERENCE_ADMIN_NOTICES: '1', WEBCONFERENCE_PROXY_SECRET: 's' }, async (b) => {
      const through = { 'x-proxy-secret': 's', 'content-type': 'application/json' };
      await fetch(`${b}/api/push/register`, { method: 'POST', headers: { ...through, 'x-gate-email': 'oma@x.com' }, body: JSON.stringify({ email: 'oma@x.com', token: TOKEN, key: KEY, holderPub: OMA }) });
      assert.deepEqual(await (await notice(b, 'backup')).json(), { sent: true });
      assert.deepEqual(decrypt(google.sent[0].data.e), { type: 'notice', what: 'backup' });
      for (const [what, headers] of [['backup', { 'x-forwarded-for': '10.0.0.1' }], ['request'], ['ok/x'], ['']]) assert.equal((await notice(b, what, headers)).status, 404);
      for (const email of ['neu@x.com', 'neu@x.com', 'noch-neuer@x.com']) await fetch(`${b}/api/access-requests`, { method: 'POST', headers: through, body: JSON.stringify({ email }) });
      await until(() => google.sent.length === 2);
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual(google.sent.slice(1).map((m) => decrypt(m.data.e)), [{ type: 'notice', what: 'request' }]);
    });
  }, { WEBCONFERENCE_ADMIN_EMAILS: 'oma@x.com' });
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerDevice(b);
      assert.deepEqual(await (await notice(b, 'server')).json(), { sent: false });
      await post(b, '/api/access-requests', { email: 'neu@x.com' });
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(google.sent.length, 0);
    });
  }, { WEBCONFERENCE_ADMIN_EMAILS: 'oma@x.com' });
});
