// The rules of reactions (reactions.js): which one counts, who may react, what is sent. With the real module and the real
// groups.js; the page, the storage and the mailbox around them are stand-ins. End to end: test/e2e/reactions.spec.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';
const HEART = '❤️', THUMB = '👍', PARTY = '🎉';
const DAY = 24 * 3600 * 1000;

// The pause between two items is not what is tested here.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms === 3000 ? 0 : ms, ...args);
const realNow = Date.now;
test.afterEach(() => { Date.now = realNow; });
const calm = () => new Promise((r) => realTimeout(r, 30));

const set = (...all) => { const s = new Set(all); return { has: (e) => s.has(e), add: (e) => s.add(e), remove: (e) => s.delete(e), all: () => [...s] }; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-reactions-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let count = 0;

// A device. rows: what its storage holds already.
async function person(email, { contacts = [], blocked = [], pins = [], kid = false, onlyContacts = false, rows = [] } = {}) {
  const home = path.join(dir, String(++count));
  fs.mkdirSync(home);
  const stub = (name, code) => fs.writeFileSync(path.join(home, name), `const w = globalThis.reactionWorlds[${count}];\n${code}`);
  fs.writeFileSync(path.join(home, 'package.json'), '{"type":"module"}');
  for (const f of ['reactions.js', 'groups.js', 'chatStore.js', 'texts.js']) fs.copyFileSync(path.join(ROOT, f), path.join(home, f));
  stub('identity.js', 'export const ensureWasmInit = async () => {};');
  stub('ui-dom.js', 'export const log = (m) => w.log.push(m);');
  stub('peer-keys.js', `export const sign = () => ({ holder: 'a'.repeat(64), sig: '' });
    export const signer = async (p) => p.holder; export const knows = () => true;`);
  stub('kid-store.js', 'export const kidMode = () => w.kid; export const mapFor = w.mapFor;');
  stub('contacts.js', `export const { myContacts, blockedEmails, simplePins, localSetFor } = w; export const onlyAcceptFromContacts = w.onlyContacts;
    export const mayCall = (e) => myContacts.has(e) && !blockedEmails.has(e);`);
  stub('chat-glue.js', 'export const dialerChatStore = w.store; export const deliverGroup = async () => {};');
  stub('mailbox.js', 'export const sendMailTo = (...args) => w.sendMailTo(...args);');
  const maps = new Map(), sets = new Map(), listeners = [];
  const w = {
    log: [], kid, onlyContacts, rows: [...rows], sent: [], full: false, missed: [], fail: null, clock: 1000,
    myContacts: set(...contacts), blockedEmails: set(...blocked), simplePins: set(...pins),
    localSetFor: (kind) => sets.get(kind) || sets.set(kind, set()).get(kind),
    mapFor: (kind) => {
      if (!maps.has(kind)) maps.set(kind, '{}');
      const all = () => JSON.parse(maps.get(kind));
      return { all, get: (k) => all()[k] || null, set: (k, v) => maps.set(kind, JSON.stringify({ ...all(), [k]: v })) };
    },
    async sendMailTo(identity, to, content) {
      if (w.fail) throw w.fail;
      const emails = to.map((r) => r.email);
      w.sent.push({ to: emails, ...content });
      return { sent: emails.filter((e) => !w.missed.includes(e)), missed: emails.filter((e) => w.missed.includes(e)) };
    },
    store: {
      nextSeqForSend: async () => ++w.clock,
      async record(m) {
        await null;
        if (w.full) throw Object.assign(new Error('full'), { notStored: true });
        const same = m.received && w.rows.find((r) => r.peerEmail === m.peerEmail && r.seq === m.seq && r.from === m.from);
        if (same) return { ...same, known: true };
        const row = { ts: Date.now(), ...m };
        w.rows.push(row);
        return row;
      },
      history: async (chat) => w.rows.filter((r) => r.peerEmail === chat),
      pendingOutbox: async (chat) => w.rows.filter((r) => r.peerEmail === chat && r.pending),
      async markDelivered(chat, seq, { todo = [], final = true } = {}) {
        for (const r of w.rows) if (r.peerEmail === chat && r.seq === seq) Object.assign(r, { todo, pending: !final });
      },
      holds: async (chat, seq, from) => w.rows.some((r) => r.peerEmail === chat && r.seq === seq && r.from === from),
      drop: async (chat, seqs) => { w.rows = w.rows.filter((r) => !(r.peerEmail === chat && r.from === 'me' && seqs.includes(r.seq))); },
      onMessage: (fn) => listeners.push(fn),
    },
    sync: (row) => { for (const fn of listeners) fn(row); },
    stored: (chat) => w.rows.filter((r) => r.peerEmail === `reactions:${chat}`),
    waiting: () => w.rows.filter((r) => r.peerEmail === 'reactions-out' && r.pending),
  };
  (globalThis.reactionWorlds ||= {})[count] = w;
  const g = await import(path.join(home, 'groups.js'));
  g.setupGroups({ email });
  const r = await import(path.join(home, 'reactions.js'));
  r.setupReactions({ email });
  return { r, g, w };
}

let numbers = 5000;
const item = (fields) => ({ ts: 1, about: 'react', react: { n: ++numbers, author: MAMA, seq: 7, emoji: HEART, at: 100, ...fields } });
const mine = (seq = 7, chat = OMA) => ({ peerEmail: chat, from: 'me', seq, ts: 1, text: 'Hallo' });
const theirs = (seq = 9, chat = OMA) => ({ peerEmail: chat, from: 'peer', seq, ts: 1, text: 'Hallo' });
const seen = (p, message) => p.r.reactionsTo(message).map((x) => [x.emoji, x.people, x.mine]);
const state = (members, owner = MAMA) => ({ id: 'a'.repeat(32), v: 100, name: 'Familie', emoji: '👪', owner, members: [...members].sort(), proof: { holder: 'a'.repeat(64), sig: '' } });

test('whatever the order of arrival, the latest counts; the same time is settled by the emoji', async () => {
  const all = [item({ emoji: HEART, at: 1 }), item({ emoji: THUMB, at: 2 }), item({ emoji: '', at: 3 })];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const order of orders) {
    const mama = await person(MAMA, { contacts: [OMA] });
    for (const i of order) await mama.r.takeReaction(OMA, all[i]);
    assert.deepEqual(seen(mama, mine()), [], order.join());
    await mama.r.takeReaction(OMA, item({ emoji: PARTY, at: 4 }));
    assert.deepEqual(seen(mama, mine()), [[PARTY, [OMA], false]]);
  }
  const equal = [item({ emoji: HEART, at: 5 }), item({ emoji: THUMB, at: 5 })];
  const results = [];
  for (const [a, b] of [equal, [...equal].reverse()]) {
    const mama = await person(MAMA, { contacts: [OMA] });
    await mama.r.takeReaction(OMA, a); await mama.r.takeReaction(OMA, b);
    results.push(seen(mama, mine()));
  }
  assert.deepEqual(results[0], results[1]);
});

