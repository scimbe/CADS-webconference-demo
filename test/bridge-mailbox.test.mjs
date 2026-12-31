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
  assert.equal(m.part(KID, late, 0, Buffer.from('x')).ready, true);
  t += 31 * DAY;
  assert.equal(m.inbox(PAPA, K1).length, 0);
  t += 60 * DAY;
  assert.deepEqual(m.keysOf(PAPA), []);
});

test('paired devices share a key, and each of them gets everything', () => {
  let t = 1e12;
  const dir = tmp();
  const m = createMailbox({ dir, now: () => t });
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
  assert.equal(fs.existsSync(path.join(dir, `${film}.bin`)), false);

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
  assert.equal(fs.existsSync(path.join(dir, `${last}.bin`)), false);
});

const MAMA = 'mama@x.com', OMA = 'oma@x.com';
const TAG = 'c'.repeat(32);
const to = (email, noisePub, tag) => ({ email, sealed: [{ noisePub, data: `for ${email}` }], tag });
const bodies = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.bin'));

test('a message to a group: uploaded once, stored once, everybody picks up their own', () => {
  const dir = tmp();
  let m = createMailbox({ dir });
  m.sawKey(PAPA, 'h', K1);
  m.sawKey(OMA, 'h', K2);
  const { id, refused } = m.start(KID, { to: [to(PAPA, K1, TAG), to(OMA, K2), to(MAMA, K1)], parts: 2 });
  assert.deepEqual(refused, [MAMA]); // never opened the app
  assert.deepEqual(m.part(KID, id, 0, Buffer.from('eins')), { ready: false });
  assert.deepEqual([m.inbox(PAPA, K1), m.inbox(OMA, K2)], [[], []]);
  const { ready, stored } = m.part(KID, id, 1, Buffer.from('zwei'));
  assert.ok(ready);
  assert.deepEqual(stored, [{ to: PAPA, tag: TAG, quiet: false }, { to: OMA, tag: undefined, quiet: false }]);
  assert.equal(new Set(bodies(dir).map((f) => fs.statSync(path.join(dir, f)).ino)).size, 1);
  assert.ok(!fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes(TAG)), 'the tag is not kept');

  m = createMailbox({ dir }); // restarted
  const [papa] = m.inbox(PAPA, K1), [oma] = m.inbox(OMA, K2);
  assert.deepEqual([papa.sealed, oma.sealed], [`for ${PAPA}`, `for ${OMA}`]);
  assert.equal(m.read(PAPA, K1, oma.id, 0), null);
  m.done(PAPA, K1, papa.id);
  assert.equal(m.read(OMA, K2, oma.id, 0) + '|' + m.read(OMA, K2, oma.id, 1), 'eins|zwei');
  m.done(OMA, K2, oma.id);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith('keys')), []);
});

test('a group: bad lists are refused, and if nobody can be reached the answer says why', () => {
  const m = createMailbox({ dir: tmp() });
  m.sawKey(PAPA, 'h', K1);
  const start = (list) => m.start(KID, { to: list, parts: 1 }).status;
  assert.equal(start([]), 400);
  assert.equal(start([to(PAPA, K1), to(PAPA, K1)]), 400);
  assert.equal(start([to(PAPA, K1, 'Familie')]), 400);
  assert.equal(start([null]), 400);
  assert.equal(start(Array.from({ length: 21 }, (_, i) => to(`p${i}@x.com`, K1))), 400);
  assert.equal(start([to(OMA, K2)]), 409);
});

test('locking a device while a message to the group is uploaded takes it away from that person only', () => {
  const dir = tmp();
  const m = createMailbox({ dir });
  m.sawKey(PAPA, 'h', K1, 'stolen');
  m.sawKey(OMA, 'h', K2, 'tablet');
  const both = m.start(KID, { to: [to(PAPA, K1), to(OMA, K2)], parts: 1 }).id;
  const papaOnly = m.start(KID, { to: PAPA, parts: 1, sealed: [{ noisePub: K1, data: 'x' }] }).id;
  m.dropPass(PAPA, 'stolen', () => false);
  assert.deepEqual(m.part(KID, both, 0, Buffer.from('x')).stored.map((s) => s.to), [OMA]);
  assert.equal(m.part(KID, papaOnly, 0, Buffer.from('x')).status, 409); // the sender asks for the keys again
  m.sawKey(PAPA, 'h', K1, 'new');
  assert.deepEqual(m.inbox(PAPA, K1), []);
  assert.equal(m.read(OMA, K2, m.inbox(OMA, K2)[0].id, 0).toString(), 'x');
  assert.equal(bodies(dir).length, 1);
});

