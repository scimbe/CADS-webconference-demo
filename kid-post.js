// Sending pictures, videos and stickers without a chat, and looking at what came in: for the kids' mode, for the simple
// view, and for "share" from another Android app. Like kid.js: pictures and colours carry the meaning.
import { round, row, show, person } from './kid.js';
import { leaveKidScreen, reportShareTaken } from './native-app.js';
import { kidMode, portrait, photosFor } from './kid-store.js';
import { openStickerPicker, stickerNode } from './stickers.js';
import { MAX_MAIL_BYTES } from './mailbox.js';
import { t } from './texts.js';

const stage = document.getElementById('kid-post');
const openBtn = document.getElementById('simple-post-btn');
const DONE_MS = 1800;
const LATER_MS = 4000;
const SHOWN_MAX = 40;

let me = null;       // {email, people(), send(email, {text} | {blob, name}) -> delivered?, received() -> newest first}
let urls = [];
let timer = null;
let onClose = null;
let empty = false;    // "No mail yet" is on the screen
let round_ = 0;      // which screen is up; a slow answer for an earlier one is ignored

const newsKey = () => `ct-webconference-post-news:${me.email.toLowerCase()}`;
const urlOf = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

function clean() {
  clearTimeout(timer);
  round_++;
  empty = false;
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
  then?.();
}
const home = () => round('🏠', t('Back'), 'light', close);

function media(blob, { controls = true } = {}) {
  const video = blob.type.startsWith('video/');
  const e = document.createElement(video ? 'video' : 'img');
  e.className = 'kid-post-media';
  if (video) { e.controls = controls; e.playsInline = true; e.muted = !controls; } else e.alt = t('Picture');
  e.src = urlOf(blob);
  return e;
}

// ---- Sending

function choosePerson(what, preview) {
  const people = me.people();
  if (!people.length) {
    const note = document.createElement('p');
    note.textContent = t('Nobody is pinned yet.');
    show(stage, 'kid-post', t('Nobody there'), note, row(home()));
    return;
  }
  if (people.length === 1 && kidMode()) { deliver(people[0], what, preview); return; }
  const title = document.createElement('h1');
  title.textContent = t('Who gets it?');
  const list = document.createElement('div');
  list.className = 'kid-people';
  for (const email of people) {
    const { name, parts } = person(email, me.email);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kid-person';
    b.setAttribute('aria-label', t('Send to {name}', { name }));
    b.append(parts[0], name);
    b.onclick = () => deliver(email, what, preview);
    list.append(b);
  }
  show(stage, 'kid-post kid-choose', t('Send to whom?'), preview, title, list, row(home()));
}

async function deliver(email, what, preview) {
  const p = person(email, me.email);
  const mine = ++round_;
  show(stage, 'kid-post kid-pulse', t('Sending to {name}', { name: p.name }), preview, ...p.parts);
  const delivered = await me.send(email, what).catch(() => null);
  if (mine !== round_ || stage.hidden) return;
  const note = document.createElement('h1');
  note.textContent = delivered ? t('✅ Sent!') : delivered === false ? t('🕓 Will arrive soon') : t('😕 That did not work');
  show(stage, 'kid-post', note.textContent, preview, portrait(p.name, photosFor(me.email).get(email)), note, row(home()));
  timer = setTimeout(close, delivered ? DONE_MS : LATER_MS);
}

function openStickers() {
  clean();
  const box = document.createElement('div');
  box.className = 'sticker-box';
  openStickerPicker(box, (text) => choosePerson({ text }, stickerNode(text)));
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

async function openPost({ leave = false } = {}) {
  clean();
  onClose = leave ? leaveKidScreen : null;
  const mine = round_;
  const all = (await me.received()).slice(0, SHOWN_MAX);
  if (mine !== round_) return;
  localStorage.removeItem(newsKey());
  showNews();
  if (!all.length) {
    const note = document.createElement('h1');
    note.textContent = t('No mail yet');
    empty = true;
    show(stage, 'kid-post', note.textContent, note, row(home()));
    return;
  }
  const at = async (i) => {
    clean();
    const turn = round_;
    const m = all[i];
    const who = person(m.peerEmail, me.email);
    let what;
    if (m.kind === 'file') {
      const blob = m.blob || await m.load().catch(() => null);
      if (turn !== round_) return;
      if (blob && /^(image\/(png|jpeg|gif|webp|bmp|avif)|video\/)/.test(blob.type)) what = media(blob);
      else { what = document.createElement('p'); what.textContent = `📎 ${m.fileName || t('file')}`; }
    } else {
      what = stickerNode(m.text);
      if (!what) { what = document.createElement('p'); what.className = 'kid-post-text'; what.textContent = m.text; }
    }
    const from = document.createElement('div');
    from.className = 'kid-post-from';
    from.append(...who.parts);
    const newer = round('◀', t('Newer'), 'light', () => at(i - 1));
    const older = round('▶', t('Older'), 'light', () => at(i + 1));
    newer.disabled = i === 0;
    older.disabled = i === all.length - 1;
    show(stage, 'kid-post', t('From {name}', { name: who.name }), from, what, row(newer, home(), older));
  };
  at(0);
}

const showNews = () => openBtn.toggleAttribute('data-news', localStorage.getItem(newsKey()) === '1');
function postArrived() {
  if (!me) return;
  localStorage.setItem(newsKey(), '1');
  showNews();
  if (empty) openPost({ leave: onClose === leaveKidScreen });
}

function setupPost(wiring) {
  me = wiring;
  document.getElementById('simple-sticker-btn').onclick = openStickers;
  openBtn.onclick = () => openPost();
  showNews();
}

// For the back gesture (navigation.js)
const postLayer = { open: () => !stage.hidden, close };

export { setupPost, openShare, openPost, postArrived, postLayer };
