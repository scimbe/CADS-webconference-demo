// node --test test/*.test.mjs -- the bridge's state on disk: damaged files, backups, one sync file per account.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { withBridge } from './helpers/with-bridge.mjs';

const require = createRequire(import.meta.url);
const { loadJson, saveJson, isObject } = require('../bridge/state-file.js');
const { createSyncStore, mergeEntries } = require('../bridge/sync-store.js');
const { createDevicePasses } = require('../bridge/device-passes.js');
const { createMailbox } = require('../bridge/mailbox.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wc-state-'));
const row = (seq, over = {}) => ({ conversation: 'a->b', seq, from: 'me', ts: seq, kind: 'text', iv: [1], ciphertext: [seq], ...over });
const account = (rows, contacts = {}) => ({ nextRevision: rows.length + 1, messages: rows.map((r, i) => ({ ...r, rev: i + 1 })), contacts: { entries: contacts }, blocked: { entries: {} } });
const fileFor = (dir, email) => path.join(dir, 'sync-store.json.d', `${crypto.createHash('sha256').update(email).digest('hex')}.json`);
const push = (base, email, body) => fetch(`${base}/api/sync/push`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, ...body }) });
const pull = async (base, email, since = 0) => (await fetch(`${base}/api/sync/pull?email=${email}&since=${since}`)).json();

test('a damaged file is kept aside and the previous version used', () => {
  const file = path.join(tmp(), 'x.json');
  assert.equal(loadJson(file, isObject), undefined);
  saveJson(file, { v: 1 });
  saveJson(file, { v: 2 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(loadJson(`${file}.bak`, isObject), { v: 1 });
  fs.writeFileSync(file, '{"v":');
  assert.deepEqual(loadJson(file, isObject), { v: 1 });
  assert.deepEqual(loadJson(file, isObject), { v: 1 });
  const aside = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.damaged-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]), 'utf8'), '{"v":');
  // what was taken away on purpose does not come back from the backup
  saveJson(file, { v: 3 }, { forget: true });
  fs.writeFileSync(file, 'kaputt');
  assert.deepEqual(loadJson(file, isObject), { v: 3 });
});

test('a good .bak is used even if it cannot be copied back, and if the file itself is gone', (t) => {
  const file = path.join(tmp(), 'x.json');
  let damage = 0;
  const load = () => loadJson(file, isObject, () => { damage++; });
  const said = t.mock.method(console, 'error', () => {});
  assert.equal(load(), undefined);
  assert.deepEqual([damage, said.mock.callCount()], [0, 0]); // a first start is no damage
  saveJson(file, { v: 1 });
  saveJson(file, { v: 2 });

  fs.writeFileSync(file, 'kaputt');
  const copy = t.mock.method(fs, 'copyFileSync', () => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }); });
  assert.deepEqual(load(), { v: 1 });
  assert.equal(damage, 1);
  assert.equal(fs.existsSync(file), false);
  copy.mock.restore();

  // the next start
  said.mock.resetCalls();
  assert.deepEqual(load(), { v: 1 });
  assert.equal(damage, 2);
  assert.ok(said.mock.callCount() > 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1 });
});

test('an account of which only the .bak is left keeps its history', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'sync-store.json.d'));
  fs.writeFileSync(`${fileFor(dir, 'oma@x.com')}.bak`, JSON.stringify({ email: 'oma@x.com', store: 'before', ...account([row(1)]) }));
  const store = createSyncStore({ file: path.join(dir, 'sync-store.json') });
  assert.equal(store.get('oma@x.com').messages.length, 1);
  assert.notEqual(store.get('oma@x.com').store, 'before'); // its devices compare everything once
  store.flush();
});

