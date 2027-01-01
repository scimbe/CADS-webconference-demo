// node --test test/*.test.mjs -- waking the Android family app: a real bridge process against a local stand-in for
// Google's token endpoint and FCM.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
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
  const google = { sent: [], tokenRequests: 0, once: [], answer: { status: 200, body: { name: 'ok' } } };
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
    const answer = google.once.shift() || google.answer; // once: for the next attempts only
    res.writeHead(answer.status, answer.headers).end(JSON.stringify(answer.body));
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
      assert.deepEqual(google.sent[1].android, { priority: 'HIGH', ttl: `${3 * 24 * 3600}s` }, 'a phone that is off learns it later');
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
      assert.deepEqual(google.sent[1].android, { priority: 'NORMAL', ttl: '45s' }, 'shows nothing, so it is not urgent');
    });
  });
});

test('answering stops the ringing elsewhere without being urgent', async () => {
  const controlPlane = http.createServer((req, res) => { req.resume(); res.end('{}'); });
  await new Promise((r) => controlPlane.listen(0, '127.0.0.1', r));
  try {
    await withPush(async ({ env, google }) => {
      await withBridge({ ...env, CT_AGENT_CP_URL: `http://127.0.0.1:${controlPlane.address().port}`, CT_OIDC_TOKEN: 'x' }, async (b) => {
        await registerMama(b);
        await registerDevice(b);
        const { body: { channel } } = await call(b);
        for (const [role, key, as] of [['caller', MAMA, 'mama@x.com'], ['callee', OMA, 'oma@x.com']]) {
          await post(b, '/api/attest', { channel, role, holderPub: key, noisePub: key, attestation: '0'.repeat(128) }, as);
        }
        await until(() => google.sent.length === 2);
        assert.equal(decrypt(google.sent[1].data.e).type, 'end');
        assert.equal(google.sent[1].android.priority, 'NORMAL');
      });
    });
  } finally { controlPlane.close(); controlPlane.closeAllConnections(); }
});

const BUSY = { status: 503, body: { error: { status: 'UNAVAILABLE' } } };
test('a call survives a short failure at Google, once', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      google.once = [BUSY];
      assert.equal((await call(b)).body.status, 'ringing');
      assert.equal(google.sent.length, 2);
      assert.deepEqual(google.sent.map((m) => m.android), [{ priority: 'HIGH', ttl: '45s' }, { priority: 'HIGH', ttl: '44s' }]);
      assert.equal(decrypt(google.sent[0].data.e).callId, decrypt(google.sent[1].data.e).callId, 'the app knows it is the same call');

      google.sent.length = 0;
      google.answer = BUSY;
      assert.equal((await call(b)).body.status, 'offline');
      assert.equal(google.sent.length, 2);

      google.sent.length = 0;
      google.answer = { status: 401, body: {} };
      google.once = [google.answer, { status: 200, body: {} }];
      assert.equal((await call(b)).body.status, 'ringing');
      assert.equal(google.tokenRequests, 2, 'with a new access token');
    });
  });
});

test('a call is not tried again when that is hopeless or not wanted', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      await registerDevice(b);
      for (const answer of [{ status: 429, body: {} }, { ...BUSY, headers: { 'retry-after': '30' } }, { status: 400, body: {} }]) {
        google.sent.length = 0;
        google.answer = answer;
        assert.equal((await call(b)).body.status, 'offline');
        assert.equal(google.sent.length, 1, JSON.stringify(answer));
      }
      // hung up before the second try: only the news about the missed call goes out
      google.answer = { status: 200, body: {} };
      google.once = [BUSY];
      google.sent.length = 0;
      await post(b, '/api/register', { email: 'oma@x.com', holderPub: OMA, noisePub: OMA }, 'oma@x.com');
      const { body: { channel } } = await call(b); // online, so nobody waits for the push
      await until(() => google.sent.length === 1);
      await post(b, '/api/cancel', { channel }, 'mama@x.com');
      await new Promise((r) => setTimeout(r, 1500));
      assert.deepEqual(google.sent.map((m) => decrypt(m.data.e).type), ['call', 'end']);
    });
  });
});

