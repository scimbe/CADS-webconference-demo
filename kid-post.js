// Sending pictures, videos, stickers and spoken messages without a chat, and looking at what came in: for the kids' mode,
// for the simple view, and for "share" from another Android app. Like kid.js: pictures and colours carry the meaning.
// A new message from Mama or Papa comes up by itself once, as a card to put away.
// A family group has a screen of its own here: its newest message, and what is made there goes to that group at once.
import { round, row, show, person } from './kid.js';
import { leaveKidScreen, reportShareTaken, reportCards, readAloud, whenItCanRead } from './native-app.js';
import { kidMode, portrait, mapFor } from './kid-store.js';
import { openStickerPicker, stickerNode } from './stickers.js';
import { openChatCamera, openVoice, voicePlayer, stopVoice } from './chat-camera.js';
import { splitMark } from './chatStore.js';
import { MAX_MAIL_BYTES } from './mailbox.js';
import { log } from './ui-dom.js';
import { REACTIONS, canReact, reactionsTo, react, onReaction, isSameMessage } from './reactions.js';
import { t } from './texts.js';

const stage = document.getElementById('kid-post');
const openBtn = document.getElementById('simple-post-btn');
const DONE_MS = 1800;
const LATER_MS = 4000;
const SHOWN_MAX = 40;

// {email, people() -> [email], groups() -> [{address, name, emoji}], send(email or address, {text} | {blob, name}) -> delivered?,
//  received(address?) -> newest first; without an address everything. Messages, and cards: what others put on the own ones}
let me = null;
let urls = [];
let timer = null;
let onClose = null;
let empty = false;    // "No mail yet" is on the screen, of this group or, with null, of everybody
let reactionRow = null; // {message, draw()} under the message on the screen
let round_ = 0;      // which screen is up; a slow answer for an earlier one is ignored

const newsKey = () => `ct-webconference-post-news:${me.email.toLowerCase()}`;
const groupNews = () => mapFor('group-news', me.email);
const hasNews = (address) => !!me && !!groupNews().get(address);
function setGroupNews(address, on) {
  groupNews().set(address, on ? 1 : null);
  for (const tile of document.querySelectorAll('.simple-tile-group')) if (tile.dataset.group === address) tile.toggleAttribute('data-news', on);
}
const groupOf = (address) => me.groups().find((g) => g.address === address);
// Name and picture of whoever gets something: a person, or a group.
function faceOf(to) {
  const group = groupOf(to);
  if (!group) return person(to, me.email);
  const title = document.createElement('h1');
  title.textContent = group.name;
  const picture = portrait('');
  picture.textContent = group.emoji;
  return { name: group.name, parts: [picture, title] };
}
const urlOf = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

function clean() {
  clearTimeout(timer);
  round_++;
  empty = false;
  reactionRow = null;
  stopVoice();
  readAloud('');
  stage.querySelectorAll('video').forEach((v) => v.pause());
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
}
function close() {
  if (stage.hidden) return;
  clean();
  stage.hidden = true;
  stage.replaceChildren();
  const then = onClose;
  onClose = null;
  if (then) then(); else nextCard();
}
const home = () => round('🏠', t('Back'), 'light', close);

function media(blob, { controls = true } = {}) {
  if (blob.type.startsWith('audio/')) return voicePlayer(() => blob);
  const video = blob.type.startsWith('video/');
  const e = document.createElement(video ? 'video' : 'img');
  e.className = 'kid-post-media';
  if (video) { e.controls = controls; e.playsInline = true; e.muted = !controls; } else e.alt = t('Picture');
  e.src = urlOf(blob);
  return e;
}

// ---- Sending

function choosePerson(what, preview) {
  const targets = [...me.groups().map((g) => g.address), ...me.people()];
  if (!targets.length) {
    const note = document.createElement('p');
    note.textContent = t('Nobody is pinned yet.');
    show(stage, 'kid-post', t('Nobody there'), note, row(home()));
    return;
  }
  if (targets.length === 1 && kidMode()) { deliver(targets[0], what, preview); return; }
  const title = document.createElement('h1');
  title.textContent = t('Who gets it?');
  const list = document.createElement('div');
  list.className = 'kid-people';
  for (const to of targets) {
    const { name, parts } = faceOf(to);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kid-person';
    b.setAttribute('aria-label', t('Send to {name}', { name }));
    b.append(parts[0], name);
    b.onclick = () => deliver(to, what, preview);
    list.append(b);
  }
  show(stage, 'kid-post kid-choose', t('Send to whom?'), preview, title, list, row(home()));
}

