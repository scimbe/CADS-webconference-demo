// Reactions to messages: a heart, a thumbs up and so on. One per person and message.
//
// A message is named by its chat, its author and its seq, a reaction by that and who it is from. The latest one counts,
// whatever the order of arrival; "taken back" ('') is one like any other, or an older heart would come back. They go through
// the mailbox only, quietly, and are signed on their own (mailbox.js).
//
// Every change is a row of an internal conversation "reactions:<chat>", which sync.js carries to the own devices. Only rows
// from 'me' are read: this client has written them, after checking. Anything else there was put in by somebody outside.
import { isGroup, isValidSeq, splitMark, REACTIONS_TO as PREFIX } from './chatStore.js';
import { dialerChatStore } from './chat-glue.js';
import { myContacts, mayCall } from './contacts.js';
import { allGroups, authorShown, groupAt, isMember, listedGroups, recipientsOf, shownGroups, stateOf, takeGroup } from './groups.js';
import { sendMailTo } from './mailbox.js';
import { log } from './ui-dom.js';
import { t } from './texts.js';

const REACTIONS = [
  ['❤️', t('Heart')], ['👍', t('Thumbs up')], ['😂', t('Laughing')], ['😮', t('Surprised')], ['😢', t('Sad')], ['🎉', t('Party')],
];
const EMOJI = REACTIONS.map(([emoji]) => emoji);
const OUT = 'reactions-out'; // on their way; only the device where somebody tapped sends them
const DAY_MS = 24 * 3600 * 1000;
const GIVE_UP_MS = 7 * DAY_MS;
const NOT_NOW_MS = 60 * 1000; // for somebody without a device, or without room
const PAUSE_MS = 3000; // messages share the bridge's limit of 60 items per minute
const MOST_SENT = 40; // to one person per day; how many may wait for somebody who is away is up to the bridge
const MOST_TAKEN = 200; // from one person per day: each one costs a row
const MAX_TIME = 8.64e15; // the last date there is

let identity = null;
let own = null; // my address
const chats = new Map();   // chat -> Map(message -> Map(by -> {author, seq, by, emoji, at, ts})), of the chats looked at so far
const loading = new Map(); // chat -> promise
const listeners = new Set();

const lower = (email) => String(email).toLowerCase();
const isEmail = (s) => typeof s === 'string' && s.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(s) && s === lower(s);
const valid = (e) => isValidSeq(e?.seq) && isEmail(e.author) && isEmail(e.by) && e.author !== e.by && (e.emoji === '' || EMOJI.includes(e.emoji))
  && Number.isInteger(e.at) && e.at > 0 && e.at <= MAX_TIME;
const keyOf = ({ author, seq }) => JSON.stringify([author, seq]);
const authorOf = (m) => (m.from === 'me' ? own : m.author || m.peerEmail);
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && a.emoji > b.emoji);

const known = (chat, e) => chats.get(chat)?.get(keyOf(e))?.get(e.by);
function put(chat, e) {
  const all = chats.get(chat), key = keyOf(e);
  if (!all.has(key)) all.set(key, new Map());
  all.get(key).set(e.by, e);
  tell(chat, e);
}
function tell(chat, { author, seq }) {
  for (const fn of listeners) {
    try { fn({ chat, author, seq }); } catch (e) { log(`reaction not drawn: ${e.message || e}`); }
  }
}

// A row this client or an own device has written. -> what it says, null if it is none
function takeRow(chat, row) {
  if (row.from !== 'me' || row.corrupted) return null;
  let e = null;
  try { e = JSON.parse(row.text); } catch { /* not one of ours */ }
  if (!valid(e)) return null;
  const { author, seq, by, emoji, at } = e;
  if (newer(e, known(chat, e))) put(chat, { author, seq, by, emoji, at, ts: row.ts });
  return e;
}

// Rows that a later one has replaced go, or many changes would push out the reactions to older messages.
function takeRows(chat, rows) {
  const latest = new Map(), old = [];
  for (const row of rows) {
    const e = takeRow(chat, row);
    if (!e) continue;
    const key = JSON.stringify([e.author, e.seq, e.by]), before = latest.get(key);
    if (newer(e, before?.e)) latest.set(key, { e, n: row.seq });
    if (before) old.push(newer(e, before.e) ? before.n : row.seq);
  }
  if (old.length) dialerChatStore.drop(PREFIX + chat, old).catch((e) => log(`old reactions not removed: ${e.message || e}`));
}