test('a locked device stays locked when the pass file is damaged afterwards', () => {
  const file = path.join(tmp(), 'passes.json');
  const passes = createDevicePasses({ file });
  const signIn = () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const code = passes.handover('oma@x.com', crypto.createHash('sha256').update(verifier).digest('base64url'));
    return { headers: { cookie: passes.redeem(code, verifier, { headers: {} }).split(';')[0] } };
  };
  const stolen = signIn(), kept = signIn();
  const { id } = passes.of(stolen);
  passes.revoke((p) => p.id === id);
  fs.writeFileSync(file, 'kaputt');
  const again = createDevicePasses({ file });
  assert.equal(again.of(stolen), null);
  assert.equal(again.of(kept)?.email, 'oma@x.com');
});

test('the single sync file is taken over once, stays as it is, and what an older bridge adds to it later is merged', async () => {
  const dir = tmp();
  const old = path.join(dir, 'sync-store.json');
  const before = JSON.stringify({ 'oma@x.com': account([row(1), row(2)], { 'mama@x.com': { present: true, ts: 1 } }), 'kaputt@x.com': null, 'papa@x.com': account([row(1)]) });
  fs.writeFileSync(old, before, { mode: 0o644 });
  await withBridge({}, async (base) => {
    assert.deepEqual((await pull(base, 'oma@x.com')).messages.map((m) => [m.seq, m.rev]), [[1, 1], [2, 2]]);
    assert.equal((await pull(base, 'papa@x.com')).messages.length, 1);
    await push(base, 'oma@x.com', { messages: [row(3)] });
  }, { dir });
  assert.equal(fs.readFileSync(old, 'utf8'), before);
  assert.equal(fs.statSync(old).mode & 0o777, 0o600);
  // nothing is taken over twice
  let seen;
  await withBridge({}, async (base) => {
    const all = await pull(base, 'oma@x.com');
    assert.deepEqual(all.messages.map((m) => m.seq), [1, 2, 3]);
    seen = all.nextSince;
  }, { dir });
  // rolled back: the older bridge goes on from its own file
  fs.writeFileSync(old, JSON.stringify({ 'oma@x.com': account([row(1), row(2), row(9)], { 'papa@x.com': { present: true, ts: 5 } }) }));
  await withBridge({}, async (base) => {
    const all = await pull(base, 'oma@x.com');
    assert.deepEqual(all.messages.map((m) => m.seq), [1, 2, 3, 9]);
    assert.deepEqual((await pull(base, 'oma@x.com', seen)).messages.map((m) => m.seq), [9]); // a device that had everything asks for this one
    assert.deepEqual(Object.keys(all.contacts.entries).sort(), ['mama@x.com', 'papa@x.com']);
    assert.equal((await pull(base, 'papa@x.com')).messages.length, 1);
  }, { dir });
});

test('one damaged account file is that account\'s problem only', async () => {
  const dir = tmp();
  await withBridge({}, async (base) => {
    await push(base, 'oma@x.com', { messages: [row(1)] });
    await push(base, 'papa@x.com', { messages: [row(1)] });
  }, { dir });
  let before;
  await withBridge({}, async (base) => {
    await push(base, 'oma@x.com', { messages: [row(2)] });
    before = (await pull(base, 'oma@x.com')).store;
  }, { dir });
  fs.writeFileSync(`${fileFor(dir, 'oma@x.com')}.x`, fs.readFileSync(fileFor(dir, 'oma@x.com'), 'utf8').slice(0, -5));
  fs.renameSync(`${fileFor(dir, 'oma@x.com')}.x`, fileFor(dir, 'oma@x.com'));
  const log = {};
  await withBridge({}, async (base) => {
    assert.deepEqual((await pull(base, 'oma@x.com')).messages.map((m) => m.seq), [1]); // the version before
    assert.notEqual((await pull(base, 'oma@x.com')).store, before); // its devices compare everything once
    assert.equal((await pull(base, 'papa@x.com')).messages.length, 1);
    await push(base, 'fremd@x.com', { messages: [row(1)] });
  }, { dir, log });
  assert.ok(fs.readdirSync(path.join(dir, 'sync-store.json.d')).some((f) => f.includes('.damaged-')));
  assert.ok(!log.text.includes('ciphertext'));
});