test('a missed call is told to every device of the account, whatever its key', async () => {
  await withPush(async ({ env, google }) => {
    await withBridge(env, async (b) => {
      await registerMama(b);
      const other = 'device-token-of-grandma-0002';
      await registerDevice(b, { token: other, holderPub: 'd'.repeat(64) });
      await registerDevice(b);
      const { body } = await call(b);
      await post(b, '/api/cancel', { channel: body.channel }, 'mama@x.com');
      await until(() => google.sent.length === 3);
      assert.deepEqual(google.sent.slice(1).map((m) => m.token).sort(), [TOKEN, other]);
      assert.ok(google.sent.slice(1).every((m) => decrypt(m.data.e).missed));
    });
  });
});

test('a message is tried again for minutes, until the device is locked', async (t) => {
  const { createPush } = createRequire(import.meta.url)('../bridge/push.js');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  t.mock.method(console, 'error', () => {});
  let answers = [], sent = [];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    if (url.endsWith('/token')) return Response.json({ access_token: 'access', expires_in: 3600 });
    sent.push(JSON.parse(body).message.android);
    const { status, headers } = answers.shift() || { status: 200 };
    return new Response('{}', { status, headers });
  });
  const push = createPush({
    serviceAccount: JSON.stringify({ project_id: 'family', client_email: 'bridge@family', token_uri: 'http://x/token', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wc-push-')), 'push-devices.json'),
  });
  const register = () => push.register('oma@x.com', { token: TOKEN, key: KEY, holderPub: OMA, passId: 'p1' });
  const after = async (seconds) => {
    t.mock.timers.tick(seconds * 1000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    return sent.length;
  };
  const start = (list) => { answers = list; sent = []; register(); return push.send('oma@x.com', OMA, { type: 'mail' }, 3 * 24 * 3600); };

  assert.equal(await start([BUSY, BUSY, BUSY, BUSY, BUSY]), false, 'nobody waits for the later tries');
  assert.deepEqual([await after(9), await after(1), await after(59), await after(1), await after(299), await after(1), await after(3600)], [1, 2, 2, 3, 3, 4, 4]);
  assert.ok(sent.every((a) => a.priority === 'HIGH'));

  await start([{ status: 429 }]);
  assert.deepEqual([await after(59), await after(1), await after(3600)], [1, 2, 2]);
  await start([{ ...BUSY, headers: { 'retry-after': '120' } }]);
  assert.deepEqual([await after(119), await after(1)], [1, 2]);

  await start([BUSY]);
  push.dropPass('p1');
  assert.equal(await after(10), 1, 'a locked device stays silent');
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

// -> the cookie of a new device pass
async function signIn(b, as) {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const { body: { code } } = await post(b, '/api/device/handover', { challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }, as);
  const resp = await fetch(`${b}/api/device/redeem`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, verifier }) });
  return resp.headers.get('set-cookie').split(';')[0];
}
const registerWith = (b, cookie, over = {}) => fetch(`${b}/api/push/register`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-gate-email': 'oma@x.com', cookie },
  body: JSON.stringify({ email: 'oma@x.com', token: TOKEN, key: KEY, holderPub: OMA, ...over }),
});
const reachable = async (b) => (await (await fetch(`${b}/api/contacts?emails=oma@x.com`)).json()).contacts[0].reachable;

