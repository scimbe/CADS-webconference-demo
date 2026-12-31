// node --test test/*.test.mjs -- the mailbox for messages and pictures, against a real bridge process.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { withBridge } from './helpers/with-bridge.mjs';

const { createMailbox, PART_BYTES } = createRequire(import.meta.url)('../bridge/mailbox.js');
const KID = 'kind@x.com', PAPA = 'papa@x.com', OTHER = 'fremd@x.com';
const K1 = '1'.repeat(64), K2 = '2'.repeat(64);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wc-mail-'));
const DAY = 24 * 3600 * 1000;

async function call(base, method, route, body, as) {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(base + route, {
    method, headers: { ...(as && { 'x-gate-email': as }), ...(body && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }) },
    body: body && (raw ? body : JSON.stringify(body)),
  });
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}

test('a picture waits, only its recipient gets it, and then it is gone', async () => {
  const dir = tmp();
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: dir }, async (base) => {
    const as = (who) => (method, route, body) => call(base, method, route, body, who);
    const kid = as(KID), papa = as(PAPA), other = as(OTHER);
    assert.equal((await as(null)('GET', '/api/mailbox/inbox?key=' + K1)).status, 401);
    assert.deepEqual((await kid('GET', `/api/mailbox/keys?email=${PAPA}`)).body.keys, []);
    await papa('POST', '/api/register', { email: PAPA, holderPub: K2, noisePub: K1 });
    assert.deepEqual((await kid('GET', `/api/mailbox/keys?email=${PAPA}`)).body.keys, [K1]);

    const parts = [crypto.randomBytes(PART_BYTES), crypto.randomBytes(100)];
    const started = await kid('POST', '/api/mailbox/start', { to: PAPA, parts: 2, sealed: [{ noisePub: K1, data: 'c2VhbGVk' }] });
    assert.equal(started.status, 200);
    const at = (n) => `/api/mailbox/part?id=${started.body.id}&n=${n}`;
    assert.equal((await kid('POST', at(1), parts[1])).status, 409);
    assert.equal((await other('POST', at(0), parts[0])).status, 404);
    assert.deepEqual((await kid('POST', at(0), parts[0])).body, { ready: false });
    assert.deepEqual((await kid('POST', at(0), parts[0])).body, { ready: false }); // answer lost, sent again
    assert.deepEqual((await papa('GET', '/api/mailbox/inbox?key=' + K1)).body.items, []);
    assert.deepEqual((await kid('POST', at(1), parts[1])).body, { ready: true });

    assert.deepEqual((await other('GET', '/api/mailbox/inbox?key=' + K1)).body.items, []);
    assert.deepEqual((await papa('GET', '/api/mailbox/inbox?key=' + K2)).body.items, []);
    const [item] = (await papa('GET', '/api/mailbox/inbox?key=' + K1)).body.items;
    assert.equal(item.from, KID);
    assert.equal(item.sealed, 'c2VhbGVk');
    const read = (who, n) => who('GET', `/api/mailbox/read?key=${K1}&id=${item.id}&n=${n}`);
    assert.equal((await read(other, 0)).status, 404);
    for (const n of [0, 1]) assert.ok((await read(papa, n)).body.equals(parts[n]));
    assert.equal((await read(papa, 2)).status, 404);
    await other('POST', '/api/mailbox/done', { id: item.id, key: K1 });
    assert.equal((await read(papa, 0)).status, 200);
    await papa('POST', '/api/mailbox/done', { id: item.id, key: K1 });
    assert.equal((await read(papa, 0)).status, 404);
    assert.deepEqual(fs.readdirSync(dir), ['keys.json']);
  });
});

