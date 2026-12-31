// The camera of the chat: take a photo or a video, or speak a message, look at it, send it. Works on the page itself,
// because the file chooser of an Android WebView offers no camera. Also draws a voice message as a player.
import { incomingCard, callScreen, log } from './ui-dom.js';
import { MAX_MAIL_BYTES } from './mailbox.js';
import { t } from './texts.js';

const screen = document.getElementById('chat-camera');
const VIDEO_BITS = 2_500_000;
const STOP_AT_BYTES = MAX_MAIL_BYTES * 0.93; // the last piece comes after stop()
const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
// mp4 first: older iPhones do not play webm.
const VOICE_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
const VOICE_BITS = 96_000; // some AAC encoders refuse less at 48 kHz; a minute is 0.7 MB
const VOICE_MAX_MS = 60_000;
const CAMERA = { width: { ideal: 1920 }, height: { ideal: 1080 } };

const IDLE_MS = 10 * 60_000; // a forgotten preview would keep the camera and the screen on until the battery is empty

let idleTimer = null;
let turn = 0;          // which opening of the screen is up; slow answers for an earlier one are dropped
let stream = null;
let recorder = null;
let discard = false;   // the running recording is not wanted any more
let url = null;
let facing = 'environment';
let onSend = null;
let opener = null;

function button(icon, label, run, kind = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `chat-camera-btn ${kind}`;
  b.textContent = icon;
  b.setAttribute('aria-label', label);
  b.onclick = run;
  return b;
}
function bar(...buttons) {
  const d = document.createElement('div');
  d.className = 'chat-camera-bar';
  d.append(...buttons);
  return d;
}

function release() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (url) URL.revokeObjectURL(url);
  url = null;
}
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---- Listening: one large ▶ / ⏸, never by itself, and only one at a time.

let playing = null; // {audio, stop()}
const stopVoice = () => playing?.stop();
// load() -> the recording; onPlay is told once it could be read.
function voicePlayer(load, onPlay = () => {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'voice-player';
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'voice-label';
  b.append(icon, label);
  const show = (paused, note) => {
    icon.textContent = paused ? '▶' : '⏸';
    label.textContent = note;
    b.setAttribute('aria-label', paused ? t('Listen') : t('Pause'));
  };
  const ready = () => show(true, t('Voice message'));
  const failed = () => { mine?.stop(); label.textContent = t('⚠ Could not be opened -- tap to try again'); };
  let mine = null;
  ready();
  b.onclick = async () => {
    if (mine) { if (mine.audio.paused) mine.audio.play().catch(() => {}); else mine.audio.pause(); return; }
    b.disabled = true;
    const blob = await Promise.resolve().then(load).catch(() => null);
    b.disabled = false;
    if (!blob) { failed(); return; }
    if (!b.isConnected) return;
    stopVoice();
    const audio = new Audio();
    const src = URL.createObjectURL(blob);
    const me = playing = mine = {
      audio,
      stop() {
        audio.pause();
        audio.onerror = audio.onpause = audio.ontimeupdate = null;
        URL.revokeObjectURL(src);
        if (playing === me) playing = null;
        mine = null;
        ready();
      },
    };
    audio.onplay = audio.ontimeupdate = () => { if (!b.isConnected) me.stop(); else if (!audio.paused) show(false, clock(audio.currentTime * 1000)); };
    audio.onpause = () => show(true, clock(audio.currentTime * 1000));
    audio.onended = me.stop;
    audio.onerror = failed;
    audio.src = src;
    onPlay(blob);
    audio.play().catch(() => {}); // an unreadable one also says so through onerror
  };
  return b;
}

// ---- The screen

function close() {
  if (screen.hidden) return;
  turn++;
  discard = true;
  stopVoice();
  if (recorder?.state === 'recording') recorder.stop();
  recorder = null;
  release();
  screen.hidden = true;
  screen.replaceChildren();
  onSend = null;
  opener?.focus({ preventScroll: true });
}

function message(text) {
  const p = document.createElement('p');
  p.className = 'chat-camera-note';
  p.setAttribute('role', 'alert');
  p.textContent = text;
  screen.replaceChildren(p, bar(button('✕', t('Close'), close)));
}

// Opens the camera; `send(blob, name)` gets what the person decided to send.
const openChatCamera = (send) => open(send, live);
// The same for a spoken message.
const openVoice = (send) => open(send, voice);
async function open(send, first) {
  stopVoice();
  onSend = send;
  opener = document.activeElement;
  screen.hidden = false;
  await first();
}

async function live() {
  const mine = ++turn;
  release();
  screen.setAttribute('aria-label', t('Camera'));
  screen.replaceChildren(bar(button('✕', t('Close'), close)));
  let got;
  try {
    got = await navigator.mediaDevices.getUserMedia({ video: { ...CAMERA, facingMode: facing } });
  } catch (e) {
    if (mine !== turn) return;
    log(`chat camera: ${e.name || e}`);
    message(e.name === 'NotAllowedError' ? t('The camera is not allowed. Allow it in the settings of this app or browser.') : t('No camera available.'));
    return;
  }
  if (mine !== turn) { got.getTracks().forEach((t) => t.stop()); return; }
  stream = got;
  // Every other step on this screen takes a new turn, so this ends only the preview, never a recording or its review.
  const touched = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (mine === turn) close(); }, IDLE_MS);
  };
  screen.onpointerdown = touched;
  touched();
  const view = document.createElement('video');
  view.muted = view.autoplay = view.playsInline = true;
  view.className = 'chat-camera-view';
  view.classList.toggle('mirrored', (got.getVideoTracks()[0].getSettings().facingMode ?? facing) === 'user');
  view.srcObject = got;
  view.play().catch(() => {});
  const photo = button('📷', t('Take a photo'), () => takePhoto(view), 'main');
  photo.disabled = true;
  view.onloadeddata = () => { photo.disabled = false; };
  const parts = [button('✕', t('Close'), close), photo];
  if (typeof MediaRecorder === 'function') parts.push(button('🎬', t('Record a video'), () => record(view)), button('🎤', t('Voice message'), voice));
  const cameras = await navigator.mediaDevices.enumerateDevices().then((all) => all.filter((d) => d.kind === 'videoinput').length, () => 1);
  if (mine !== turn) return;
  if (cameras > 1) parts.push(button('🔄', t('Switch camera'), () => { facing = facing === 'user' ? 'environment' : 'user'; live(); }));
  screen.replaceChildren(view, bar(...parts));
  photo.focus({ preventScroll: true });
}

