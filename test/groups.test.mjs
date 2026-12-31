// The rules of family groups (groups.js): whose word counts, and what a child sees. With the real module and real Ed25519
// signatures; the page, the storage and the mailbox around it are stand-ins. End to end: test/e2e/groups.spec.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';

const keys = new Map(); // holder (hex) -> private key
function identity(email) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const holderPub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  keys.set(holderPub, { publicKey, privateKey });
  return { email, holderPub };
}
const bytesOf = (kind, facts) => Buffer.from(JSON.stringify([kind, ...facts]));
const signAs = (id, kind, facts) => ({ holder: id.holderPub, sig: crypto.sign(null, bytesOf(kind, facts), keys.get(id.holderPub).privateKey).toString('hex') });
async function check(proof, kind, facts) {
  if (!proof?.holder) return null;
  const key = keys.get(proof.holder);
  return !!key && crypto.verify(null, bytesOf(kind, facts), key.publicKey, Buffer.from(proof.sig, 'hex')) && proof.holder;
}

const set = (...all) => { const s = new Set(all); return { has: (e) => s.has(e), add: (e) => s.add(e), remove: (e) => s.delete(e), all: () => [...s] }; };

// Everybody gets a copy of the module of their own, with an own surrounding.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-groups-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function person(id, { contacts = [], blocked = [], pins = [], kid = false, onlyContacts = false, known = {} } = {}) {
  const home = path.join(dir, String(++count));
  fs.mkdirSync(home);
  const stub = (name, code) => fs.writeFileSync(path.join(home, name), `const w = globalThis.worlds[${count}];\n${code}`);
  fs.writeFileSync(path.join(home, 'package.json'), '{"type":"module"}');
  for (const f of ['groups.js', 'chatStore.js']) fs.copyFileSync(path.join(ROOT, f), path.join(home, f));
  stub('identity.js', 'export const ensureWasmInit = async () => {};');
  stub('ui-dom.js', 'export const log = (m) => w.log.push(m);');
  stub('peer-keys.js', 'export const { sign, signer, knows } = w;');
  stub('kid-store.js', 'export const kidMode = () => w.kid; export const mapFor = w.mapFor;');
  stub('contacts.js', `export const { myContacts, blockedEmails, simplePins, localSetFor } = w; export const onlyAcceptFromContacts = w.onlyContacts;
    export const mayCall = (e) => myContacts.has(e) && !blockedEmails.has(e);`);
  stub('chat-glue.js', 'export const dialerChatStore = w.store; export const deliverGroup = async () => {};');
  const maps = new Map(), sets = new Map(), listeners = [];
  const w = {
    log: [], kid, onlyContacts, rows: [], changes: 0,
    sign: signAs, signer: check, knows: (me, email, holder) => !!holder && (known[email] || []).includes(holder),
    myContacts: set(...contacts), blockedEmails: set(...blocked), simplePins: set(...pins),
    localSetFor: (kind) => sets.get(kind) || sets.set(kind, set()).get(kind),
    mapFor: (kind) => {
      if (!maps.has(kind)) maps.set(kind, '{}');
      const all = () => JSON.parse(maps.get(kind));
      return { all, get: (k) => all()[k] || null, set: (k, v) => maps.set(kind, JSON.stringify({ ...all(), [k]: v })) };
    },
    store: {
      nextSeqForSend: async () => w.rows.length + 1,
      record: async (m) => { w.rows.push(m); return m; },
      history: async () => [],
      onMessage: (fn) => listeners.push(fn),
    },
    out: () => w.rows.filter((r) => r.peerEmail === 'groups-out').map((r) => ({ ...JSON.parse(r.text), todo: r.todo })),
    stored: () => w.rows.filter((r) => r.peerEmail === 'groups').map((r) => r.text),
    sync: (text, from = 'me') => { for (const fn of listeners) fn({ peerEmail: 'groups', from, text }); return new Promise((r) => setTimeout(r, 20)); },
  };
  (globalThis.worlds ||= {})[count] = w;
  const g = await import(path.join(home, 'groups.js'));
  g.setupGroups(id, { onChange: () => { w.changes++; } });
  return { g, w, id };
}
const signed = (id, fields) => {
  const s = { id: 'a'.repeat(32), v: 100, name: 'Familie', emoji: '👪', owner: id.email, ...fields };
  s.members = [...s.members].sort();
  s.proof = signAs(id, 'group', [s.id, s.v, s.name, s.emoji, s.owner, ...s.members]);
  return s;
};