test('only real changes are written, and only that account', async () => {
  const dir = tmp();
  const store = createSyncStore({ file: path.join(dir, 'sync-store.json') });
  for (const email of ['oma@x.com', 'papa@x.com']) { store.get(email).messages.push({ ...row(1), rev: 1 }); store.changed(email); }
  await new Promise((r) => setTimeout(r, 2500));
  const inode = (email) => fs.statSync(fileFor(dir, email)).ino;
  const [oma, papa] = [inode('oma@x.com'), inode('papa@x.com')];
  store.get('oma@x.com').messages.push({ ...row(2), rev: 2 });
  store.changed('oma@x.com');
  store.flush();
  assert.notEqual(inode('oma@x.com'), oma);
  assert.equal(inode('papa@x.com'), papa);
  assert.equal(createSyncStore({ file: path.join(dir, 'sync-store.json') }).get('oma@x.com').messages.length, 2);

  const contacts = { entries: { 'mama@x.com': { present: true, ts: 1 } } };
  await withBridge({}, (base) => push(base, 'papa@x.com', { contacts }), { dir });
  const once = inode('papa@x.com');
  assert.notEqual(once, papa);
  await withBridge({}, (base) => push(base, 'papa@x.com', { contacts }), { dir });
  assert.equal(inode('papa@x.com'), once);
});

test('a page of synced rows is limited in size, but a large row still goes out', async () => {
  const dir = tmp();
  const big = Array(700_000).fill(7); // 1.4 MB as JSON
  const rows = [row(1), row(2, { ciphertext: big }), row(3, { ciphertext: big }), row(4, { ciphertext: [...big, ...big] }), row(5)];
  fs.writeFileSync(path.join(dir, 'sync-store.json'), JSON.stringify({ 'oma@x.com': account(rows) }));
  await withBridge({}, async (base) => {
    const pages = [];
    for (let since = 0, page; (page = await pull(base, 'oma@x.com', since)).messages.length; since = page.nextSince) pages.push(page.messages.map((m) => m.seq));
    assert.deepEqual(pages, [[1, 2], [3], [4], [5]]);
  }, { dir });
});

const K1 = '1'.repeat(64), K2 = '2'.repeat(64);
test('locking a device retires its key and what waits for it, unless the key is used elsewhere', () => {
  const dir = tmp();
  const m = createMailbox({ dir });
  m.sawKey('oma@x.com', 'h1', K1, 'tablet');
  m.sawKey('oma@x.com', 'h2', K2, 'phone');
  const send = (...keys) => {
    const { id } = m.start('mama@x.com', { to: 'oma@x.com', parts: 1, sealed: keys.map((noisePub) => ({ noisePub, data: 'x' })) });
    m.part('mama@x.com', id, 0, Buffer.from('x'));
    return id;
  };
  send(K1);
  const both = send(K1, K2);
  m.dropPass('oma@x.com', 'tablet', (id) => id === 'phone');
  assert.deepEqual(m.keysOf('oma@x.com').map((k) => k.noisePub), [K2]);
  for (const box of [m, createMailbox({ dir })]) {
    assert.deepEqual(box.inbox('oma@x.com', K1), []);
    assert.deepEqual(box.inbox('oma@x.com', K2).map((i) => i.id), [both]);
  }
  assert.ok(!fs.readFileSync(path.join(dir, 'keys.json.bak'), 'utf8').includes(K1));

  m.sawKey('oma@x.com', 'h2', K2, 'paired'); // the same day, by another device with the same key
  m.dropPass('oma@x.com', 'phone', (id) => id === 'paired');
  assert.equal(m.keysOf('oma@x.com').length, 1);
  m.sawKey('oma@x.com', 'h2', K2); // and by a browser
  m.dropPass('oma@x.com', 'paired', () => false);
  assert.equal(m.keysOf('oma@x.com').length, 1);
});

