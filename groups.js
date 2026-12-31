// Family groups: who is in them, who may change them, and what a child sees of them.
//
// A group is a small state (id, version, name, emoji, owner, members), signed by its owner. Every group message carries
// the whole state in its sealed header, so a new phone, a lost item or a long absence repairs itself. Only the owner
// changes it, the highest version wins. The bridge learns neither name nor id: a group appears there as an address
// ("group:<32 hex>") that differs for every account.
//
// A child hears from and writes to the contacts on its own tablet only, whoever else the owner puts into the group. That
// is asked every time, never remembered.
import { isGroup, GROUP_MARK } from './chatStore.js';
import { ensureWasmInit } from './identity.js';
import { myContacts, blockedEmails, simplePins, onlyAcceptFromContacts, mayCall, localSetFor } from './contacts.js';
import { kidMode, mapFor } from './kid-store.js';
import { sign, signer, knows } from './peer-keys.js';
import { dialerChatStore, deliverGroup } from './chat-glue.js';
import { log } from './ui-dom.js';

const MAX_MEMBERS = 20;
const MOST_FROM_STRANGERS = 20; // groups of people who are no contacts here: they are kept, but must not fill the storage
const MAX_STATE_BYTES = 1400; // together with the longest file name it still fits into a sealed header
const GROUP_EMOJI = ['👪', '❤️', '🏡', '🎉', '⚽', '🐶', '🌈', '🎂'];
const STATES = 'groups';          // conversation with every state this account has seen; synced to the own devices
const GROUPS_OUT = 'groups-out';  // changes on their way to the members

let own = null;       // identity
let map = null;       // address -> state + {hidden?, joined?, via?}
let mutes = null;
let changed = () => {};

const lower = (email) => String(email).toLowerCase();
const factsOf = (g) => [g.id, g.v, g.name, g.emoji, g.owner, ...g.members];
const stateOf = ({ id, v, name, emoji, owner, members, proof }) => ({ id, v, name, emoji, owner, members, proof });
const sizeOf = (state) => new TextEncoder().encode(JSON.stringify(state)).length;
const refuse = (code) => Object.assign(new Error(`group: ${code}`), { code });