function loadReactions(chat) {
  chat = lower(chat);
  if (!loading.has(chat)) {
    if (!chats.has(chat)) chats.set(chat, new Map()); // first, so that nothing is missed that arrives meanwhile
    loading.set(chat, dialerChatStore.history(PREFIX + chat).then((rows) => takeRows(chat, rows))
      .catch((e) => { loading.delete(chat); log(`reactions not read: ${e.message || e}`); }));
  }
  return loading.get(chat);
}

// `received` lets two paired devices that get the same item write the same row. Another change may have the number already.
async function store(chat, n, { author, seq, by, emoji, at, ts }) {
  const text = JSON.stringify({ author, seq, by, emoji, at });
  for (; isValidSeq(n); n++) {
    const row = await dialerChatStore.record({ peerEmail: PREFIX + chat, from: 'me', received: true, seq: n, ts, text });
    if (!row.known || row.text === text) return;
  }
}

// ---- Looking

const isSameMessage = (message, { chat, author, seq }) => message.peerEmail === chat && message.seq === seq && authorOf(message) === author;

function canReact(m) {
  if (m.from !== 'peer' || m.corrupted || !isValidSeq(m.seq)) return false;
  // recipientsOf: in a dissolved group nobody is left to see it
  if (isGroup(m.peerEmail)) return !!m.author && authorShown(m.author) && shownGroups().some((g) => g.address === m.peerEmail && recipientsOf(g).length > 0);
  // A group message in the private chat, from before this client knew groups: its number means nothing there.
  return mayCall(m.peerEmail) && !splitMark(m.kind === 'file' ? m.fileName : m.text).mark;
}

const shownFor = (m) => [...(chats.get(m.peerEmail)?.get(keyOf({ author: authorOf(m), seq: m.seq }))?.values() || [])]
  .filter((e) => e.emoji && authorShown(e.by));

function reactionsTo(message) {
  const all = shownFor(message);
  return EMOJI.map((emoji) => {
    const people = all.filter((e) => e.emoji === emoji).map((e) => e.by);
    return { emoji, people, mine: people.includes(own) };
  }).filter((r) => r.people.length);
}

// What others put on my messages, for the child.
const cardsIn = (rows) => rows.filter((m) => m.from === 'me' && !m.corrupted).flatMap((message) => shownFor(message)
  .map((e) => ({ reaction: e.emoji, by: e.by, peerEmail: message.peerEmail, ts: e.ts, message })));