test('locking through the bridge: nobody encrypts for that device any more; signing in again keeps its mail', async () => {
  const dir = tmp();
  const env = { WEBCONFERENCE_MAILBOX_DIR: path.join(dir, 'mail'), WEBCONFERENCE_DEVICE_PASSES_FILE: path.join(dir, 'passes.json') };
  await withBridge(env, async (base) => {
    const call = (route, body, cookie) => fetch(base + route, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'x-gate-email': 'oma@x.com', 'content-type': 'application/json', ...(cookie && { cookie }) } });
    const signIn = async (old) => {
      const verifier = crypto.randomBytes(32).toString('base64url');
      const { code } = await (await call('/api/device/handover', { challenge: crypto.createHash('sha256').update(verifier).digest('base64url') })).json();
      return (await call('/api/device/redeem', { code, verifier }, old)).headers.get('set-cookie').split(';')[0];
    };
    const keys = async () => (await (await call('/api/mailbox/keys?email=oma@x.com')).json()).keys;
    const register = (cookie) => call('/api/register', { email: 'oma@x.com', holderPub: K1, noisePub: K1 }, cookie);
    const first = await signIn();
    await register(first);
    const second = await signIn(first);
    assert.deepEqual(await keys(), [K1]);
    await register(second);
    const { devices } = await (await call('/api/device/list')).json();
    assert.equal(devices.length, 1);
    await call('/api/device/revoke', { id: devices[0].id });
    assert.deepEqual(await keys(), []);
  });
});

test('mailbox: a part that was written halfway is sent again whole, and unreadable items are kept aside', () => {
  const dir = tmp();
  const m = createMailbox({ dir });
  m.sawKey('oma@x.com', 'h', K1);
  const { id } = m.start('mama@x.com', { to: 'oma@x.com', parts: 2, sealed: [{ noisePub: K1, data: 'x' }] });
  m.part('mama@x.com', id, 0, Buffer.from('eins'));
  fs.appendFileSync(path.join(dir, `${id}.bin`), 'zw'); // the disk was full here
  fs.mkdirSync(path.join(dir, `${id}.json.tmp`)); // and still is when the item is to be finished
  assert.throws(() => m.part('mama@x.com', id, 1, Buffer.from('zwei')));
  assert.deepEqual(m.inbox('oma@x.com', K1), []);
  fs.rmdirSync(path.join(dir, `${id}.json.tmp`));
  assert.equal(m.part('mama@x.com', id, 1, Buffer.from('zwei')).ready, true);
  assert.equal(m.read('oma@x.com', K1, id, 0) + '|' + m.read('oma@x.com', K1, id, 1), 'eins|zwei');
  fs.writeFileSync(path.join(dir, `${id}.json`), '{');
  assert.deepEqual(createMailbox({ dir }).inbox('oma@x.com', K1), []);
  assert.ok(fs.existsSync(path.join(dir, `damaged-${id}.json`)) && fs.existsSync(path.join(dir, `damaged-${id}.bin`)));
});

test('encrypted content takes little memory and still goes out as it came', () => {
  const file = path.join(tmp(), 'sync-store.json');
  const old = { 'a@x.com': account([row(1, { ciphertext: [0, 127, 255] }), row(2, { ciphertext: [1, 256] })]) };
  fs.writeFileSync(file, JSON.stringify(old));
  const { messages } = createSyncStore({ file }).get('a@x.com');
  assert.ok(messages[0].ciphertext instanceof Uint8Array);
  assert.equal(JSON.stringify(messages), JSON.stringify(old['a@x.com'].messages)); // also what is no byte
  assert.equal(JSON.stringify(createSyncStore({ file }).get('a@x.com').messages), JSON.stringify(messages));
});

