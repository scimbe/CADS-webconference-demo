// The screens of the kids' mode (kid-store.js) and, for calling somebody, of the simple view: calling, being called, nobody there, and the magic mirror. Pictures and
// colours carry the meaning, the texts are for grown-ups and screen readers. In the Android app the tablet's own home
// page starts them ({type:'open'}) and gets the screen back when they end ({type:'kid-leave'}), see native-app.js.
import { getLocalMedia } from './camera.js';
import { attachPicker, stopVideoFilterCompositor } from './video-filters.js';
import { btnHangup, connectingBanner, simpleScreen } from './ui-dom.js';
import { nameMapFor, mayCall } from './contacts.js';
import { leaveKidScreen, reportKidState } from './native-app.js';
import { kidMode, photosFor, startCodesFor, portrait } from './kid-store.js';
import { t, lang } from './texts.js';

const stage = document.getElementById('kid-stage');
const ring = document.getElementById('kid-ring');
const NOBODY_MS = 5000;

let me = null;         // {email, dial(email), cancel()} once the dialer runs
let calling = null;    // the e-mail address being called
let nobodyTimer = null;
const ownScreens = () => kidMode() || !simpleScreen.hidden; // the messenger with its call note is not on the screen
let mirror = null;     // {media} while the mirror is open; media comes later, after the camera question

function person(email, myEmail) {
  const name = nameMapFor(myEmail).get(email) || email.split('@')[0];
  const title = document.createElement('h1');
  title.textContent = name;
  return { name, parts: [portrait(name, photosFor(myEmail).get(email)), title] };
}
function round(icon, label, color, run) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `kid-round ${color}`;
  b.textContent = icon;
  b.setAttribute('aria-label', label);
  b.onclick = run;
  return b;
}
function row(...buttons) {
  const d = document.createElement('div');
  d.className = 'kid-row';
  d.append(...buttons);
  return d;
}
function show(el, kind, label, ...parts) {
  el.className = `kid-screen ${kind}`;
  el.lang = lang;
  el.setAttribute('aria-label', label);
  el.replaceChildren(...parts);
  el.hidden = false;
}

function callingScreen(email, myEmail, onHangup) {
  const p = person(email, myEmail);
  show(stage, 'kid-pulse', t('Calling {name}', { name: p.name }), ...p.parts, row(round('✖', t('Hang up'), 'red', onHangup)));
}

// ---- Calling somebody

function kidCall(email) {
  if (calling || !ring.hidden || !mayCall(email)) return;
  closeMirror();
  clearTimeout(nobodyTimer);
  calling = email;
  callingScreen(email, me.email, () => { calling = null; me.cancel(); finish(); });
  reportKidState('calling');
  me.dial(email);
}

// The dialer could not reach the other side, whatever the reason: a child can only try again later.
function kidNobody() {
  if (!calling) return;
  const p = person(calling, me.email);
  calling = null;
  const done = () => { clearTimeout(nobodyTimer); finish('unanswered'); };
  const note = document.createElement('p');
  note.textContent = t('Cannot talk right now. Try again later.');
  show(stage, 'kid-nobody', t('{name} cannot talk right now', { name: p.name }), ...p.parts, note, row(round('🏠', t('Back'), 'light', done)));
  nobodyTimer = setTimeout(done, NOBODY_MS);
}

function finish(result) {
  stage.hidden = true;
  stage.replaceChildren();
  leaveKidScreen(result);
}

// ---- Being called

function kidRing(email, { accept, decline }) {
  if (!kidMode()) return;
  const p = person(email, me.email);
  show(ring, 'kid-pulse', t('{name} is calling', { name: p.name }), ...p.parts, row(
    round('✖', t('Decline'), 'red', decline),
    round('📞', t('Accept'), 'green', () => { closeMirror(); accept(); }),
  ));
}
function kidRingOver() {
  ring.hidden = true;
  ring.replaceChildren();
}
// Answered, until the page has reloaded into the call.
function kidConnecting(email) {
  if (!ownScreens()) return;
  closeMirror();
  callingScreen(email, me.email, () => { leaveKidScreen(); location.reload(); });
  reportKidState('calling');
}
function kidCallGone() {
  if (ownScreens()) finish();
}

// ---- In the call: the same picture until the other side is there, then the call screen, styled by kid.css

function kidCallScreen(peerEmail, myEmail) {
  if (!kidMode()) return;
  if (peerEmail && myEmail) {
    const { name, parts } = person(peerEmail, myEmail);
    document.getElementById('kid-peer').replaceChildren(portrait(name, photosFor(myEmail).get(peerEmail)));
    show(stage, 'kid-pulse', t('Calling {name}', { name }), ...parts,
      row(round('✖', t('Hang up'), 'red', () => (btnHangup.onclick ? btnHangup.click() : (leaveKidScreen(), location.replace(location.pathname))))));
  }
  const watch = new MutationObserver(() => {
    if (!connectingBanner.hidden) return;
    stage.hidden = true;
    watch.disconnect();
  });
  watch.observe(connectingBanner, { attributes: true, attributeFilter: ['hidden'] });
}

// ---- The magic mirror: the own picture, mirrored, with filters. Camera only, nothing is sent.

async function openMirror() {
  if (mirror || calling || !ring.hidden) return;
  const mine = mirror = { media: null };
  const glass = document.createElement('div');
  glass.className = 'kid-glass';
  const video = document.createElement('video');
  video.autoplay = video.muted = video.playsInline = true;
  const picker = document.createElement('div');
  picker.className = 'kid-mirror-picker';
  glass.append(video, round('🏠', t('Back'), 'light', leaveMirror));
  show(stage, 'kid-mirror', t('Magic mirror'), glass, picker);
  reportKidState('mirror');
  const media = await getLocalMedia({ audio: false });
  if (mirror !== mine) { // left, or a call came, while the camera was starting
    media.stream?.getTracks().forEach((t) => t.stop());
    return;
  }
  if (media.kind !== 'media') {
    const note = document.createElement('p');
    note.textContent = t('The camera does not work right now.');
    video.replaceWith(note);
    return;
  }
  mine.media = media;
  video.srcObject = media.stream;
  attachPicker(picker, media).open();
}
function closeMirror() {
  if (!mirror) return false;
  const { media } = mirror;
  mirror = null;
  stopVideoFilterCompositor();
  media?.stream.getTracks().forEach((t) => t.stop());
  stage.hidden = true;
  stage.replaceChildren();
  reportKidState('idle');
  return true;
}
function leaveMirror() {
  if (closeMirror()) leaveKidScreen();
}
// The camera never runs behind another app.
document.addEventListener('visibilitychange', () => { if (document.hidden) closeMirror(); });

// ---- Wiring

function setupKid(dialer) { me = dialer; }

// From the tablet's home page. The app has checked nothing: only a pinned contact's code starts a call.
function openFromHome({ what, contact }, isPinned) {
  if (!kidMode() || !ring.hidden) return;
  if (what === 'mirror') { openMirror(); return; }
  if (what !== 'call') return;
  const email = startCodesFor(me.email).emailOf(contact);
  if (email && isPinned(email)) kidCall(email);
  else leaveKidScreen('unanswered');
}

// For the back gesture (navigation.js)
const kidLayer = {
  open: () => !stage.hidden && !!(mirror || calling),
  close: () => stage.querySelector('.kid-round')?.click(),
};

export { round, row, show, person, setupKid, kidCall, kidNobody, kidRing, kidRingOver, kidConnecting, kidCallGone, kidCallScreen, openMirror, closeMirror, openFromHome, kidLayer };
