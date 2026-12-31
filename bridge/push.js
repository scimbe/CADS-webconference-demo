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

function createPush({ serviceAccount, file, apiBase = 'https://fcm.googleapis.com' }) {
  const account = parseServiceAccount(serviceAccount);
  // email -> [{ token, key, holderPub, passId, updatedAt }]. holderPub is kept because the bridge's directory is lost on a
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

  async function sendOne(device, message, ttlSeconds) {
    const resp = await fetch(`${apiBase}/v1/projects/${account.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: device.token,
          data: { e: encryptFor(device.key, message) },
          android: { priority: 'HIGH', ttl: `${ttlSeconds}s` },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (resp.ok) return true;
    const text = await resp.text();
    if (resp.status === 401) access = null;
    if (text.includes('UNREGISTERED')) { // app uninstalled or token replaced
      if (drop(device.token)) persist();
    } else {
      console.error(`bridge: push failed: ${resp.status} ${text.slice(0, 200)}`);
    }
    return false;
  }

  // Resolves to whether FCM accepted the message for at least one device. Accepted is not the same as delivered.
  // Only devices holding `holderPub` are addressed: the grant is minted for that key, no other device can use it.
  const send = (email, holderPub, message, ttlSeconds) => sendTo(email, (d) => d.holderPub === holderPub, message, ttlSeconds);
  // For what is not tied to a key: every device of this account.
  const sendAll = (email, message, ttlSeconds) => sendTo(email, () => true, message, ttlSeconds);
  async function sendTo(email, match, message, ttlSeconds) {
    if (!account) return false;
    const targets = (devices.get(email) || []).filter(match);
    const results = await Promise.all(targets.map((d) => sendOne(d, message, ttlSeconds).catch((e) => {
      console.error(`bridge: push failed: ${e.message}`);
      return false;
    })));
    return results.includes(true);
  }

  // The key to mint a grant for when the directory does not know this email (closed app, bridge restarted).
  const holderPubOf = (email) => (account ? devices.get(email)?.at(-1)?.holderPub : undefined);

  return { enabled: !!account, register, unregister, dropPass, send, sendAll, holderPubOf };
}

module.exports = { createPush };