async function deliver(to, what, preview, then = close) {
  const p = faceOf(to);
  const mine = ++round_;
  show(stage, 'kid-post kid-pulse', t('Sending to {name}', { name: p.name }), preview, ...p.parts);
  const delivered = await me.send(to, what).catch(() => null);
  if (mine !== round_ || stage.hidden) return;
  const note = document.createElement('h1');
  note.textContent = delivered ? t('✅ Sent!') : delivered === false ? t('🕓 Will arrive soon') : t('😕 That did not work');
  show(stage, 'kid-post', note.textContent, preview, faceOf(to).parts[0], note, row(home()));
  timer = setTimeout(then, delivered ? DONE_MS : LATER_MS);
}

function openStickers(pick = (text) => choosePerson({ text }, stickerNode(text))) {
  clean();
  const box = document.createElement('div');
  box.className = 'sticker-box';
  openStickerPicker(box, pick);
  show(stage, 'kid-post', t('Stickers'), box, row(home()));
}

// Another app on this device wants to send a picture or a video; the family app serves it under `url`.
async function openShare({ url, name, size }) {
  clean();
  onClose = () => { reportShareTaken(); leaveKidScreen(); };
  const mine = round_;
  const failed = (text) => {
    const note = document.createElement('h1');
    note.textContent = text;
    show(stage, 'kid-post', text, note, row(home()));
  };
  if (size > MAX_MAIL_BYTES) { failed(t('😕 The video is too long')); return; }
  const wait = document.createElement('h1');
  wait.textContent = '…';
  show(stage, 'kid-post', t('Loading'), wait, row(home()));
  let blob;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`http ${r.status}`);
    blob = await r.blob();
  } catch (_) { /* told below */ }
  if (mine !== round_) return;
  if (!blob?.size) failed(t('😕 That did not work'));
  else if (blob.size > MAX_MAIL_BYTES) failed(t('😕 The video is too long'));
  else choosePerson({ blob, name }, media(blob, { controls: false }));
}

// ---- What came in

// The buttons of a group's screen: what is made there is for the group, nobody asks "Who gets it?".
function groupTools(address) {
  const send = (what, preview) => deliver(address, what, preview, () => openPost({ address }));
  const made = (blob, name) => { clean(); send({ blob, name }, media(blob, { controls: false })); };
  const tools = row(
    round('😊', t('Stickers'), 'light', () => openStickers((text) => send({ text }, stickerNode(text)))),
    round('📷', t('Camera'), 'light', () => { stopVoice(); openChatCamera(made); }),
    round('🎤', t('Voice message'), 'light', () => openVoice(made)),
    home(),
  );
  tools.classList.add('kid-tools');
  return tools;
}

// What a message says or shows, and the mark of its group.
async function contentOf(message) {
  // from somebody whose group this device does not know, or knew nothing of then: the name is in the message
  const { mark, rest } = splitMark((message.kind === 'file' ? message.fileName : message.text) || '');
  let what;
  if (message.kind === 'file') {
    const blob = message.blob || await message.load().catch(() => null);
    if (blob && /^(image\/(png|jpeg|gif|webp|bmp|avif)|video\/|audio\/)/.test(blob.type)) return { mark, blob };
    what = document.createElement('p');
    what.textContent = `📎 ${rest || t('file')}`;
  } else {
    what = stickerNode(rest);
    if (!what) { what = document.createElement('p'); what.className = 'kid-post-text'; what.textContent = rest; return { mark, what, words: rest }; }
  }
  return { mark, what };
}
function sender(email, where) {
  const who = person(email, me.email);
  const from = document.createElement('div');
  from.className = 'kid-post-from';
  from.append(...who.parts);
  if (where) {
    const small = document.createElement('small');
    small.textContent = where;
    who.parts[1].append(small);
  }
  return { name: who.name, from };
}