test('a duplicate and a replay write nothing; the state is there again after a reload', async () => {
  const mama = await person(MAMA, { contacts: [OMA], rows: [mine()] });
  const heart = item({ at: 1 }), thumb = item({ emoji: THUMB, at: 2 });
  assert.equal(await mama.r.takeReaction(OMA, heart), OMA);
  assert.equal(await mama.r.takeReaction(OMA, thumb), OMA);
  assert.equal(await mama.r.takeReaction(OMA, thumb), null);
  assert.equal(await mama.r.takeReaction(OMA, heart), null);
  assert.equal(mama.w.stored(OMA).length, 2);
  const again = await person(MAMA, { contacts: [OMA], rows: mama.w.rows });
  assert.deepEqual(seen(again, mine()), []); // not loaded yet
  await again.r.loadReactions(OMA);
  assert.deepEqual(seen(again, mine()), [[THUMB, [OMA], false]]);
});

test('a reaction may come before its message, and says so only for a message this device has', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  assert.equal(await mama.r.takeReaction(OMA, item()), null);
  assert.deepEqual(seen(mama, mine()), [[HEART, [OMA], false]]);
});

test('anything malformed is ignored without an exception', async () => {
  const mama = await person(MAMA, { contacts: [OMA, MAMA] });
  const wrong = [{ emoji: '🍺' }, { emoji: '❤' }, { emoji: null }, { emoji: [HEART] }, { seq: '7' }, { seq: -1 }, { seq: 1.5 }, { seq: 2 ** 53 }, { n: '1' }, { n: -1 }, { n: null },
    { at: 0 }, { at: 1.5 }, { at: 1e300 }, { at: '5' }, { at: NaN }, { author: 'Mama@x.com' }, { author: OMA }, { author: 'mama' }, { author: null }, { author: [MAMA] },
    { author: `${'x'.repeat(250)}@x.com` }];
  for (const fields of wrong) assert.equal(await mama.r.takeReaction(OMA, item(fields)), null, JSON.stringify(fields));
  assert.equal(await mama.r.takeReaction(OMA, { ts: 1, about: 'react', react: [] }), null);
  assert.equal(await mama.r.takeReaction(MAMA, item({ author: OMA })), null); // nobody is oneself
  assert.equal(mama.w.rows.length, 0);
});

