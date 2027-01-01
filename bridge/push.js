// Wakes the Android family app for a call when its web client is not running, via Firebase Cloud Messaging.
// Without a service account every function here is a no-op and callers fall back to today's behaviour ("offline").
//
// The payload is AES-256-GCM encrypted with a key the app generated and handed over at registration, so Google
// relays the wake-up but does not learn who is calling whom.
const crypto = require('crypto');
const { loadJson, saveJson, isObject } = require('./state-file.js');

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const MAX_DEVICES_PER_EMAIL = 5;
const REQUEST_TIMEOUT_MS = 5000;
// Waits before trying again, in seconds. What is only good for a short time, like a call, gets one more try at once.
const SHORT_TTL_S = 60;
const RETRY_SOON_S = [1];
const RETRY_LATER_S = [10, 60, 300]; // Google asks for at least 10 s; a call cannot wait that long
const QUOTA_WAIT_S = 60; // Google asks for at least a minute after a 429

function encryptFor(key, message) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
}

function parseServiceAccount(text) {
  if (!text) return null;
  try {
    const account = JSON.parse(text);
    if (account.project_id && account.client_email && account.private_key && account.token_uri) return account;
    console.error('bridge: FCM service account lacks project_id, client_email, private_key or token_uri -- push stays off');
  } catch (_) {
    // never log the parse error itself: it can quote part of the secret
    console.error('bridge: FCM service account is not valid JSON -- push stays off');
  }
  return null;
}

// passValid: tells whether a device pass can still sign its device in.
function createPush({ serviceAccount, file, apiBase = 'https://fcm.googleapis.com', passValid = () => true }) {
  const account = parseServiceAccount(serviceAccount);
  // email -> [{ token, key, holderPub, passId, app, updatedAt }]. holderPub is kept because the bridge's directory is lost on a
  // restart, and a closed app cannot register again until it has been woken.
  const devices = new Map();
  for (const [email, list] of Object.entries(loadJson(file, isObject) || {})) if (Array.isArray(list)) devices.set(email, list);

  function persist(options) {
    try {
      saveJson(file, Object.fromEntries(devices), options);
    } catch (e) {
      console.error(`bridge: could not persist push devices to ${file}: ${e.message}`);
    }
  }

  function drop(token) {
    let found = false;
    for (const [email, list] of devices) {
      const rest = list.filter((d) => d.token !== token);
      if (rest.length === list.length) continue;
      found = true;
      if (rest.length) devices.set(email, rest);
      else devices.delete(email);
    }
    return found;
  }

  function register(email, { token, key, holderPub, passId, app }) {
    drop(token); // one app install belongs to whoever signed in on it last
    const list = [...(devices.get(email) || []), { token, key, holderPub, passId, app, updatedAt: Date.now() }];
    devices.set(email, list.slice(-MAX_DEVICES_PER_EMAIL));
    persist();
  }

  function unregister(email, token) {
    if (!(devices.get(email) || []).some((d) => d.token === token)) return;
    drop(token);
    persist();
  }

  // The device was locked or signed out: stop waking it.
  function dropPass(passId) {
    const own = [...devices.values()].flat().filter((d) => d.passId === passId);
    for (const device of own) drop(device.token);
    if (own.length) persist({ forget: true });
  }

  let access = null; // { token, expiresAt }
  async function accessToken() {
    if (access && Date.now() < access.expiresAt) return access.token;
    const now = Math.floor(Date.now() / 1000);
    const part = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
      iss: account.client_email, scope: SCOPE, aud: account.token_uri, iat: now, exp: now + 3600,
    })}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.private_key).toString('base64url');
    const resp = await fetch(account.token_uri, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`token endpoint answered ${resp.status}`);
    const body = await resp.json();
    access = { token: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
    return access.token;
  }

  // retryIn: the least number of seconds to wait before another try; missing if another try cannot help.
  async function sendOne(device, message, ttlSeconds, priority) {
    const resp = await fetch(`${apiBase}/v1/projects/${account.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: device.token,
          data: { e: encryptFor(device.key, message) },
          android: { priority, ttl: `${ttlSeconds}s` },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (resp.ok) return { ok: true };
    const text = await resp.text();
    if (resp.status === 401) access = null;
    if (text.includes('UNREGISTERED')) { // app uninstalled or token replaced
      if (drop(device.token)) persist();
    } else {
      console.error(`bridge: push failed: ${resp.status} ${text.slice(0, 200)}`);
      const asked = Number(resp.headers.get('retry-after')) || 0;
      if (resp.status === 429) return { ok: false, retryIn: Math.max(QUOTA_WAIT_S, asked) };
      if (resp.status === 401 || resp.status >= 500) return { ok: false, retryIn: asked };
    }
    return { ok: false };
  }

  // Tries again after a short failure at Google or on the way there. A call waits for the outcome, because the caller is
  // told "offline" otherwise; everything else goes on in the background.
  function deliver(email, token, message, ttlSeconds, priority, wanted) {
    const until = Date.now() + ttlSeconds * 1000;
    const soon = ttlSeconds < SHORT_TTL_S;
    const waits = soon ? RETRY_SOON_S : RETRY_LATER_S;
    const attempt = async (n) => {
      const device = (devices.get(email) || []).find((d) => d.token === token); // locked or signed out meanwhile?
      const ttl = Math.ceil((until - Date.now()) / 1000);
      if (!device || ttl <= 0 || !wanted()) return false;
      const { ok, retryIn } = await sendOne(device, message, ttl, priority).catch((e) => {
        console.error(`bridge: push failed: ${e.message}`);
        return { ok: false, retryIn: 0 };
      });
      if (ok || retryIn === undefined || n === waits.length) return ok;
      if (soon && retryIn > waits[n]) return false;
      const ms = Math.max(waits[n], retryIn) * 1000;
      if (Date.now() + ms >= until) return false;
      const next = new Promise((r) => { setTimeout(r, ms).unref(); }).then(() => attempt(n + 1));
      return soon ? next : false;
    };
    return attempt(0);
  }

  // Without a valid pass, answering would lead to the login page. Mail still goes there: opening the app and signing in helps.
  const canAnswer = (d) => !d.passId || passValid(d.passId);

  // Resolves to whether FCM accepted the message for at least one device. Accepted is not the same as delivered.
  // Only devices holding `holderPub` are addressed: the grant is minted for that key, no other device can use it.
  // wanted: asked before every try, false if the message has become pointless.
  const send = (email, holderPub, message, ttlSeconds, options) => sendTo(email, (d) => d.holderPub === holderPub, message, ttlSeconds, options);
  // For what is not tied to a key: every device of this account.
  const sendAll = (email, message, ttlSeconds) => sendTo(email, () => true, message, ttlSeconds);
  async function sendTo(email, match, message, ttlSeconds, { priority = 'HIGH', wanted = () => true } = {}) {
    if (!account) return false;
    const targets = (devices.get(email) || []).filter((d) => match(d) && (message.type !== 'call' || canAnswer(d)));
    const results = await Promise.all(targets.map((d) => deliver(email, d.token, message, ttlSeconds, priority, wanted)));
    return results.includes(true);
  }

  // The key to mint a grant for when the directory does not know this email (closed app, bridge restarted).
  const holderPubOf = (email) => (account ? devices.get(email)?.findLast(canAnswer)?.holderPub : undefined);

  // The app version a device named when it registered, if it did.
  const appOf = (passId) => [...devices.values()].flat().findLast((d) => d.passId === passId)?.app;

  return { enabled: !!account, register, unregister, dropPass, send, sendAll, holderPubOf, appOf };
}

module.exports = { createPush };