// The hearts and thumbs under somebody's message. What is tapped shows at once; storing it follows.
function reactionButtons(m) {
  const box = document.createElement('div');
  box.className = 'kid-reactions';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('Send a heart or a thumbs up'));
  let storing = 0;
  const mark = (mine) => { for (const b of box.children) b.setAttribute('aria-pressed', String(b.textContent === mine)); };
  const draw = () => { if (!storing) mark(reactionsTo(m).find((r) => r.mine)?.emoji); };
  box.append(...REACTIONS.map(([emoji, name]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kid-react';
    b.textContent = emoji;
    b.setAttribute('aria-label', name);
    b.onclick = async () => {
      mark(b.getAttribute('aria-pressed') === 'true' ? '' : emoji);
      storing++;
      await react(m, emoji).catch((e) => log(`reaction not stored: ${e.message || e}`));
      storing--;
      draw();
    };
    return b;
  }));
  draw();
  reactionRow = { message: m, draw };
  return box;
}

// With an address the screen of that group, otherwise everything that came in.
async function openPost({ leave = false, address = null } = {}) {
  if (address && !groupOf(address)) { close(); return; } // gone meanwhile
  clean();
  onClose = leave ? leaveKidScreen : null;
  const mine = round_;
  const all = (await me.received(address)).slice(0, SHOWN_MAX);
  if (mine !== round_) return;
  if (address) setGroupNews(address, false);
  else {
    localStorage.removeItem(newsKey());
    showNews();
  }
  keepCards(address ? cards().filter((c) => !c.startsWith(`${address}|`)) : []); // whoever looks needs no card
  if (!all.length) {
    const note = document.createElement('h1');
    note.textContent = t('No mail yet');
    empty = { address };
    if (address) show(stage, 'kid-post kid-group', faceOf(address).name, ...faceOf(address).parts, note, groupTools(address));
    else show(stage, 'kid-post', note.textContent, note, row(home()));
    return;
  }
  const at = async (i) => {
    clean();
    const turn = round_;
    const m = all[i];
    const card = !!m.reaction;
    const message = card ? m.message : m;
    const group = groupOf(m.peerEmail);
    if (group) setGroupNews(m.peerEmail, false);
    const { mark, blob, what } = await contentOf(message);
    if (turn !== round_) return;
    const { name: who, from } = sender(card ? m.by : m.author || m.peerEmail, !address && (group ? `${group.emoji} ${group.name}` : !card && mark));
    const parts = [from, blob ? media(blob) : what];
    let label = t('From {name}', { name: who });
    if (card) {
      const name = REACTIONS.find(([emoji]) => emoji === m.reaction)[1];
      label = t('{name} answers your message: {what}', { name: who, what: name });
      const big = document.createElement('span');
      big.className = 'kid-answer';
      big.textContent = m.reaction;
      big.setAttribute('role', 'img');
      big.setAttribute('aria-label', name);
      parts.splice(1, 0, big);
    } else if (canReact(m)) parts.push(reactionButtons(m));
    const kind = card ? 'kid-post kid-card' : 'kid-post';
    const newer = round('◀', t('Newer'), 'light', () => at(i - 1));
    const older = round('▶', t('Older'), 'light', () => at(i + 1));
    newer.disabled = i === 0;
    older.disabled = i === all.length - 1;
    if (address) {
      from.prepend(newer);
      from.append(older);
      show(stage, `${kind} kid-group`, label, ...parts, groupTools(address));
      return;
    }
    show(stage, kind, label, ...parts, row(newer, home(), older));
  };
  at(0);
}

// ---- The card: what Mama or Papa have just sent, over whatever is on the screen, once, until it is put away. Who that is
// a grown-up chooses in the menu of the contact (contacts.js). In the Android app it comes up over the tablet's home page.

const CARDS_MAX = 3;      // more than these at once: the newest alone, the others wait in the post
let leaving = false;      // the app came to the front only for the card and goes back afterwards
const cardsKey = () => `ct-webconference-cards-waiting:${me.email.toLowerCase()}`;
const cards = () => { try { return JSON.parse(localStorage.getItem(cardsKey())) || []; } catch (_) { return []; } };
function keepCards(list) {
  localStorage.setItem(cardsKey(), JSON.stringify(list));
  reportCards(list.length > 0);
}
const cardOf = (m) => `${m.peerEmail.toLowerCase()}|${(m.author || '').toLowerCase()}|${m.seq}`;
const nothingElse = () => (leaving || !document.hidden) && !document.getElementById('simple-screen').hidden
  && ['kid-stage', 'kid-post', 'kid-ring', 'chat-camera', 'confirm-overlay'].every((id) => document.getElementById(id).hidden);