test('private: only the other person, only for my messages', async () => {
  const mama = await person(MAMA, { contacts: [OMA, PAPA], blocked: [PAPA] });
  await mama.r.takeReaction(EVIL, item());
  await mama.r.takeReaction(PAPA, item());
  await mama.r.takeReaction(OMA, item({ author: PAPA }));
  assert.equal(mama.w.rows.length, 0);
  assert.equal(mama.r.canReact(theirs()), true);
  for (const m of [mine(), theirs(9, EVIL), theirs(9, PAPA), { ...theirs(), corrupted: true }, { ...theirs(), seq: undefined }, theirs('9'), { ...theirs(), text: '👪 Familie: \u2063Hallo' }]) {
    assert.equal(mama.r.canReact(m), false);
    await assert.rejects(mama.r.react(m, HEART));
  }
  await assert.rejects(mama.r.react(theirs(), '🍺'));
  await assert.rejects(mama.r.react(theirs(), ''));
  // blocked later: what is there disappears, and comes back with the person
  await mama.r.takeReaction(OMA, item());
  mama.w.blockedEmails.add(OMA);
  assert.deepEqual(seen(mama, mine()), []);
  mama.w.blockedEmails.remove(OMA);
  assert.deepEqual(seen(mama, mine()), [[HEART, [OMA], false]]);
});

test('group: members only, now and in a group that is shown here', async () => {
  const oma = await person(OMA, { contacts: [MAMA] });
  const group = state([MAMA, PAPA, OMA]);
  const from = (who, g, fields) => oma.r.takeReaction(who, { ...item(fields), group: g });
  assert.equal(await from(EVIL, group), null);
  assert.equal(oma.w.rows.filter((r) => r.peerEmail.startsWith('reactions:')).length, 0);
  await from(PAPA, group);
  const [{ address }] = oma.g.allGroups();
  const message = { ...theirs(7, address), author: MAMA };
  assert.deepEqual(seen(oma, message), [[HEART, [PAPA], false]]);
  await from(MAMA, { ...state([MAMA, OMA]), v: 200 }, { author: PAPA }); // Papa is taken out
  await from(PAPA, group, { emoji: THUMB, at: 200 });
  assert.deepEqual(seen(oma, message), [[HEART, [PAPA], false]]);
  // a stranger's group is not kept, nor is a group reaction as a private one
  await from(EVIL, { ...state([EVIL, OMA], EVIL), id: 'b'.repeat(32) }, { author: OMA });
  assert.equal(oma.w.rows.filter((r) => r.peerEmail.startsWith('reactions:')).length, 2);
  assert.equal(await oma.r.react(message, THUMB), THUMB);
  await calm();
  assert.deepEqual(oma.w.sent.map((s) => [s.to, s.group.v, s.react.author, s.react.seq]), [[[MAMA], 200, MAMA, 7]]);
  assert.deepEqual(seen(oma, message), [[HEART, [PAPA], false], [THUMB, [OMA], true]]);
});

test('a child: only contacts and allowed groups, in both directions', async () => {
  const kid = await person(KID, { contacts: [MAMA], kid: true });
  const group = state([MAMA, EVIL, KID]);
  const from = (who, fields) => kid.r.takeReaction(who, { ...item({ author: KID, ...fields }), group });
  assert.equal(await from(MAMA), null); // nobody has allowed the group yet
  const [{ address }] = kid.g.allGroups();
  const own = { ...mine(7, address), author: KID }, hers = { ...theirs(9, address), author: MAMA };
  kid.w.rows.push(own);
  assert.equal(kid.r.canReact(hers), false);
  kid.w.simplePins.add(address);
  assert.equal(kid.r.canReact(hers), true);
  assert.equal(kid.r.canReact({ ...hers, author: EVIL }), false);
  assert.equal(await from(EVIL), null);
  assert.equal(await from(MAMA, { emoji: THUMB, at: 101 }), address);
  assert.deepEqual(seen(kid, own), [[THUMB, [MAMA], false]]);
  await kid.r.react(hers, HEART);
  await calm();
  assert.deepEqual(kid.w.sent.map((s) => s.to), [[MAMA]]);
  kid.w.myContacts.add(EVIL); // now that somebody has added the person
  assert.equal(seen(kid, own).length, 2);
});