test('refused: strangers\' keys, oversized items and parts, no mailbox configured', async () => {
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: tmp() }, async (base) => {
    await call(base, 'POST', '/api/register', { email: PAPA, holderPub: K2, noisePub: K1 }, PAPA);
    const start = (body) => call(base, 'POST', '/api/mailbox/start', { to: PAPA, parts: 1, sealed: [{ noisePub: K1, data: 'x' }], ...body }, KID);
    assert.equal((await start({ sealed: [{ noisePub: K2, data: 'x' }] })).status, 409);
    assert.equal((await start({ sealed: [] })).status, 400);
    assert.equal((await start({ parts: 121 })).status, 413);
    assert.equal((await start({ parts: 0 })).status, 413);
    const { id } = (await start({})).body;
    assert.notEqual((await call(base, 'POST', `/api/mailbox/part?id=${id}&n=0`, Buffer.alloc(PART_BYTES + 1), KID)).status, 200);
    assert.equal((await call(base, 'GET', '/api/mailbox/keys?email=__proto__', null, KID)).status, 200);
  });
  await withBridge({}, async (base) => {
    assert.equal((await call(base, 'GET', '/api/mailbox/inbox', null, KID)).status, 503);
  });
});

test('survives a restart, forgets half uploads, old items and old devices', () => {
  const dir = tmp();
  let t = 1e12;
  const open = () => createMailbox({ dir, now: () => t });
  let m = open();
  m.sawKey(PAPA, 'h', K1);
  m.sawKey(PAPA, 'h', K2);
  const sealed = [K1, K2].map((noisePub) => ({ noisePub, data: 'x' }));
  const whole = m.start(KID, { to: PAPA, parts: 1, sealed }).id;
  m.part(KID, whole, 0, Buffer.from('body'));
  const half = m.start(KID, { to: PAPA, parts: 2, sealed }).id;
  m.part(KID, half, 0, Buffer.from('body'));
  m = open();
  assert.equal(m.inbox(PAPA, K1)[0].id, whole);
  assert.equal(m.read(PAPA, K1, whole, 0).toString(), 'body');
  assert.equal(fs.existsSync(path.join(dir, `${half}.bin`)), false);
  m.done(PAPA, K1, whole);
  assert.equal(m.inbox(PAPA, K1).length, 0);
  assert.equal(m.inbox(PAPA, K2).length, 1);
  t += 4 * DAY; // the second device never came
  assert.equal(m.inbox(PAPA, K2).length, 0);
  const late = m.start(KID, { to: PAPA, parts: 1, sealed }).id;
  assert.deepEqual(m.part(KID, late, 0, Buffer.from('x')), { ready: true });
  t += 31 * DAY;
  assert.equal(m.inbox(PAPA, K1).length, 0);
  t += 60 * DAY;
  assert.deepEqual(m.keysOf(PAPA), []);
});

test('paired devices share a key, and each of them gets everything', () => {
  let t = 1e12;
  const m = createMailbox({ dir: tmp(), now: () => t });
  const [PHONE, TABLET] = ['a'.repeat(32), 'b'.repeat(32)];
  const send = () => {
    const { id } = m.start(KID, { to: PAPA, parts: 1, sealed: [{ noisePub: K1, data: 'x' }] });
    m.part(KID, id, 0, Buffer.from('film'));
    return id;
  };
  const waits = (install) => m.inbox(PAPA, K1, install).length;
  m.sawKey(PAPA, 'h', K1, 'p1', PHONE);
  m.sawKey(PAPA, 'h', K1, 'p2', TABLET);
  const film = send();
  m.done(PAPA, K1, film, PHONE);
  m.done(PAPA, K1, film, PHONE); // said twice is still one device
  assert.deepEqual([waits(PHONE), waits(TABLET)], [0, 1]);
  assert.equal(m.read(PAPA, K1, film, 0, PHONE), null);
  assert.equal(m.read(PAPA, K1, film, 0, TABLET).toString(), 'film');
  m.done(PAPA, K1, film, TABLET);
  assert.equal(m.recipientOf(film), undefined); // gone

  m.done(PAPA, K1, send(), ''); // an older client names no installation
  assert.deepEqual([waits(PHONE), waits(TABLET)], [0, 0]);

  const kept = send();
  m.done(PAPA, K1, kept, PHONE);
  t += 4 * DAY;
  assert.equal(waits(TABLET), 0); // not for ever

  t += 31 * DAY; // the tablet is in a drawer
  m.sawKey(PAPA, 'h', K1, 'p1', PHONE);
  const last = send();
  m.done(PAPA, K1, last, PHONE);
  assert.equal(m.recipientOf(last), undefined);
});