const fileName = (kind, ext) => {
  const d = new Date(), two = (n) => String(n).padStart(2, '0');
  return `${kind} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.${ext}`;
};

async function takePhoto(view) {
  const mine = turn;
  const c = document.createElement('canvas');
  c.width = view.videoWidth;
  c.height = view.videoHeight;
  c.getContext('2d').drawImage(view, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  if (mine !== turn) return;
  if (blob) review(blob, fileName(t('Photo'), 'jpg')); else message(t('That did not work.'));
}

async function record(view) {
  const mine = ++turn; // nothing else on this screen may start meanwhile
  const wait = bar(button('✕', t('Close'), close));
  screen.replaceChildren(view, wait);
  // Only now: a photo needs no microphone. Without one the video has no sound.
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => { log(`chat camera: no sound (${e.name || e})`); return null; });
  if (mine !== turn) { mic?.getTracks().forEach((t) => t.stop()); return; }
  mic?.getAudioTracks().forEach((t) => stream.addTrack(t));
  running(mine, view, { mimeType: VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)), videoBitsPerSecond: VIDEO_BITS }, 'Video', live);
}

// Two presses on purpose: the first only opens this, so nobody is recorded by accident.
function voice() {
  turn++;
  release();
  screen.setAttribute('aria-label', t('Voice message'));
  if (typeof MediaRecorder !== 'function') { message(t('Recording does not work on this device.')); return; }
  const start = button('⏺', t('Start recording'), async () => {
    const mine = ++turn;
    screen.replaceChildren(bar(button('✕', t('Close'), close)));
    let got;
    try {
      got = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      if (mine !== turn) return;
      log(`voice message: ${e.name || e}`);
      message(e.name === 'NotAllowedError' ? t('The microphone is not allowed. Allow it in the settings of this app or browser.') : t('Recording does not work on this device.'));
      return;
    }
    if (mine !== turn) { got.getTracks().forEach((t) => t.stop()); return; }
    stream = got;
    const type = VOICE_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    running(mine, voiceSign('🎤'), { mimeType: type, audioBitsPerSecond: VOICE_BITS }, t('Voice message'), voice, VOICE_MAX_MS);
  }, 'main record');
  screen.replaceChildren(voiceSign('🎤'), bar(button('✕', t('Close'), close), start));
  start.focus({ preventScroll: true });
}
function voiceSign(picture) {
  const e = document.createElement('div');
  e.className = 'chat-camera-voice';
  e.setAttribute('aria-hidden', 'true');
  e.textContent = picture;
  return e;
}