test('a group message that cannot be stored reaches nobody, and the last part can come again', () => {
  const dir = tmp();
  const m = createMailbox({ dir });
  m.sawKey(PAPA, 'h', K1);
  m.sawKey(OMA, 'h', K2);
  const { id } = m.start(KID, { to: [to(PAPA, K1), to(OMA, K2)], parts: 1 });
  const link = fs.linkSync, copy = fs.copyFileSync;
  fs.linkSync = fs.copyFileSync = () => { throw new Error('disk full'); };
  try { assert.throws(() => m.part(KID, id, 0, Buffer.from('x'))); } finally { fs.linkSync = link; fs.copyFileSync = copy; }
  assert.deepEqual([m.inbox(PAPA, K1), m.inbox(OMA, K2)], [[], []]);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.json')), ['keys.json']);
  fs.linkSync = () => { throw new Error('no links here'); };
  try { assert.equal(m.part(KID, id, 0, Buffer.from('x')).stored.length, 2); } finally { fs.linkSync = link; }
  assert.deepEqual(m.part(KID, id, 0, Buffer.from('x')), { ready: true, again: true });
  m.done(PAPA, K1, m.inbox(PAPA, K1)[0].id);
  assert.equal(m.read(OMA, K2, m.inbox(OMA, K2)[0].id, 0).toString(), 'x');
});

test('a group message over HTTP, larger than an ordinary request may be; an empty body is a clean 400', async () => {
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: tmp() }, async (base) => {
    const people = Array.from({ length: 20 }, (_, i) => `p${i}@x.com`);
    for (const p of people) await call(base, 'POST', '/api/register', { email: p, holderPub: K2, noisePub: K1 }, p);
    const data = 'x'.repeat(4096);
    const list = people.map((p) => ({ email: ` ${p.toUpperCase()}`, sealed: [{ noisePub: K1, data }], tag: TAG }));
    const { status, body } = await call(base, 'POST', '/api/mailbox/start', { to: list, parts: 1, quiet: true }, KID);
    assert.equal(status, 200);
    assert.deepEqual(body.refused, []);
    assert.deepEqual((await call(base, 'POST', `/api/mailbox/part?id=${body.id}&n=0`, Buffer.from('hallo'), KID)).body, { ready: true });
    for (const p of [people[0], people[19]]) assert.equal((await call(base, 'GET', `/api/mailbox/inbox?key=${K1}`, null, p)).body.items[0].from, KID);
    assert.equal((await call(base, 'POST', '/api/mailbox/start', null, KID)).status, 400);
    assert.deepEqual(Object.keys((await call(base, 'POST', '/api/mailbox/start', { to: PAPA, parts: 1, sealed: [] }, KID)).body), ['error']);
    const old = (await call(base, 'POST', '/api/mailbox/start', { to: people[0], parts: 1, sealed: [{ noisePub: K1, data: 'x' }] }, KID)).body;
    assert.deepEqual(Object.keys(old), ['id']); // the answer older pages know
  });
});

test('what a client cannot store just now does not hold back the rest', async () => {
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: tmp() }, async (base) => {
    await call(base, 'POST', '/api/register', { email: PAPA, holderPub: K2, noisePub: K1 }, PAPA);
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const { id } = (await call(base, 'POST', '/api/mailbox/start', { to: PAPA, parts: 1, sealed: [{ noisePub: K1, data: 'x' }] }, KID)).body;
      await call(base, 'POST', `/api/mailbox/part?id=${id}&n=0`, Buffer.from('x'), KID);
      ids.push(id);
    }
    const next = async (skip) => (await call(base, 'GET', `/api/mailbox/inbox?key=${K1}&skip=${skip}`, null, PAPA)).body.items.map((i) => i.id);
    const seen = [];
    for (let i = 0; i < 3; i++) seen.push(...await next(seen.join()));
    assert.deepEqual([...seen].sort(), [...ids].sort());
    assert.deepEqual(await next(seen.join()), []);
    assert.equal((await next('')).length, 1); // still there
  });
});