test('create, change, remove: everybody concerned hears of it, also who was taken out', async () => {
  const mama = await person(identity(MAMA), { contacts: [PAPA, OMA] });
  const group = await mama.g.createGroup({ name: ' Familie ', emoji: '👪', members: ['Papa@x.com', OMA] });
  assert.equal(group.name, 'Familie');
  assert.deepEqual(group.members, [MAMA, OMA, PAPA]);
  assert.match(group.address, /^group:[0-9a-f]{32}$/);
  const [first] = mama.w.out();
  assert.deepEqual([first.about, first.todo.sort()], ['state', [OMA, PAPA]]);
  const less = await mama.g.changeGroup(group.address, { members: [PAPA] });
  assert.equal(less.name, 'Familie');
  assert.ok(less.v > group.v);
  assert.deepEqual(mama.w.out()[1].todo.sort(), [OMA, PAPA]);

  const oma = await person(identity(OMA), { contacts: [MAMA] });
  const hers = await oma.g.takeGroup(MAMA, first.state, 'state');
  assert.notEqual(hers.address, group.address); // nobody can tell from the address who shares a group
  assert.equal(oma.g.isMember(hers), true);
  const gone = await oma.g.takeGroup(MAMA, mama.w.out()[1].state, 'state');
  assert.equal(oma.g.isMember(gone), false);
  assert.equal(oma.g.listedGroups().length, 1); // the chat stays readable
  assert.equal(oma.g.shownGroups().length, 0);
  // an older state, late or sent again, changes nothing
  assert.equal(oma.g.isMember(await oma.g.takeGroup(MAMA, first.state)), false);
  assert.equal(oma.w.stored().length, 2);
});

test('wrong input is refused with a reason', async () => {
  const mama = await person(identity(MAMA));
  const code = (p) => p.then(() => null, (e) => e.code);
  assert.equal(await code(mama.g.createGroup({ name: ' ', emoji: '👪', members: [PAPA] })), 'name');
  assert.equal(await code(mama.g.createGroup({ name: 'x'.repeat(41), emoji: '👪', members: [PAPA] })), 'name');
  assert.equal(await code(mama.g.createGroup({ name: 'a\u2063b', emoji: '👪', members: [PAPA] })), 'name');
  assert.equal(await code(mama.g.createGroup({ name: 'Familie', emoji: '👪', members: [MAMA] })), 'name');
  assert.equal(await code(mama.g.createGroup({ name: 'Familie', emoji: '👪', members: Array.from({ length: 20 }, (_, i) => `p${i}@x.com`) })), 'size');
  assert.equal(await code(mama.g.createGroup({ name: 'Familie', emoji: '👪', members: Array.from({ length: 19 }, (_, i) => `${i}${'x'.repeat(70)}@x.com`) })), 'size');
  assert.equal(mama.w.rows.length, 0);
});

test('only the owner changes a group; a member passes a change on but cannot invent one', async () => {
  const m = identity(MAMA), p = identity(PAPA);
  const oma = await person(identity(OMA), { contacts: [MAMA, PAPA] });
  const v1 = signed(m, { members: [MAMA, PAPA, OMA] });
  const { address } = await oma.g.takeGroup(MAMA, v1);
  const name = () => oma.g.groupAt(address).name;
  await assert.rejects(oma.g.changeGroup(address, { name: 'Omas' }), { code: 'owner' });

  const forged = { ...signed(p, { owner: MAMA, v: 200, name: 'Papas', members: [MAMA, PAPA, OMA] }) };
  assert.equal((await oma.g.takeGroup(PAPA, forged)).name, 'Familie'); // his message counts, his state does not
  assert.equal(await oma.g.takeGroup(PAPA, { ...v1, v: 300, name: 'Papas' }), null); // signature does not fit
  // the same id as his own: another group, also for somebody who has not heard of the real one yet
  const claimed = signed(p, { v: 300, name: 'Papas', members: [MAMA, PAPA, OMA] });
  assert.notEqual((await oma.g.takeGroup(PAPA, claimed)).address, address);
  const fresh = await person(identity(OMA), { contacts: [MAMA] });
  await fresh.g.takeGroup(PAPA, claimed);
  assert.equal((await fresh.g.takeGroup(MAMA, v1)).name, 'Familie');
  assert.deepEqual(fresh.g.listedGroups().map((g) => g.owner), [MAMA]);
  assert.equal(name(), 'Familie');
  await oma.g.takeGroup(PAPA, signed(m, { v: 200, name: 'Neu', members: [MAMA, PAPA, OMA] }));
  assert.equal(name(), 'Neu');
  // the owner has a new phone, and with it a new key
  await oma.g.takeGroup(MAMA, signed(identity(MAMA), { v: 300, name: 'Neuer', members: [MAMA, PAPA, OMA] }));
  assert.equal(name(), 'Neuer');
  // two of her devices at once: everybody ends up with the same one
  const a = signed(m, { v: 400, name: 'A', members: [MAMA, PAPA, OMA] }), b = signed(m, { v: 400, name: 'B', members: [MAMA, PAPA, OMA] });
  for (const [x, y] of [[a, b], [b, a]]) {
    const one = await person(identity(OMA), { contacts: [MAMA] });
    await one.g.takeGroup(MAMA, x);
    assert.equal((await one.g.takeGroup(MAMA, y)).name, 'B');
  }
});