function onReaction(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---- Receiving

const days = new Map(); // "what person" -> [day, how many]; starts anew with the page
function countOf(what) {
  const [day, n] = days.get(what) || [];
  return day === Math.floor(Date.now() / DAY_MS) ? n : 0;
}
const count = (what) => days.set(what, [Math.floor(Date.now() / DAY_MS), countOf(what) + 1]);

async function chatOf(from, m, author) {
  if (!m.group) return mayCall(from) && author === own ? from : null;
  const group = await takeGroup(from, m.group, m.about);
  const ok = group && isMember(group) && group.members.includes(from) && listedGroups().some((g) => g.address === group.address);
  return ok ? group.address : null;
}

// A reaction from the mailbox. Throws only if it could not be stored: then the item waits. It need not have its message yet.
// -> the chat, if there is something new to see on a message of mine, else null
async function takeReaction(from, m) {
  const { n, author, seq, emoji, at } = m.react;
  const e = { author, seq, by: from, emoji, at, ts: m.ts };
  if (from === own || !isValidSeq(n) || !valid(e)) return null;
  const chat = await chatOf(from, m, author);
  if (!chat) return null;
  await loadReactions(chat);
  const before = known(chat, e);
  if (!newer(e, before)) return null;
  if (countOf(`from ${from}`) >= MOST_TAKEN) { log(`too many reactions from ${from}`); return null; }
  put(chat, e); // no pause since the comparison, or two items at once could undo each other
  try { await store(chat, n, e); } catch (error) {
    if (known(chat, e) === e) {
      if (before) put(chat, before);
      else { chats.get(chat).get(keyOf(e)).delete(from); tell(chat, e); }
    }
    throw error;
  }
  count(`from ${from}`);
  if (author !== own || !emoji || emoji === before?.emoji || !authorShown(from)) return null;
  if (isGroup(chat) && !shownGroups().some((g) => g.address === chat)) return null;
  return await dialerChatStore.holds(chat, seq, 'me').catch(() => false) ? chat : null;
}

// ---- Sending

let turn = Promise.resolve();
// The same one again takes it back. -> what is set now, '' for nothing. One after the other: a double tap must not
// compare with the state from before the first.
function react(message, emoji) {
  const mine = turn.then(() => change(message, emoji));
  turn = mine.catch(() => {});
  return mine;
}

async function change(message, picked) {
  if (!EMOJI.includes(picked) || !canReact(message)) throw new Error('no reaction possible here');
  const { peerEmail: chat, seq } = message;
  const author = authorOf(message);
  await loadReactions(chat);
  const before = known(chat, { author, seq, by: own });
  const emoji = before?.emoji === picked ? '' : picked;
  const at = Math.max(Date.now(), (before?.at || 0) + 1);
  const n = await dialerChatStore.nextSeqForSend();
  const e = { author, seq, by: own, emoji, at, ts: Date.now() };
  const todo = isGroup(chat) ? recipientsOf(groupAt(chat)) : [chat];
  if (todo.length) {
    await dialerChatStore.record({ peerEmail: OUT, from: 'me', seq: n, pending: true, todo, of: todo.length, text: JSON.stringify({ chat, author, seq, emoji, at, n }) });
  }
  try { await store(chat, n, e); } catch (error) {
    reached.set(n, todo); // else the others would see what is not here; and on a full disk the next line fails as well
    await dialerChatStore.markDelivered(OUT, n).catch(() => {});
    throw error;
  }
  if (newer(e, known(chat, e))) put(chat, e);
  void deliverReactions(identity);
  return emoji;
}

const notNow = new Map(); // person -> when to try again
const reached = new Map(); // number in the outbox -> [person]: with a full disk it must not go out again and again
function allowedNow(chat, todo) {
  const group = isGroup(chat) ? groupAt(chat) : null;
  const may = isGroup(chat) ? (group && isMember(group) ? recipientsOf(group) : []) : [chat].filter(mayCall);
  return todo.filter((e) => may.includes(e) && !(notNow.get(e) > Date.now()) && countOf(`to ${e}`) < MOST_SENT);
}

// The next change that can go out. What a later one has replaced, here or on another own device, is done with.
async function nextOut() {
  const latest = new Map();
  const rows = (await dialerChatStore.pendingOutbox(OUT)).map((row) => ({ row, r: JSON.parse(row.text) }));
  for (const { r } of rows) {
    const key = JSON.stringify([r.chat, r.author, r.seq]);
    if (newer(r, latest.get(key))) latest.set(key, r);
  }
  let next = null;
  for (const { row, r } of rows) {
    await loadReactions(r.chat);
    const mine = known(r.chat, { ...r, by: own });
    if (latest.get(JSON.stringify([r.chat, r.author, r.seq])) !== r || (mine && newer(mine, r)) || Date.now() - row.ts > GIVE_UP_MS) {
      await dialerChatStore.markDelivered(OUT, row.seq);
      continue;
    }
    const to = allowedNow(r.chat, row.todo.filter((e) => !reached.get(row.seq)?.includes(e)));
    if (!next && to.length) next = { row, r, to };
  }
  return next;
}

let delivering = false;
async function deliverReactions(identity) {
  if (delivering || !dialerChatStore) return;
  delivering = true;
  try {
    for (let next; (next = await nextOut());) {
      const { row, r: { chat, author, seq, emoji, at, n }, to } = next;
      const group = isGroup(chat) ? stateOf(groupAt(chat)) : undefined;
      let done = [];
      try {
        const { sent, missed } = await sendMailTo(identity, to.map((email) => ({ email })), { about: 'react', react: { n, author, seq, emoji, at }, group });
        for (const e of missed) notNow.set(e, Date.now() + NOT_NOW_MS);
        for (const e of sent) count(`to ${e}`);
        done = sent;
      } catch (e) {
        if (!e.unfit) throw e;
        log(`a reaction can never be sent: ${e.message || e}`);
        done = to; // the others may fit, on their own
      }
      reached.set(row.seq, [...(reached.get(row.seq) || []), ...done]);
      const todo = row.todo.filter((e) => !reached.get(row.seq).includes(e));
      if (done.length) await dialerChatStore.markDelivered(OUT, row.seq, { todo, final: !todo.length });
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  } catch (e) {
    log(`reactions are not in the mailbox yet: ${e.message || e}`); // the next sweep tries again
  } finally { delivering = false; }
}

function setupReactions(me) {
  identity = me;
  own = lower(me.email);
  // from another tab, or from an own device through sync.js
  dialerChatStore.onMessage((m) => {
    const chat = m.peerEmail.startsWith(PREFIX) && m.peerEmail.slice(PREFIX.length);
    if (chat && chats.has(chat)) takeRow(chat, m);
  });
}

const reactionAddresses = () => [...myContacts.all(), ...allGroups().map((g) => g.address)].map((chat) => PREFIX + chat);

export {
  REACTIONS, setupReactions, loadReactions, canReact, reactionsTo, react, onReaction, isSameMessage, cardsIn,
  takeReaction, deliverReactions, reactionAddresses,
};