// Records `stream` until somebody stops it. `kind` begins the file name, `again` is where "Take again" leads.
function running(mine, view, options, kind, again, most = Infinity) {
  const pieces = [];
  let size = 0, rec;
  discard = false;
  try {
    rec = new MediaRecorder(stream, options);
    rec.start(1000);
  } catch (e) {
    log(`chat camera: ${e.message || e}`);
    release();
    message(t('Recording does not work on this device.'));
    return;
  }
  recorder = rec;
  const time = document.createElement('span');
  time.className = 'chat-camera-time';
  const started = Date.now();
  const tick = () => {
    const ms = Date.now() - started;
    time.textContent = `🔴 ${clock(ms)}`;
    if (ms >= most && rec.state === 'recording') rec.stop();
  };
  tick();
  const ticking = setInterval(tick, 500);
  rec.ondataavailable = ({ data }) => {
    pieces.push(data);
    size += data.size;
    if (size > STOP_AT_BYTES && rec.state === 'recording') rec.stop();
  };
  rec.onerror = (ev) => log(`chat camera: ${ev.error?.name || 'recording failed'}`);
  rec.onstop = () => {
    clearInterval(ticking);
    if (recorder === rec) recorder = null;
    if (mine !== turn || discard) return;
    const type = rec.mimeType.split(';')[0] || 'video/webm';
    const blob = new Blob(pieces, { type });
    if (blob.size) review(blob, fileName(kind, type.endsWith('/mp4') ? (type === 'audio/mp4' ? 'm4a' : 'mp4') : 'webm'), again); else message(t('That did not work.'));
  };
  const stop = button('⏹', t('Stop recording'), () => { if (rec.state === 'recording') rec.stop(); }, 'main');
  screen.replaceChildren(view, time, bar(stop));
  stop.focus({ preventScroll: true });
}

function review(blob, name, again = live) {
  turn++;
  release();
  url = URL.createObjectURL(blob); // also says that something is kept here, see yieldCamera
  const video = blob.type.startsWith('video/');
  let e;
  if (blob.type.startsWith('audio/')) {
    e = document.createElement('div');
    e.className = 'chat-camera-voice';
    e.append(voicePlayer(() => blob));
  } else {
    e = document.createElement(video ? 'video' : 'img');
    e.className = 'chat-camera-view';
    if (video) { e.controls = true; e.playsInline = true; } else e.alt = t('The photo you took');
    e.src = url;
  }
  const send = button('➤', t('Send'), () => { const run = onSend; close(); run?.(blob, name); }, 'main');
  screen.replaceChildren(e, bar(button('✕', t('Close'), close), button('↩', t('Take again'), again), send));
  send.focus({ preventScroll: true });
}

// A call needs the camera itself, and a hidden page must not keep it: a recording is kept for later, the rest ends.
function yieldCamera() {
  if (screen.hidden) return;
  if (recorder?.state === 'recording') recorder.stop();
  else if (!url) close();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) yieldCamera(); });
const watch = new MutationObserver(() => {
  if (!callScreen.hidden || !incomingCard.hidden) stopVoice();
  if (!callScreen.hidden) close();
  else if (!incomingCard.hidden) yieldCamera();
});
for (const el of [incomingCard, callScreen]) watch.observe(el, { attributes: true, attributeFilter: ['hidden'] });

// For the back gesture (navigation.js)
const cameraLayer = { open: () => !screen.hidden, close };

export { openChatCamera, openVoice, voicePlayer, stopVoice, cameraLayer };