test('a new phone takes an unsure state for the time being, the first sure one replaces it whatever its number', async () => {
  const m = identity(MAMA), e = identity(EVIL);
  const oma = await person(identity(OMA), { contacts: [MAMA] });
  const posed = signed(e, { owner: MAMA, v: 10 ** 15, name: 'Falsch', members: [MAMA, EVIL, OMA] });
  const taken = await oma.g.takeGroup(EVIL, posed);
  assert.equal(taken.via, EVIL);
  assert.equal(oma.g.listedGroups().length, 0); // vouched for by nobody she knows
  const real = await oma.g.takeGroup(MAMA, signed(m, { members: [MAMA, OMA] }));
  assert.deepEqual([real.name, real.via, real.members], ['Familie', null, [MAMA, OMA]]);
  assert.equal(oma.g.listedGroups().length, 1);

  // passed on by a member, with a key of the owner that is known here: sure at once
  const again = await person(identity(OMA), { contacts: [MAMA], known: { [MAMA]: [m.holderPub] } });
  assert.equal((await again.g.takeGroup(PAPA, signed(m, { members: [MAMA, PAPA, OMA] }))).via, null);
  // strangers cannot add anybody to a group they are not in themselves
  assert.equal(await again.g.takeGroup(EVIL, signed(m, { id: 'b'.repeat(32), members: [MAMA, OMA] })), null);
});

test('anything malformed is ignored without an exception', async () => {
  const m = identity(MAMA);
  const oma = await person(identity(OMA), { contacts: [MAMA] });
  const ok = { members: [MAMA, OMA] };
  const wrong = [null, 5, 'x', [], {}, signed(m, { ...ok, id: 'xyz' }), signed(m, { ...ok, id: { toString: 1 } }), signed(m, { ...ok, v: 0 }), signed(m, { ...ok, v: '5' }),
    signed(m, { ...ok, name: '' }), signed(m, { ...ok, name: 'a\nb' }), signed(m, { ...ok, name: ' ' }), signed(m, { ...ok, name: 'a\u2028b' }), signed(m, { ...ok, name: 'a\u202eb' }), signed(m, { ...ok, emoji: 'x'.repeat(17) }), signed(m, { members: [OMA] }),
    signed(m, { members: [MAMA, OMA, OMA] }), signed(m, { members: [MAMA, OMA, 'Papa@x.com'] }), signed(m, { members: [MAMA, OMA, 'a\n@x.com'] }),
    { ...signed(m, ok), members: 'mama@x.com' }, { ...signed(m, ok), members: [OMA, MAMA] }, { ...signed(m, ok), proof: { holder: m.holderPub, sig: 'zz' } }, { ...signed(m, ok), proof: undefined }, { ...signed(m, ok), proof: { holder: '' } }];
  for (const state of wrong) assert.equal(await oma.g.takeGroup(MAMA, state), null, JSON.stringify(state));
  assert.deepEqual(oma.g.allGroups(), []);
  assert.equal(oma.w.log.length, wrong.length);
});

test('a child: only allowed groups, only contacts, and nothing to change', async () => {
  const m = identity(MAMA);
  const kid = await person(identity(KID), { contacts: [MAMA, OMA], kid: true });
  const { address } = await kid.g.takeGroup(MAMA, signed(m, { members: [MAMA, OMA, KID, EVIL] }));
  assert.equal(kid.g.shownGroups().length, 0);
  assert.deepEqual(kid.g.rulesForApp(), { [address.slice(6)]: false });
  kid.w.simplePins.add(address);
  assert.equal(kid.g.shownGroups().length, 1);
  assert.deepEqual(kid.g.rulesForApp(), { [address.slice(6)]: true });
  assert.deepEqual(kid.g.recipientsOf(kid.g.groupAt(address)), [MAMA, OMA]);
  assert.deepEqual([MAMA, KID, EVIL].map(kid.g.authorShown), [true, true, false]);
  // somebody is added later: still nobody new for the child, and it is not told either
  await kid.g.takeGroup(MAMA, signed(m, { v: 200, members: [MAMA, OMA, KID, EVIL, 'noch@x.com'] }));
  assert.deepEqual(kid.g.recipientsOf(kid.g.groupAt(address)), [MAMA, OMA]);
  assert.deepEqual(kid.g.takeJoined(address), []);
  // a blocked contact is no contact, and without the owner among the contacts the group is gone
  kid.w.blockedEmails.add(OMA);
  assert.deepEqual(kid.g.recipientsOf(kid.g.groupAt(address)), [MAMA]);
  kid.w.myContacts.remove(MAMA);
  assert.equal(kid.g.shownGroups().length, 0);
  for (const act of [() => kid.g.createGroup({ name: 'x', emoji: '👪', members: [OMA] }), () => kid.g.changeGroup(address, { name: 'x' }), () => kid.g.leaveGroup(address), async () => kid.g.setMuted(address, true)]) {
    await assert.rejects(act, { code: 'kid' });
  }
  assert.equal(kid.w.out().length, 0);
  kid.w.kid = false; // a grown-up is there: now it is told
  assert.deepEqual(kid.g.takeJoined(address), ['noch@x.com']);
  assert.deepEqual(kid.g.takeJoined(address), []);
});