test('one sender cannot fill a mailbox or the whole store, and texts still arrive when films fill the rest', () => {
  let t = 1e12;
  const names = Array.from({ length: 12 }, (_, i) => `p${i}@x.com`);
  const fresh = () => {
    const m = createMailbox({ dir: tmp(), now: () => t });
    for (const p of [PAPA, ...names]) m.sawKey(p, 'h', K1);
    return m;
  };
  const start = (m, from, whom, parts) => m.start(from, { to: whom, parts, sealed: [{ noisePub: K1, data: 'x' }] });
  // begun, but not one byte sent
  let m = fresh();
  let n = 0;
  for (const p of names) while (start(m, OTHER, p, 120).id) n++;
  assert.equal(n, 8);
  assert.equal(start(m, OTHER, PAPA, 120).status, 429);
  assert.ok(start(m, KID, names[0], 120).id);
  // complete, but tiny
  m = fresh();
  for (n = 0; ; n++) {
    const { id } = start(m, OTHER, PAPA, 1);
    if (!id) break;
    m.part(OTHER, id, 0, Buffer.from('x'));
  }
  assert.equal(n, 150);
  assert.ok(start(m, KID, PAPA, 120).id);
  // several people fill it with films: a text gets through, another film does not
  m = fresh();
  for (const from of [...names, KID]) while (start(m, from, PAPA, 120).id);
  assert.equal(start(m, MAMA, PAPA, 120).status, 507);
  assert.ok(start(m, MAMA, PAPA, 1).id);
});

test('quiet items, such as reactions, leave room for messages', () => {
  const m = createMailbox({ dir: tmp(), now: () => 1e12 });
  const people = Array.from({ length: 8 }, (_, i) => `p${i}@x.com`);
  for (const p of [PAPA, ...people]) m.sawKey(p, 'h', K1);
  const sealed = [{ noisePub: K1, data: 'x' }];
  const send = (from, quiet) => {
    const { id, status } = m.start(from, { to: [{ email: PAPA, sealed }], parts: 1, quiet });
    if (id) m.part(from, id, 0, Buffer.from('x'));
    return status || 200;
  };
  const fill = (from, quiet) => { let n = 0; while (send(from, quiet) === 200) n++; return n; };
  assert.equal(fill(KID, true), 75);
  assert.equal(send(KID, true), 507);
  assert.equal(fill(KID, false), 75); // as many messages as reactions
  // several people together: half of the mailbox stays for messages
  assert.equal(people.reduce((n, p) => n + fill(p, true), 0), 100);
  assert.equal(send(OTHER, false), 200);
});

test('a film that breaks off again and again does not lock its own sender out', () => {
  let t = 1e12;
  const dir = tmp();
  const m = createMailbox({ dir, now: () => t });
  m.sawKey(PAPA, 'h', K1);
  const film = () => m.start(KID, { to: PAPA, parts: 120, sealed: [{ noisePub: K1, data: 'x' }] });
  const first = film().id;
  while (film().id) t += 1000;
  t += 6 * 60 * 1000;
  assert.ok(film().id);
  assert.equal(m.part(KID, first, 0, Buffer.from('x')).status, 404); // the oldest made room
  assert.ok(!fs.existsSync(path.join(dir, `${first}.bin`)));
});

test('damaged items are set aside and do not get in the way of the others', async () => {
  const dir = tmp();
  const m = createMailbox({ dir });
  m.sawKey(PAPA, 'h', K1);
  const send = (text) => {
    const { id } = m.start(KID, { to: PAPA, parts: 1, sealed: [{ noisePub: K1, data: 'x' }] });
    m.part(KID, id, 0, Buffer.from(text));
    return id;
  };
  const short = send('halb'), noBody = send('weg'), whole = send('ganz');
  fs.truncateSync(path.join(dir, `${short}.bin`), 2); // power cut
  fs.rmSync(path.join(dir, `${noBody}.bin`));
  assert.equal(m.read(PAPA, K1, short, 0), null); // noticed while running
  assert.deepEqual(m.inbox(PAPA, K1).map((i) => i.id), [noBody]);
  ['null', '{}', '[]', '{"id":"x"}'].forEach((text, i) => fs.writeFileSync(path.join(dir, `${String(i).repeat(32)}.json`), text));
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: dir }, async (base) => {
    const { status, body } = await call(base, 'GET', `/api/mailbox/inbox?key=${K1}`, null, PAPA);
    assert.equal(status, 200);
    assert.equal(body.items[0].id, whole);
  });
  for (const id of [short, noBody, '0'.repeat(32), '3'.repeat(32)]) assert.ok(fs.existsSync(path.join(dir, `damaged-${id}.json`)), id);
});