test('a device whose pass has run out does not ring and is not reachable, but still hears of mail', async () => {
  await withPush(async ({ env, google }) => {
    const passes = path.join(path.dirname(env.WEBCONFERENCE_PUSH_DEVICES_FILE), 'device-passes.json');
    const withPasses = { ...env, WEBCONFERENCE_DEVICE_PASSES_FILE: passes };
    await withBridge(withPasses, async (b) => {
      await registerWith(b, await signIn(b, 'oma@x.com'));
      await registerMama(b);
      assert.equal(await reachable(b), true);
      assert.equal((await call(b)).body.status, 'ringing');
    });
    const stored = JSON.parse(fs.readFileSync(passes, 'utf8'));
    for (const pass of Object.values(stored)) pass.lastUsedAt -= 91 * 24 * 3600 * 1000;
    fs.writeFileSync(passes, JSON.stringify(stored));
    google.sent.length = 0;
    await withBridge(withPasses, async (b) => {
      await registerMama(b);
      assert.equal(await reachable(b), false);
      assert.equal((await call(b)).body.status, 'offline');
      assert.equal(google.sent.length, 0);
      await post(b, '/api/contact-requests', { fromEmail: 'mama@x.com', toEmail: 'oma@x.com' }, 'mama@x.com');
      await until(() => google.sent.length === 1);
      assert.equal(decrypt(google.sent[0].data.e).type, 'mail');
      // a second device without a pass, for example a browser login: that one can answer
      await registerDevice(b, { token: `${TOKEN}-2`, holderPub: 'c'.repeat(64) });
      assert.equal(await reachable(b), true);
      assert.equal((await call(b)).body.status, 'ringing');
      assert.deepEqual(google.sent.slice(1).map((m) => m.token), [`${TOKEN}-2`]);
    });
    // passes switched off: as before
    await withBridge(env, async (b) => {
      await post(b, '/api/push/unregister', { email: 'oma@x.com', token: `${TOKEN}-2` }, 'oma@x.com');
      assert.equal(await reachable(b), true);
    });
  });
});

test('the eleventh sign-in: the device that lost its pass stops ringing, an older one that can answer is called', async () => {
  await withPush(async ({ env, google }) => {
    const passes = path.join(path.dirname(env.WEBCONFERENCE_PUSH_DEVICES_FILE), 'device-passes.json');
    const withPasses = { ...env, WEBCONFERENCE_DEVICE_PASSES_FILE: passes };
    await withBridge(withPasses, async (b) => {
      const first = await signIn(b, 'oma@x.com');
      await new Promise((r) => setTimeout(r, 5)); // the first one must be the oldest
      const kept = await signIn(b, 'oma@x.com');
      await registerWith(b, kept, { token: `${TOKEN}-2`, holderPub: 'c'.repeat(64) });
      await registerWith(b, first);
    });
    await withBridge(withPasses, async (b) => { // a new start: ten sign-ins a minute are the limit
      await registerMama(b);
      for (let i = 0; i < 9; i++) await signIn(b, 'oma@x.com');
      google.sent.length = 0;
      assert.equal((await call(b)).body.status, 'ringing');
      assert.deepEqual(google.sent.map((m) => m.token), [`${TOKEN}-2`]);
    });
  });
});

test('the device list names the app version of a device that told it', async () => {
  await withPush(async ({ env }) => {
    const passes = path.join(path.dirname(env.WEBCONFERENCE_PUSH_DEVICES_FILE), 'device-passes.json');
    await withBridge({ ...env, WEBCONFERENCE_DEVICE_PASSES_FILE: passes }, async (b) => {
      const list = async () => (await (await fetch(`${b}/api/device/list`, { headers: { 'x-gate-email': 'oma@x.com' } })).json()).devices;
      const cookie = await signIn(b, 'oma@x.com');
      assert.equal('app' in (await list())[0], false);
      await registerWith(b, cookie);
      assert.equal('app' in (await list())[0], false); // an app that names no version
      await registerWith(b, cookie, { app: '0.8.0' });
      await signIn(b, 'oma@x.com');
      assert.deepEqual((await list()).map((d) => d.app).sort(), ['0.8.0', undefined]);
      assert.doesNotMatch(fs.readFileSync(passes, 'utf8'), /0\.8\.0/);
    });
  });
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
      assert.ok(google.sent.every((m) => m.android.priority === 'HIGH'));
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