test('a restored backup, with file times in whole seconds, does not bring back what was dropped since', () => {
  const dir = tmp();
  const file = path.join(dir, 'sync-store.json');
  fs.writeFileSync(file, JSON.stringify({ 'a@x.com': account([row(1), row(2)]) }));
  const store = createSyncStore({ file });
  store.get('a@x.com').messages.shift(); // the oldest makes room, see /sync/push
  store.changed('a@x.com');
  store.flush();
  const seconds = Math.floor(fs.statSync(file).mtimeMs / 1000);
  fs.utimesSync(file, seconds, seconds);
  assert.deepEqual(createSyncStore({ file }).get('a@x.com').messages.map((m) => m.seq), [2]);
});

test('after a crash devices miss nothing that comes later, and are told to compare everything', async () => {
  const dir = tmp();
  const seqs = (page) => page.messages.map((m) => m.seq);
  await withBridge({}, (base) => push(base, 'oma@x.com', { messages: [row(1)] }), { dir });
  const copy = tmp(); // the disk as a crash would leave it: rows 2 and 3 were answered but not written
  let cursor, store;
  await withBridge({}, async (base) => {
    ({ store } = await pull(base, 'oma@x.com'));
    await push(base, 'oma@x.com', { messages: [row(2), row(3)] });
    cursor = (await pull(base, 'oma@x.com')).nextSince;
    fs.cpSync(dir, copy, { recursive: true });
  }, { dir });
  let after;
  await withBridge({}, async (base) => {
    await push(base, 'oma@x.com', { messages: [row(7), row(8)] });
    const page = await pull(base, 'oma@x.com', cursor);
    assert.deepEqual(seqs(page), [7, 8]);
    assert.notEqual(page.store, store);
    after = page.store;
  }, { dir: copy });
  // an ordinary restart changes nothing
  await withBridge({}, async (base) => assert.equal((await pull(base, 'oma@x.com')).store, after), { dir: copy });
  await withBridge({}, async (base) => {
    const page = await pull(base, 'oma@x.com');
    assert.equal(page.store, store);
    assert.deepEqual(seqs(page), [1, 2, 3]);
  }, { dir });
});

test('an account file from an older bridge does not make its devices compare everything', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'sync-store.json.d'));
  fs.writeFileSync(fileFor(dir, 'oma@x.com'), JSON.stringify({ email: 'oma@x.com', ...account([row(1)]) }));
  const open = () => createSyncStore({ file: path.join(dir, 'sync-store.json') }).get('oma@x.com');
  assert.equal(open().store, '0');
  assert.ok(open().nextRevision > 1e12);
});

test('a contact without a real time is not taken over, and gives way to one that has it', () => {
  const at = (ts) => ({ a: { present: true, ts } });
  for (const ts of [undefined, null, '9', NaN, Infinity, 1e300, Number.MAX_SAFE_INTEGER]) assert.equal(mergeEntries({}, at(ts)), false, String(ts));
  assert.equal(mergeEntries({}, { a: null }), false);
  const local = at('9');
  assert.equal(mergeEntries(local, at(5)), true);
  assert.equal(mergeEntries(local, at(5)), false);
  assert.deepEqual(local, at(5));
});

test('contact requests survive a restart until they are answered', async () => {
  const dir = tmp();
  const send = (base, route, body) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const waiting = async (base) => (await (await fetch(`${base}/api/contact-requests?email=oma@x.com`)).json()).requests.map((r) => r.fromEmail);
  await withBridge({}, async (base) => {
    for (const from of ['mama@x.com', 'mama@x.com', 'papa@x.com']) await send(base, '/api/contact-requests', { fromEmail: from, toEmail: 'Oma@x.com' });
    assert.equal((await send(base, '/api/contact-requests', { fromEmail: 'mama@x.com', toEmail: { a: 1 } })).status, 400);
  }, { dir });
  await withBridge({}, async (base) => {
    assert.deepEqual(await waiting(base), ['mama@x.com', 'papa@x.com']);
    await send(base, '/api/contact-requests/clear', { email: 'oma@x.com', fromEmail: 'mama@x.com' });
  }, { dir });
  await withBridge({}, async (base) => assert.deepEqual(await waiting(base), ['papa@x.com']), { dir });
});