test('cards for the child: what others put on its own messages, while it is there', async () => {
  const kid = await person(KID, { contacts: [OMA], kid: true, rows: [mine(7), theirs(9)] });
  const card = item({ author: KID });
  card.ts = 50;
  assert.equal(await kid.r.takeReaction(OMA, card), OMA);
  const rows = await kid.w.store.history(OMA);
  assert.deepEqual(kid.r.cardsIn(rows), [{ reaction: HEART, by: OMA, peerEmail: OMA, ts: 50, message: rows[0] }]);
  assert.equal(await kid.r.takeReaction(OMA, item({ author: KID, at: 101 })), null); // the same heart is no news
  await kid.r.takeReaction(OMA, item({ author: KID, emoji: '', at: 102 }));
  assert.deepEqual(kid.r.cardsIn(rows), []);
});

test('tapping: set, change, take back, also twice at once and with a clock that is behind', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  const told = [];
  const stop = mama.r.onReaction((e) => told.push(e));
  assert.equal(await mama.r.react(theirs(), HEART), HEART);
  assert.deepEqual(seen(mama, theirs()), [[HEART, [MAMA], true]]);
  assert.equal(await mama.r.react(theirs(), THUMB), THUMB);
  assert.deepEqual(seen(mama, theirs()), [[THUMB, [MAMA], true]]);
  assert.deepEqual(await Promise.all([mama.r.react(theirs(), THUMB), mama.r.react(theirs(), THUMB)]), ['', THUMB]);
  Date.now = () => realNow() - 3600 * 1000;
  assert.equal(await mama.r.react(theirs(), THUMB), '');
  assert.deepEqual(seen(mama, theirs()), []);
  assert.equal(told.length, 5);
  assert.equal(mama.r.isSameMessage(theirs(), told[0]), true);
  assert.equal(mama.r.isSameMessage(mine(9), told[0]), false);
  stop();
  await mama.r.react(theirs(), HEART);
  assert.equal(told.length, 5);
});

test('own devices: rows from the store count, a row from outside does not', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  await mama.r.loadReactions(OMA);
  const text = JSON.stringify({ author: OMA, seq: 9, by: MAMA, emoji: HEART, at: 5 });
  mama.w.sync({ peerEmail: `reactions:${OMA}`, from: 'peer', seq: 1, ts: 1, text });
  mama.w.sync({ peerEmail: `reactions:${OMA}`, from: 'me', seq: 1, ts: 1, text: '{broken' });
  mama.w.sync({ peerEmail: `reactions:${OMA}`, from: 'me', seq: 1, ts: 1, text: 'null' });
  assert.deepEqual(seen(mama, theirs()), []);
  mama.w.sync({ peerEmail: `reactions:${OMA}`, from: 'me', seq: 1, ts: 1, text });
  assert.deepEqual(seen(mama, theirs()), [[HEART, [MAMA], true]]);
  assert.deepEqual(mama.r.reactionAddresses(), [`reactions:${OMA}`]);
  const other = await person(MAMA, { contacts: [OMA], rows: [{ peerEmail: `reactions:${OMA}`, from: 'peer', seq: 1, ts: 1, text }] });
  await other.r.loadReactions(OMA);
  assert.deepEqual(seen(other, theirs()), []);
});

test('two people hit the same number: both stay', async () => {
  const mama = await person(MAMA, { contacts: [OMA, PAPA] });
  const group = state([MAMA, PAPA, OMA]);
  for (const [who, emoji] of [[PAPA, HEART], [OMA, THUMB]]) await mama.r.takeReaction(who, { ...item({ n: 77, emoji }), group });
  const [{ address }] = mama.g.allGroups();
  assert.deepEqual(mama.w.stored(address).map((r) => r.seq), [77, 78]);
  const again = await person(MAMA, { contacts: [OMA, PAPA], rows: mama.w.rows });
  await again.r.loadReactions(address);
  assert.equal(seen(again, { ...mine(7, address), author: MAMA }).length, 2);
});