// Says whether this message gets a card.
function cardArrived(m, from) {
  if (!me || !kidMode() || !mapFor('cards', me.email).get(from)) return false;
  keepCards([...cards(), cardOf(m)]);
  nextCard();
  return true;
}

function nextCard() {
  if (!me || !kidMode() || !cards().length || !nothingElse()) return false;
  showCard();
  return true;
}

async function showCard() {
  clean();
  const mine = round_;
  const waiting = cards();
  const many = waiting.length > CARDS_MAX;
  const id = waiting.at(many ? -1 : 0);
  const putAway = () => {
    keepCards(many ? cards().filter((c) => !waiting.includes(c)) : cards().filter((c) => c !== id));
    if (!nextCard()) leaveAfterCards();
  };
  const m = (await me.received()).find((one) => !one.reaction && cardOf(one) === id);
  if (mine !== round_) return;
  if (!m) { putAway(); return; } // deleted, or from somebody the child does not see any more
  const { mark, blob, what, words } = await contentOf(m);
  if (mine !== round_) return;
  const group = groupOf(m.peerEmail);
  const { name, from } = sender(m.author || m.peerEmail, group ? `${group.emoji} ${group.name}` : mark);
  const parts = [from, blob ? media(blob) : what];
  if (many) {
    const more = document.createElement('p');
    more.textContent = t('📬 There is more in your post');
    parts.push(more);
  }
  const ok = round('✔', t('Put away'), 'green', close);
  ok.classList.add('kid-put-away');
  const buttons = row(ok);
  if (words) {
    const ear = round('👂', t('Read aloud'), 'light', () => readAloud(words));
    ear.hidden = true;
    buttons.prepend(ear);
    whenItCanRead(() => { ear.hidden = false; });
  }
  onClose = putAway;
  show(stage, 'kid-post kid-note', t('From {name}', { name }), ...parts, buttons);
}

function leaveAfterCards() {
  if (!leaving) return;
  leaving = false;
  leaveKidScreen();
}

// The app has come to the front for it. `pickUp` fetches the message, which may not be here yet.
async function openCards(pickUp) {
  if (!kidMode()) { leaveKidScreen(); return; }
  leaving = true;
  hideCard(); // or whatever was left open here
  await pickUp();
  if (!leaving || !stage.hidden || nextCard()) return;
  reportCards(cards().length > 0);
  leaveAfterCards();
}

// Something more urgent needs the screen. The card is not put away and comes again.
function hideCard() {
  onClose = null;
  if (stage.hidden) { clean(); return; }
  clean();
  stage.hidden = true;
  stage.replaceChildren();
}
function makeWay() {
  leaving = false;
  if (stage.hidden || stage.classList.contains('kid-note')) hideCard();
}

const showNews = () => openBtn.toggleAttribute('data-news', localStorage.getItem(newsKey()) === '1');
// Without an address from one person, otherwise into that group.
function postArrived(address = null) {
  if (!me) return;
  if (address) setGroupNews(address, true);
  else {
    localStorage.setItem(newsKey(), '1');
    showNews();
  }
  if (empty && (!empty.address || empty.address === address)) openPost({ leave: onClose === leaveKidScreen, address: empty.address });
}

function setupPost(wiring) {
  me = wiring;
  document.getElementById('simple-sticker-btn').onclick = () => openStickers();
  document.getElementById('simple-camera-btn').onclick = () => openChatCamera((blob, name) => {
    clean();
    choosePerson({ blob, name }, media(blob, { controls: false }));
  });
  openBtn.onclick = () => openPost();
  onReaction((which) => { if (reactionRow && isSameMessage(reactionRow.message, which)) reactionRow.draw(); }); // from an own other device
  showNews();
  reportCards(cards().length > 0);
}
// Once the start page is there, and whenever it comes back to the screen. Later than what the app was opened for.
const CARD_LATER_MS = 1000;
const cardSoon = () => setTimeout(() => { if (stage.hidden) nextCard(); }, CARD_LATER_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) cardSoon(); });

// For the back gesture (navigation.js)
const postLayer = { open: () => !stage.hidden, close };

export { setupPost, cardArrived, openCards, cardSoon, makeWay, openShare, openPost, postArrived, hasNews, postLayer };
