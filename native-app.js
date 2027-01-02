// The web client's side of the Android family app (CADS-webconference-android, module android/family). The app loads
// this client in a WebView and injects `familyApp`, a message channel only this origin gets. In a normal browser
// `familyApp` does not exist and everything here does nothing.
//
// To the app:   {type:'hello'}, {type:'signed-out'},
//               {type:'contacts', contacts, blocked, onlyContacts, kid, groups}  who may ring, and under which name. groups: tag
//                                              of a family group -> whether it may notify; false if it is muted or, in
//                                              kids' mode, not allowed for the child. Older apps ignore it
//               {type:'call-gone'}             the call answered on the app's screen cannot be joined any more
//               {type:'layers', open}          whether a back gesture has something to close in here
//               {type:'call-with', email}      this page is a call with this person
//               {type:'call-over'}             it has ended, the start page is on its way
//               {type:'missed-seen', from}     somebody has seen that this person called
//               {type:'open-settings', what}   'app' or 'notifications': open Android's settings for this app (from 0.7.0)
//               {type:'check-update'}          look for a new version now, answered with 'update'
//               {type:'test-buzz'}             vibrate once, answered with 'buzz' (from 0.9.1)
//               {type:'save', name, mime, size}, then {type:'save-part', data} in base64 until size is reached: put a
//                                              file into the device's gallery or downloads; each answered with 'saved'
//               {type:'share-taken'}           a shared picture is sent or dropped, url is not needed any more
//               {type:'opened'}                the page has taken over what 'open' asked for
//               {type:'kid-state', state}      kids' mode: 'calling', 'mirror' or 'idle'
//               {type:'cards', waiting}        kids' mode: whether a message from Mama or Papa has not been shown yet
//               {type:'speak', text}           read this aloud; empty: be quiet
//               {type:'can-speak'}             can this device read aloud? Only a yes is answered, with the same type
//               {type:'kid-leave', result, home}  kids' mode: done, back to where the child came from; result 'unanswered'
//                                              if nobody could be reached; home: the child asked to leave, so leave
//                                              even if it opened this app itself
// From the app: {type:'app', version, save, notify, settings}  its version; save: it can store files on this device;
//                                              notify: Android lets it show notifications; settings: it understands
//                                              'open-settings'. Comes again whenever the app is back on the screen
//               {type:'missed', calls: [{from, at}]}  calls nobody answered while this client was not running
//               {type:'update', state}        'current', 'loading', 'ready' (Android may ask now), 'failed', and from 0.9.2
//                                              'refused' (by Android) or 'later' (not during a call)
//               {type:'saved', ok}
//               {type:'buzz', why}            'ok', or what keeps the device from vibrating: 'silent', 'dnd', 'off' (Android's
//                                              main switch), 'messages' (only for those) or 'none' (it cannot)
//               {type:'open', what:'callback', from}  a tap on "missed call"
//               {type:'device', token, key}   where the bridge can wake this device; can come more than once
//               {type:'accept', channel}      the user answered on the app's own call screen
//               {type:'dismiss', channel}     the user declined there; the app has already told the bridge
//               {type:'back'}                 a back gesture, only sent while layers are open
//               {type:'open', what, contact}  kids' mode: the tablet's home page wants 'mirror', or 'call' with a start code
//               {type:'background'}           the app is no longer on the screen
//               {type:'open', what:'share', url, name, size}  another app shares a picture or video: fetch it from url.
//                                              Not only in kids' mode, like the next one
//               {type:'open', what:'mail', from}  the user tapped the message about something new from that person
//               {type:'open', what:'card'}    kids' mode: show what Mama or Papa have sent, then 'kid-leave' (from 0.9.0)
//               {type:'can-go-home'}          the app understands 'home' above (from 0.5.2)
import { showAlertOverlay } from './ui-dom.js';
import { t } from './texts.js';

const app = globalThis.familyApp || null;
const inFamilyApp = !!app;