// The owner is part of it: a member who claims the same id as their own only gets another group, and cannot shut the real
// one out of a new phone.
async function addressOf({ id, owner }, email) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${id}:${owner}:${lower(email)}`)));
  return `group:${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
const tagOf = (address) => address.slice('group:'.length);

// Neither line breaks nor signs that turn the direction of the text: the name stands in questions to a grown-up.
const isText = (s, most) => typeof s === 'string' && s.trim() !== '' && s.length <= most
  && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(s) && !s.includes(GROUP_MARK);
const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+$/.test(s) && s === lower(s);
const validState = (g) => typeof g?.id === 'string' && /^[0-9a-f]{32}$/.test(g.id) && Number.isSafeInteger(g.v) && g.v > 0
  && isText(g.name, 40) && isText(g.emoji, 16) && Array.isArray(g.members) && g.members.length > 0 && g.members.length <= MAX_MEMBERS
  && g.members.every((e, i) => isEmail(e) && (i === 0 || g.members[i - 1] < e)) && g.members.includes(g.owner)
  && /^[0-9a-f]{64}$/.test(g.proof?.holder) && sizeOf(stateOf(g)) <= MAX_STATE_BYTES;

// ---- Looking

const groupFrom = (address, g) => ({ ...g, address, hidden: !!g.hidden, joined: g.joined || [], via: g.via || null });
const allGroups = () => Object.entries(map?.all() || {}).map(([address, g]) => groupFrom(address, g));
const groupAt = (address) => { const g = isGroup(address) && map?.get(address); return g ? groupFrom(address, g) : null; };
const isMember = (group) => group.members.includes(own.email);
const isMine = (group) => group.owner === own.email;
const trusted = (email) => email === own.email || mayCall(email);
const fromStranger = (g) => !trusted(g.via || g.owner);
const listedGroups = () => allGroups().filter((g) => !g.hidden && trusted(g.owner) && (!g.via || trusted(g.via)));
const shownGroups = () => listedGroups().filter((g) => isMember(g) && (!kidMode() || simplePins.has(g.address)));
const recipientsOf = (group) => group.members.filter((e) => e !== own.email && !blockedEmails.has(e) && (!kidMode() || myContacts.has(e)));
// Without an address: a row that cannot be read any more.
const authorShown = (email) => email === own?.email
  || (!!email && !blockedEmails.has(email) && ((!kidMode() && !onlyAcceptFromContacts) || myContacts.has(email)));
const isMuted = (address) => !!mutes?.has(address);
const syncAddresses = () => (map ? [STATES, ...Object.keys(map.all())] : []);

// For the app, which notifies while this client is not running: tag -> may it.
function rulesForApp() {
  const shown = new Set(shownGroups().map((g) => g.address));
  return Object.fromEntries(allGroups().map(({ address }) => [tagOf(address), shown.has(address) && !isMuted(address)]));
}

// ---- Taking over a state

function put(address, entry) {
  try { map.set(address, entry); } catch (e) { log(`group not kept (${e.message || e}); the next message brings it again`); }
}
const patch = (address, fields) => { const g = map.get(address); if (g) put(address, { ...g, ...fields }); };

// Compares and writes without a pause in between, or two items at once could undo each other. True if it is news.
function keep(address, state, via) {
  const known = map.get(address);
  if (known) {
    const surer = known.via && !via;
    const [now, then] = [state, known].map((g) => JSON.stringify(factsOf(g)));
    if (!surer && (state.v < known.v || (state.v === known.v && now <= then))) return false;
  }
  const fresh = known && !isMine(state) ? state.members.filter((e) => e !== own.email && !known.members.includes(e)) : [];
  const joined = [...new Set([...(known?.joined || []), ...fresh])].filter((e) => state.members.includes(e));
  put(address, {
    ...stateOf(state), ...(via && { via }), ...(joined.length && { joined }),
    ...(known?.hidden && !(state.v > known.v && isMember(state)) && { hidden: true }),
  });
  return true;
}

const write = async (to, text, more) => dialerChatStore.record({ peerEmail: to, from: 'me', seq: await dialerChatStore.nextSeqForSend(), text, ...more });
// A paired device gets it from there. If that fails, the messages still bring the state.
const remember = (state, via) => write(STATES, JSON.stringify({ ...stateOf(state), ...(via && { via }) }))
  .catch((e) => log(`group not shared with the own devices: ${e.message || e}`));

// From an own device: it has checked the state already.
async function takeStored(text) {
  try {
    const state = JSON.parse(text);
    if (!validState(state)) return;
    const address = await addressOf(state, own.email);
    if (state.via && map.get(address) && !map.get(address).via) return;
    if (keep(address, state, isEmail(state.via) ? state.via : null)) changed();
  } catch (e) { log(`stored group not readable: ${e.message || e}`); }
}

// The state that came with an item from `from`. null: ignore the item. Never throws: that would keep the item waiting.
async function takeGroup(from, state, about) {
  try {
    if (from === own.email) throw new Error('nobody writes to themselves'); // and the child sees whatever is its own
    if (!validState(state)) throw new Error('not a valid state');
    const holder = await signer(state.proof, 'group', factsOf(state));
    if (holder === false) throw new Error('wrong signature');
    const address = await addressOf(state, own.email);
    const sure = from === state.owner || knows(own.email, state.owner, holder) || (isMine(state) && holder === own.holderPub);
    const known = map.get(address);
    if (!known) {
      if (!(isMember(state) && state.members.includes(from))) return null;
      if (fromStranger({ ...state, via: sure ? null : from }) && allGroups().filter(fromStranger).length >= MOST_FROM_STRANGERS) throw new Error('too many from strangers');
    }
    // A member can pass a change on, but not make one up.
    if (!known || sure || (holder && holder === known.proof?.holder)) {
      const via = sure ? null : known ? known.via || null : from;
      if (keep(address, state, via)) {
        await remember(state, via);
        changed();
      }
    }
    if (about === 'leave' && known) await letGo(address, from);
    return groupAt(address) || groupFrom(address, stateOf(state)); // the second if there was no room for it
  } catch (e) {
    log(`group item from ${from} ignored: ${e.message || e}`);
    return null;
  }
}

async function letGo(address, from) {
  const group = groupAt(address);
  if (kidMode() || !isMine(group) || from === own.email || !group.members.includes(from)) return;
  await changeGroup(address, { members: group.members.filter((e) => e !== from) });
}

// ---- Changing

async function send(about, state, todo) {
  if (!todo.length) return;
  await write(GROUPS_OUT, JSON.stringify({ about, state: stateOf(state) }), { pending: true, todo, of: todo.length });
  void deliverGroup(own, GROUPS_OUT);
}

// wasm has to be ready: no pause between looking at `known` and signing what follows it
async function publish({ id, name, emoji, members }, known) {
  const state = {
    id, v: Math.max(Date.now(), (known?.v || 0) + 1), name: String(name || '').trim(), emoji: emoji || GROUP_EMOJI[0], owner: own.email,
    members: [...new Set([own.email, ...members.map((e) => lower(e).trim())])].sort(),
  };
  if (state.members.length > MAX_MEMBERS) throw refuse('size');
  state.proof = sign(own, 'group', factsOf(state));
  if (sizeOf(state) > MAX_STATE_BYTES) throw refuse('size');
  if (!validState(state)) throw refuse('name');
  const address = await addressOf(state, own.email);
  // Whoever was taken out hears of it too. First the way out: a group nobody gets to know would be worse than none.
  await send('state', state, [...new Set([...state.members, ...(known?.members || [])])].filter((e) => e !== own.email));
  if (keep(address, state, null)) await remember(state);
  changed();
  return groupAt(address);
}

async function createGroup({ name, emoji, members }) {
  if (kidMode()) throw refuse('kid');
  if (!members?.some((e) => lower(e).trim() !== own.email)) throw refuse('name');
  await ensureWasmInit();
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return publish({ id, name, emoji, members });
}

async function changeGroup(address, { name, emoji, members }) {
  if (kidMode()) throw refuse('kid');
  await ensureWasmInit();
  const known = groupAt(address);
  if (!known || !isMine(known)) throw refuse('owner');
  return publish({ id: known.id, name: name ?? known.name, emoji: emoji ?? known.emoji, members: members ?? known.members }, known);
}

async function leaveGroup(address) {
  if (kidMode()) throw refuse('kid');
  const group = groupAt(address);
  if (!group) return;
  if (isMine(group)) { await changeGroup(address, { members: [] }); return; }
  await send('leave', group, [group.owner]);
  hideGroup(address);
}

function hideGroup(address) {
  patch(address, { hidden: true });
  changed();
}

function setMuted(address, on) {
  if (kidMode()) throw refuse('kid');
  if (on) mutes.add(address); else mutes.remove(address);
  changed();
}

function takeJoined(address) {
  const { joined = [] } = groupAt(address) || {};
  if (kidMode() || !joined.length) return [];
  patch(address, { joined: undefined });
  return joined;
}

function setupGroups(identity, { onChange = () => {} } = {}) {
  own = { ...identity, email: lower(identity.email) };
  map = mapFor('groups', own.email);
  mutes = localSetFor('group-mutes', own.email);
  changed = onChange;
  // Only what an own device has written there: anything else would get in without its signature being checked.
  dialerChatStore.onMessage((m) => { if (m.peerEmail === STATES && m.from === 'me') void takeStored(m.text); });
  // what an own device has sent while this one still ran a version without groups
  dialerChatStore.history(STATES).then(async (rows) => { for (const m of rows) if (m.from === 'me' && !m.corrupted) await takeStored(m.text); })
    .catch((e) => log(`groups not read: ${e.message || e}`));
}

export {
  setupGroups, allGroups, listedGroups, shownGroups, groupAt, isMember, isMine, recipientsOf, authorShown, createGroup, changeGroup,
  leaveGroup, hideGroup, takeGroup, takeJoined, isMuted, setMuted, rulesForApp, syncAddresses, addressOf, stateOf, tagOf,
  MAX_MEMBERS, GROUP_EMOJI, GROUPS_OUT,
};