test('storing fails: nothing is shown, the item waits, and the second try works', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  await mama.r.takeReaction(OMA, item({ at: 1 }));
  mama.w.full = true;
  const next = item({ emoji: THUMB, at: 2 });
  await assert.rejects(mama.r.takeReaction(OMA, next), { notStored: true });
  await assert.rejects(mama.r.react(theirs(), HEART), { notStored: true });
  assert.deepEqual(seen(mama, mine()), [[HEART, [OMA], false]]);
  assert.deepEqual(seen(mama, theirs()), []);
  mama.w.full = false;
  await mama.r.takeReaction(OMA, next);
  assert.deepEqual(seen(mama, mine()), [[THUMB, [OMA], false]]);
  assert.equal(await mama.r.react(theirs(), HEART), HEART);
});

test('what a later change has replaced is removed at the next start, what was taken back stays', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  const changes = [item({ at: 3, emoji: THUMB }), item({ at: 4, emoji: '' }), item({ seq: 8, at: 1 }), item({ seq: 8, at: 2, emoji: PARTY })];
  for (const change of changes) await mama.r.takeReaction(OMA, change);
  const outside = { peerEmail: `reactions:${OMA}`, from: 'peer', seq: 1, ts: 1, text: JSON.stringify({ author: MAMA, seq: 8, by: OMA, emoji: HEART, at: 9 }) };
  const again = await person(MAMA, { contacts: [OMA], rows: [outside, ...mama.w.rows.reverse()] }); // in any order
  await again.r.loadReactions(OMA);
  await calm();
  assert.deepEqual(again.w.stored(OMA).filter((r) => r.from === 'me').map((r) => JSON.parse(r.text).at).sort(), [2, 4]);
  assert.ok(again.w.rows.includes(outside));
  assert.deepEqual(seen(again, mine(8)), [[PARTY, [OMA], false]]);
  await again.r.takeReaction(OMA, changes[0]); // delivered once more
  assert.deepEqual(seen(again, mine(7)), []);
});

test('a dissolved group: nobody is left to react for', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  const address = `group:${'c'.repeat(32)}`;
  const message = { ...theirs(9, address), author: OMA };
  mama.w.mapFor('groups').set(address, state([MAMA, OMA]));
  assert.equal(mama.r.canReact(message), true);
  mama.w.mapFor('groups').set(address, state([MAMA]));
  assert.equal(mama.r.canReact(message), false);
  await assert.rejects(mama.r.react(message, HEART));
});

test('nobody can fill the storage: 200 a day from one person', async () => {
  const mama = await person(MAMA, { contacts: [OMA, PAPA] });
  for (let i = 1; i <= 230; i++) await mama.r.takeReaction(OMA, item({ seq: i }));
  assert.equal(mama.w.stored(OMA).length, 200);
  await mama.r.takeReaction(PAPA, item());
  assert.equal(mama.w.stored(PAPA).length, 1);
  Date.now = () => realNow() + DAY;
  await mama.r.takeReaction(OMA, item({ seq: 300 }));
  assert.equal(mama.w.stored(OMA).length, 201);
});

test('sending: five taps without a network become one item, and one replaced by another own device does not go out', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  mama.w.fail = new Error('no network');
  for (let i = 0; i < 5; i++) await mama.r.react(theirs(), HEART);
  await mama.r.react(theirs(10), HEART);
  await calm();
  assert.equal(mama.w.waiting().length, 2); // what is replaced goes away without a network as well
  const at = Date.now() + 1000;
  mama.w.sync({ peerEmail: `reactions:${OMA}`, from: 'me', seq: 1, ts: 1, text: JSON.stringify({ author: OMA, seq: 10, by: MAMA, emoji: THUMB, at }) });
  mama.w.fail = null;
  await mama.r.deliverReactions({ email: MAMA });
  assert.deepEqual(mama.w.sent.map((s) => [s.to, s.about, s.react.seq, s.react.emoji, s.group]), [[[OMA], 'react', 9, HEART, undefined]]);
  assert.equal(mama.w.waiting().length, 0);
});