let device = null;
let registered = false;     // the bridge can wake this device with a push
let pushRetry = null;       // the timer for the next try
const PUSH_RETRY_MS = [15000, 60000, 300000];
let lastShared = '';
let appInfo = null;         // {version, save}; stays null with an app from before 0.6.3
let gotAppInfo = null;
const appInfoCame = new Promise((r) => { gotAppInfo = r; });
let savedAnswer = null;
let canRead = null;
const SETTINGS_KEY = 'ct-webconference-app-settings'; // the call page never says 'hello', so it knows this from the start page

function post(message) {
  app?.postMessage(JSON.stringify(message));
}

async function registerPush(identity, api, log, tries = 0) {
  clearTimeout(pushRetry);
  const mine = device;
  const resp = await api('/push/register', { body: { email: identity.email, holderPub: identity.holderPub, app: appInfo?.version, ...mine } });
  if (device !== mine) return; // a newer one has taken over, or nobody is signed in any more
  if (!resp.error) { registered = true; return; }
  log(`push registration failed (${resp.error}) -- calls only ring while the app is open`);
  if (resp._status >= 400 && resp._status < 500 && resp._status !== 429) { registered = false; return; } // it will not change its mind
  pushRetry = setTimeout(() => registerPush(identity, api, log, tries + 1), PUSH_RETRY_MS[Math.min(tries, PUSH_RETRY_MS.length - 1)]);
}

function connectFamilyApp({ identity, api, log, onAccept, onDismiss, onBack, onOpen, onBackground, onMissed, onApp, onUpdate, onBuzz }) {
  if (!app) return;
  app.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (msg.type === 'accept') onAccept(msg.channel || null);
    else if (msg.type === 'dismiss') onDismiss(msg.channel || null);
    else if (msg.type === 'back') onBack();
    else if (msg.type === 'open') { post({ type: 'opened' }); onOpen(msg); }
    else if (msg.type === 'background') onBackground();
    else if (msg.type === 'missed') onMissed(Array.isArray(msg.calls) ? msg.calls : []);
    else if (msg.type === 'app') {
      appInfo = msg;
      sessionStorage.setItem(SETTINGS_KEY, msg.settings === true ? '1' : '0');
      gotAppInfo();
      onApp(msg);
    }
    else if (msg.type === 'update') onUpdate(msg.state);
    else if (msg.type === 'buzz') onBuzz(msg.why);
    else if (msg.type === 'saved') savedAnswer?.(msg.ok === true);
    else if (msg.type === 'can-speak') canRead?.();
    else if (msg.type === 'can-go-home') document.getElementById('kid-home-btn').hidden = false;
    else if (msg.type === 'device') {
      if (device?.token !== msg.token || device.key !== msg.key) registered = false; // the same one again stays registered
      device = { token: msg.token, key: msg.key };
      registerPush(identity, api, log);
    }
  };
  post({ type: 'hello' });
}

// The app rings before this client is running, so it needs its own copy of who may ring and under which name.
function shareContacts({ contacts, blocked, onlyContacts, kid, groups }) {
  if (!app) return;
  const message = { type: 'contacts', contacts, blocked, onlyContacts, kid, groups };
  const text = JSON.stringify(message);
  if (text === lastShared) return;
  lastShared = text;
  post(message);
}

let layersOpen = false;
function setBackAvailable(open) {
  if (open === layersOpen) return;
  layersOpen = open;
  post({ type: 'layers', open });
}

const reportKidState = (state) => post({ type: 'kid-state', state });
const leaveKidScreen = (result) => post({ type: 'kid-leave', result });
const reportCards = (waiting) => post({ type: 'cards', waiting });
let reading = false;
function readAloud(text) {
  if (!text && !reading) return;
  reading = !!text;
  post({ type: 'speak', text });
}
// Runs `then` if this device can read aloud without the network; an app before 0.9.0 and a browser never answer.
function whenItCanRead(then) {
  canRead = then;
  post({ type: 'can-speak' });
}
const reportMissedSeen = (from) => post({ type: 'missed-seen', from });
const testBuzz = () => post({ type: 'test-buzz' });
const checkForUpdate = () => post({ type: 'check-update' });

