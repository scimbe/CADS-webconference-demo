// The screens of the kids' mode (kid-store.js) and, for calling somebody, of the simple view: calling, being called, nobody there, and the magic mirror. Pictures and
// colours carry the meaning, the texts are for grown-ups and screen readers. In the Android app the tablet's own home
// page starts them ({type:'open'}) and gets the screen back when they end ({type:'kid-leave'}), see native-app.js.
import { getLocalMedia } from './camera.js';
import { attachPicker, stopVideoFilterCompositor } from './video-filters.js';
import { btnHangup, connectingBanner, simpleScreen, showSetupScreen, showAlertOverlay } from './ui-dom.js';
import { nameMapFor, mayCall, noInternet } from './contacts.js';
import { leaveKidScreen, reportKidState, goToHomePage, inFamilyApp } from './native-app.js';
import { kidMode, photosFor, startCodesFor, portrait, anyPinSet, rightPinOfAny } from './kid-store.js';
import { t, lang } from './texts.js';

const stage = document.getElementById('kid-stage');
const ring = document.getElementById('kid-ring');
const NOBODY_MS = 5000;
const HOLD_LONG_MS = 3000; // longer than a child holds anything by accident

let me = null;         // {email, dial(email), cancel()} once the dialer runs
let calling = null;    // the e-mail address being called
let nobodyTimer = null;
const ownScreens = () => kidMode() || !simpleScreen.hidden; // the messenger with its call note is not on the screen
const MIRROR_IDLE_MS = 10 * 60_000;
let mirrorTimer = null;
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

function text(words) {
  const p = document.createElement('p');
  p.textContent = words;
  return p;
}
function sign(picture, words) {
  const box = document.createElement('div');
  box.className = 'kid-sign';
  const big = document.createElement('span');
  big.textContent = picture;
  big.setAttribute('aria-hidden', 'true');
  const title = document.createElement('h1');
  title.textContent = words;
  box.append(big, title);
  return box;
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
  const home = row(round('🏠', t('Back'), 'light', done));
  if (noInternet()) { // not the other person's doing
    show(stage, 'kid-nobody', t('No internet'), sign('📡', t('No internet')), text(t('Please check the Wi-Fi.')), home);
  } else show(stage, 'kid-nobody', t('{name} cannot talk right now', { name: p.name }), ...p.parts, text(t('Cannot talk right now. Try again later.')), home);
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
  mirrorTouched();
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
  clearTimeout(mirrorTimer);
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
// A forgotten mirror would keep the camera and the screen on until the battery is empty. Not while it rings: leaving
// would take the page with the two buttons away.
function mirrorTouched() {
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => (ring.hidden ? leaveMirror() : mirrorTouched()), MIRROR_IDLE_MS);
}
stage.addEventListener('pointerdown', () => { if (mirror) mirrorTouched(); });
// The camera never runs behind another app.
document.addEventListener('visibilitychange', () => { if (document.hidden) closeMirror(); });

// ---- Before the dialer runs: no connection, signed out, or no account on this device any more

// In kids' mode a child must not meet the pages for that, with their links, the sign-in and the offer to start afresh.
// Resolves once a grown-up has uncovered them, with the PIN or, where none is set, by holding the button. Whatever tries
// again by itself goes on underneath.
function kidStuck() {
  if (!kidMode()) return Promise.resolve();
  showSetupScreen(); // takes the waiting screen away
  return new Promise((uncover) => {
    const open = () => { stage.hidden = true; stage.replaceChildren(); uncover(); };
    const grownUp = document.createElement('button');
    grownUp.type = 'button';
    grownUp.className = 'kid-grown-up';
    grownUp.textContent = '🔧';
    grownUp.setAttribute('aria-label', t('For grown-ups'));
    let held = null;
    const letGo = () => clearTimeout(held);
    grownUp.onpointerdown = () => { if (!anyPinSet()) held = setTimeout(open, HOLD_LONG_MS); };
    grownUp.onpointerup = grownUp.onpointerleave = grownUp.onpointercancel = letGo;
    grownUp.oncontextmenu = (ev) => ev.preventDefault();
    grownUp.onclick = async () => {
      if (!anyPinSet()) return;
      const pin = (prompt(t('Enter the PIN:')) || '').trim();
      if (!pin) return;
      if (await rightPinOfAny(pin)) open(); else showAlertOverlay({ title: t('Wrong PIN'), body: '' });
    };
    const home = inFamilyApp ? round('🏠', t('Back to the home page'), 'light', goToHomePage) : round('🔄', t('Try again'), 'light', () => location.reload());
    show(stage, 'kid-stuck', t('It does not work right now'), sign('😴', t('It does not work right now')), row(home), grownUp);
  });
}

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

export { round, row, show, person, setupKid, kidStuck, kidCall, kidNobody, kidRing, kidRingOver, kidConnecting, kidCallGone, kidCallScreen, openMirror, closeMirror, openFromHome, kidLayer };
