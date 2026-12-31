// The web client's side of the Android family app (CADS-webconference-android, module android/family). The app loads
// this client in a WebView and injects `familyApp`, a message channel only this origin gets. In a normal browser
// `familyApp` does not exist and everything here does nothing.
//
// To the app:   {type:'hello'}, {type:'contacts', contacts, blocked, onlyContacts}, {type:'signed-out'},
//               {type:'call-gone'}             the call answered on the app's screen cannot be joined any more
//               {type:'layers', open}          whether a back gesture has something to close in here
// From the app: {type:'device', token, key}   where the bridge can wake this device
//               {type:'accept', channel}      the user answered on the app's own call screen
//               {type:'dismiss', channel}     the user declined there; the app has already told the bridge
//               {type:'back'}                 a back gesture, only sent while layers are open
const app = globalThis.familyApp || null;
const inFamilyApp = !!app;

let device = null;
let lastShared = '';

function post(message) {
  app?.postMessage(JSON.stringify(message));
}

function connectFamilyApp({ identity, api, log, onAccept, onDismiss, onBack }) {
  if (!app) return;
  app.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (msg.type === 'accept') onAccept(msg.channel || null);
    else if (msg.type === 'dismiss') onDismiss(msg.channel || null);
    else if (msg.type === 'back') onBack();
    else if (msg.type === 'device') {
      device = { token: msg.token, key: msg.key };
      const resp = await api('/push/register', { body: { email: identity.email, holderPub: identity.holderPub, ...device } });
      if (resp.error) log(`push registration failed (${resp.error}) -- calls only ring while the app is open`);
    }
  };
  post({ type: 'hello' });
}

// The app rings before this client is running, so it needs its own copy of who may ring and under which name.
function shareContacts({ contacts, blocked, onlyContacts }) {
  if (!app) return;
  const message = { type: 'contacts', contacts, blocked, onlyContacts };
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

function reportCallGone() {
  post({ type: 'call-gone' });
}

// Must run while the login is still valid, otherwise the bridge keeps ringing this device for the old account.
async function signOutFamilyApp(email, api) {
  if (!app) return;
  if (device) await api('/push/unregister', { body: { email, token: device.token } });
  await api('/device/sign-out', { body: {} });
  device = null;
  lastShared = '';
  post({ type: 'signed-out' });
}

export { inFamilyApp, connectFamilyApp, shareContacts, reportCallGone, setBackAvailable, signOutFamilyApp };