// what: 'app' (camera, microphone) or 'notifications'. An app from before 0.7.0 ignores the message, so say the way.
function openAppSettings(what) {
  if (!app) return;
  post({ type: 'open-settings', what });
  if (sessionStorage.getItem(SETTINGS_KEY) === '1') return;
  showAlertOverlay({
    title: t('Please switch it on in the settings'),
    body: what === 'notifications' ? t('Android settings → Apps → Familienruf → Notifications') : t('Android settings → Apps → Familienruf → Permissions'),
  });
}

const SAVE_PART = 384 * 1024; // a multiple of 3, so the pieces of base64 have no padding in between
const canSave = () => appInfo?.save === true;
const base64 = (blob) => new Promise((done, failed) => {
  const r = new FileReader();
  r.onload = () => done(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => failed(r.error);
  r.readAsDataURL(blob);
});
const askApp = (message) => new Promise((done) => {
  const timer = setTimeout(() => savedAnswer(false), 30000);
  savedAnswer = (ok) => { clearTimeout(timer); savedAnswer = null; done(ok); };
  post(message);
});
let saving = Promise.resolve();
// One file after the other. Says whether it is on the device now.
function saveToDevice(blob, name) {
  const run = async () => {
    if (!app) return false;
    await Promise.race([appInfoCame, new Promise((r) => setTimeout(r, 5000))]);
    if (!canSave() || !blob.size) return false;
    if (!await askApp({ type: 'save', name: name || 'file', mime: blob.type, size: blob.size })) return false;
    for (let at = 0; at < blob.size; at += SAVE_PART) {
      if (!await askApp({ type: 'save-part', data: await base64(blob.slice(at, at + SAVE_PART)) })) return false;
    }
    return true;
  };
  return (saving = saving.then(run).catch(() => false));
}

const wakesByPush = () => registered;
const reportShareTaken = () => post({ type: 'share-taken' });
const goToHomePage = () => post({ type: 'kid-leave', home: true });

// The call is over, the start page may still take a while. / Who this call is with.
const reportCallOver = () => post({ type: 'call-over' });
const reportCallWith = (email) => { if (email) post({ type: 'call-with', email }); };

function reportCallGone() {
  post({ type: 'call-gone' });
}

const SIGN_OUT_WAIT_MS = 5000;
// Must run while the login is still valid, otherwise the bridge keeps ringing this device for the old account.
async function signOutFamilyApp(email, api) {
  if (!app) return;
  const token = device?.token;
  device = null;
  clearTimeout(pushRetry);
  // Without a network a request can hang for minutes, and the app must hear about it in any case.
  const ask = (path, body) => Promise.race([api(path, { body }), new Promise((r) => setTimeout(() => r({ error: 'no answer' }), SIGN_OUT_WAIT_MS))]);
  if (token) await ask('/push/unregister', { email, token });
  const resp = await ask('/device/sign-out', {});
  registered = false;
  lastShared = '';
  post({ type: 'signed-out' });
  // The pass is an HttpOnly cookie: only the bridge or, from 0.7.0, the app can take it away.
  if (resp.error) await showAlertOverlay({
    title: t('No connection'),
    body: t('This device may still be signed in. Please open Familienruf in a web browser and lock it there: Settings → Phones and tablets.'),
  });
}

export { reportCards, readAloud, whenItCanRead, wakesByPush, reportCallOver, reportCallWith, reportMissedSeen, testBuzz, checkForUpdate, openAppSettings, canSave, saveToDevice, inFamilyApp, connectFamilyApp, shareContacts, reportCallGone, reportKidState, leaveKidScreen, reportShareTaken, goToHomePage, setBackAvailable, signOutFamilyApp };