test('sending: who has no mailbox gets it later, the others at once; after a week it is over', async () => {
  const oma = await person(OMA, { contacts: [MAMA, PAPA] });
  await oma.g.takeGroup(MAMA, state([MAMA, PAPA, OMA]));
  const [{ address }] = oma.g.allGroups();
  oma.w.missed = [PAPA];
  await oma.r.react({ ...theirs(9, address), author: MAMA }, HEART);
  await calm();
  assert.deepEqual(oma.w.waiting().map((r) => r.todo), [[PAPA]]);
  await oma.r.deliverReactions({ email: OMA }); // not again within the minute
  assert.equal(oma.w.sent.length, 1);
  Date.now = () => realNow() + 61 * 1000;
  await oma.r.deliverReactions({ email: OMA });
  assert.deepEqual(oma.w.sent.map((s) => s.to), [[MAMA, PAPA], [PAPA]]);
  oma.w.blockedEmails.add(PAPA);
  Date.now = () => realNow() + 3 * DAY;
  await oma.r.deliverReactions({ email: OMA });
  assert.equal(oma.w.sent.length, 2);
  assert.equal(oma.w.waiting().length, 1);
  Date.now = () => realNow() + 8 * DAY;
  await oma.r.deliverReactions({ email: OMA });
  assert.equal(oma.w.waiting().length, 0);
  assert.equal(oma.w.sent.length, 2);
});

test('sending: no room to note that one has gone: it does not go out again', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  const { markDelivered } = mama.w.store;
  mama.w.store.markDelivered = async () => { throw new Error('full'); };
  await mama.r.react(theirs(), HEART);
  await calm();
  mama.w.store.markDelivered = markDelivered;
  await mama.r.deliverReactions({ email: MAMA });
  assert.equal(mama.w.sent.length, 1);
});

test('sending: what was reported as failed does not go out, even if it cannot be cancelled', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  const { record, markDelivered } = mama.w.store;
  mama.w.store.record = (m) => (m.peerEmail === 'reactions-out' ? record(m) : Promise.reject(new Error('full')));
  mama.w.store.markDelivered = () => Promise.reject(new Error('full'));
  await assert.rejects(mama.r.react(theirs(), HEART));
  Object.assign(mama.w.store, { record, markDelivered });
  await mama.r.deliverReactions({ email: MAMA });
  assert.equal(mama.w.sent.length, 0);
  assert.deepEqual(seen(mama, theirs()), []);
});

test('sending: one refused header does not count for a member who only had to wait', async () => {
  const oma = await person(OMA, { contacts: [MAMA, PAPA] });
  await oma.g.takeGroup(MAMA, state([MAMA, PAPA, OMA]));
  const [{ address }] = oma.g.allGroups();
  oma.w.missed = [PAPA];
  await oma.r.react({ ...theirs(9, address), author: MAMA }, HEART); // Papa has to wait a minute now
  await calm();
  oma.w.missed = [];
  oma.w.fail = Object.assign(new Error('bad header'), { unfit: true });
  await oma.r.react({ ...theirs(10, address), author: MAMA }, HEART);
  await calm();
  assert.deepEqual(oma.w.waiting().map((r) => r.todo), [[PAPA], [PAPA]]);
  oma.w.fail = null;
  Date.now = () => realNow() + 61 * 1000;
  await oma.r.deliverReactions({ email: OMA });
  assert.deepEqual(oma.w.sent.slice(1).map((s) => [s.to, s.react.seq]), [[[PAPA], 9], [[PAPA], 10]]);
});

test('sending: at most 40 a day to one person, and one that can never go does not hold up the next', async () => {
  const mama = await person(MAMA, { contacts: [OMA] });
  mama.w.fail = Object.assign(new Error('bad header'), { unfit: true });
  await mama.r.react(theirs(1000), HEART);
  await calm();
  assert.equal(mama.w.waiting().length, 0);
  mama.w.fail = null;
  for (let i = 1; i <= 45; i++) await mama.r.react(theirs(i), HEART);
  while (mama.w.sent.length < 40) await calm();
  await calm();
  assert.equal(mama.w.sent.length, 40);
  assert.equal(mama.w.waiting().length, 5);
  Date.now = () => realNow() + DAY;
  await mama.r.deliverReactions({ email: MAMA });
  assert.equal(mama.w.waiting().length, 0);
});