test('strangers cannot fill the storage with groups, and nobody can speak as oneself', async () => {
  const kid = await person(identity(KID), { contacts: [MAMA], kid: true });
  const group = (who, owner, i) => signed(who, { id: String(i).padStart(32, '0'), owner, members: [...new Set([who.email, owner, KID])] });
  const e = identity(EVIL);
  for (let i = 0; i < 15; i++) await kid.g.takeGroup(EVIL, group(e, EVIL, i));
  for (let i = 15; i < 30; i++) await kid.g.takeGroup(EVIL, group(e, MAMA, i)); // said to be Mama's
  assert.equal(kid.g.allGroups().length, 20);
  assert.equal((await kid.g.takeGroup(MAMA, group(identity(MAMA), MAMA, 99))).name, 'Familie');
  assert.deepEqual(kid.g.listedGroups().map((g) => g.id), ['99'.padStart(32, '0')]);
  // the child sees whatever is its own: a bridge must not be able to deliver something as that
  assert.equal(await kid.g.takeGroup(KID, group(identity(KID), KID, 100)), null);
});

test('leaving, dissolving, muting', async () => {
  const mama = await person(identity(MAMA), { contacts: [OMA, PAPA] });
  const made = await mama.g.createGroup({ name: 'Familie', emoji: '👪', members: [OMA, PAPA] });
  const oma = await person(identity(OMA), { contacts: [MAMA] });
  const { address } = await oma.g.takeGroup(MAMA, mama.w.out()[0].state, 'state');
  oma.g.setMuted(address, true);
  assert.deepEqual(oma.g.rulesForApp(), { [address.slice(6)]: false });
  await oma.g.leaveGroup(address);
  assert.equal(oma.g.listedGroups().length, 0);
  const [leave] = oma.w.out();
  assert.deepEqual([leave.about, leave.todo], ['leave', [MAMA]]);
  // a message that was on its way does not bring it back
  await oma.g.takeGroup(PAPA, mama.w.out()[0].state);
  assert.equal(oma.g.listedGroups().length, 0);

  assert.equal(await mama.g.takeGroup(EVIL, leave.state, 'leave') && mama.g.groupAt(made.address).members.length, 3); // not a member: nothing to leave
  await mama.g.takeGroup(OMA, leave.state, 'leave');
  assert.deepEqual(mama.g.groupAt(made.address).members, [MAMA, PAPA]);
  await oma.g.takeGroup(MAMA, mama.w.out()[1].state, 'state');
  assert.equal(oma.g.listedGroups().length, 0);
  await mama.g.changeGroup(made.address, { members: [PAPA, OMA] });
  await oma.g.takeGroup(MAMA, mama.w.out()[2].state, 'state');
  assert.equal(oma.g.listedGroups().length, 1); // taken in again

  await mama.g.leaveGroup(made.address);
  assert.deepEqual(mama.g.groupAt(made.address).members, [MAMA]);
  assert.deepEqual(mama.w.out()[3].todo.sort(), [OMA, PAPA]);
  mama.g.hideGroup(made.address);
  assert.equal(mama.g.listedGroups().length, 0);
});

test('own devices share groups through the store, and nothing goes round in circles', async () => {
  const m = identity(MAMA);
  const phone = await person(m, { contacts: [OMA] }), computer = await person(m, { contacts: [OMA] });
  const { address } = await phone.g.createGroup({ name: 'Familie', emoji: '👪', members: [OMA] });
  await computer.w.sync(phone.w.stored()[0]);
  assert.equal(computer.g.groupAt(address).name, 'Familie');
  assert.equal(computer.w.rows.length, 0);
  assert.equal(computer.w.changes, 1);
  await computer.w.sync('{broken');
  // not written by an own device: whoever put it there, nobody has checked the signature
  await computer.w.sync(JSON.stringify(signed(identity(EVIL), { members: [MAMA, EVIL] })), 'peer');
  await computer.w.sync(phone.w.stored()[0]);
  assert.equal(computer.w.changes, 1);
  assert.equal((await computer.g.changeGroup(address, { name: 'Wir' })).name, 'Wir');
  assert.deepEqual(computer.g.syncAddresses(), ['groups', address]);
});
