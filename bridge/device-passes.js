// Device passes: keep a phone or tablet of the Android family app signed in after one real login, so that answering a
// call never asks for a password. The login gate's own session ends after 8 hours and always asks for it again.
//
// A pass is a random value in an HttpOnly cookie; only its SHA-256 is stored here. It is weaker than a login on purpose:
// PASS_PATHS below is all it opens (calls, chats, own settings). Everything else, above all administration, handing
// the account's keys to another device, and creating or listing passes, still needs the gate. The origin's Caddyfile asks check() before the
// gate and falls back to the gate on a "no".
const crypto = require('crypto');
const fs = require('fs');

const COOKIE = '__Host-wc_device';
const IDLE_LIMIT_MS = 90 * 24 * 3600 * 1000; // every use starts this anew
const COOKIE_MAX_AGE_S = 400 * 24 * 3600; // the longest browsers keep one; IDLE_LIMIT_MS is what counts
const TOUCH_EVERY_MS = 3600 * 1000; // lastUsedAt is not worth a disk write per request
const MAX_PER_EMAIL = 10;
const HANDOVER_TTL_MS = 2 * 60 * 1000;

const PASS_PATHS = new Set([
  '/ws/channel', '/api/ws',
  '/api/whoami', '/api/is-admin', // is-admin answers false for a pass
  '/api/register', '/api/heartbeat', '/api/presence', '/api/contacts', '/api/contact-requests', '/api/contact-requests/clear',
  '/api/call', '/api/attest', '/api/cancel', '/api/decline', '/api/call-status', '/api/incoming',
  '/api/media-fallback', '/api/ice-config', '/api/ice-outcome',
  '/api/mailbox/keys', '/api/mailbox/start', '/api/mailbox/part', '/api/mailbox/inbox', '/api/mailbox/read', '/api/mailbox/done',
  '/api/sync/push', '/api/sync/pull', '/api/push/register', '/api/push/unregister',
  '/api/pair/offer', '/api/pair/poll', // receiving an account's keys; somebody signed in elsewhere has to enter the code
  '/api/report',
  '/api/device/sign-out',
]);

const hashOf = (value) => crypto.createHash('sha256').update(value).digest('hex');

function cookieValue(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return null;
}

// "Mozilla/5.0 (Linux; Android 14; SM-X200 Build/UP1A; wv) ..." -> "SM-X200". Only a label for the list.
function deviceName(userAgent) {
  const model = /Android [^;)]*; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(userAgent || '')?.[1];
  return (model || 'Unknown device').replace(/[^\w .+()-]/g, '').slice(0, 60);
}

const cookieHeader = (value, maxAge) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;

// Without `file` passes are off: none is issued and none is accepted.
function createDevicePasses({ file, now = Date.now }) {
  const passes = new Map(); // hash -> { id, email, name, createdAt, lastUsedAt }
  if (file) {
    try {
      for (const [hash, pass] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) passes.set(hash, pass);
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`bridge: could not load ${file}: ${e.message} -- devices have to sign in again`);
    }
  }

  function persist() {
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(passes)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  const expired = (pass) => now() - pass.lastUsedAt > IDLE_LIMIT_MS;

  // The valid pass a request carries, or null.
  function of(req) {
    const value = file && cookieValue(req);
    if (!value) return null;
    const pass = passes.get(hashOf(value));
    if (!pass || expired(pass)) return null;
    if (now() - pass.lastUsedAt > TOUCH_EVERY_MS) {
      pass.lastUsedAt = now();
      try { persist(); } catch (e) { console.error(`bridge: could not persist device passes: ${e.message}`); }
    }
    return pass;
  }

  // For the origin's Caddyfile: the e-mail this request may act as, or null for "ask the gate".
  function check(req) {
    let path;
    try {
      // parsed exactly like the bridge's own router, so both always mean the same route
      path = new URL(req.headers['x-forwarded-uri'], 'http://bridge').pathname;
      // a page of another site may make the browser send the cookie along, but it cannot hide where it comes from
      const { origin } = req.headers;
      if (origin && new URL(origin).host !== req.headers['x-forwarded-host']) return null;
    } catch (_) {
      return null;
    }
    return PASS_PATHS.has(path) ? of(req)?.email || null : null;
  }

  // Returns the Set-Cookie header. Throws when it cannot be stored: a pass nobody can revoke must not exist.
  function issue(email, req) {
    for (const [hash, pass] of passes) if (expired(pass)) passes.delete(hash);
    const value = crypto.randomBytes(32).toString('base64url');
    const hash = hashOf(value);
    passes.set(hash, {
      id: crypto.randomUUID(), email, name: deviceName(req.headers['user-agent']), createdAt: now(), lastUsedAt: now(),
    });
    const own = [...passes].filter(([, p]) => p.email === email);
    const surplus = own.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt).filter(([h]) => h !== hash).slice(0, Math.max(0, own.length - MAX_PER_EMAIL));
    for (const [h] of surplus) passes.delete(h);
    try {
      persist();
    } catch (e) {
      passes.delete(hash);
      throw e;
    }
    return cookieHeader(value, COOKIE_MAX_AGE_S);
  }

  // The browser that just logged in gets a code for the app that knows the secret behind `challenge`.
  const handovers = new Map(); // code -> { email, challenge, until }
  function handover(email, challenge) {
    for (const [code, h] of handovers) if (now() > h.until) handovers.delete(code);
    const code = crypto.randomBytes(32).toString('base64url');
    handovers.set(code, { email, challenge, until: now() + HANDOVER_TTL_MS });
    return code;
  }

  // The Set-Cookie header with a new pass, or null. A code works once, whatever the outcome.
  function redeem(code, verifier, req) {
    const h = handovers.get(code);
    handovers.delete(code);
    if (!h || now() > h.until || typeof verifier !== 'string') return null;
    if (crypto.createHash('sha256').update(verifier).digest('base64url') !== h.challenge) return null;
    return issue(h.email, req);
  }

  // Removes every pass `match` selects and returns them. In force at once; throws if a restart would bring them back.
  function revoke(match) {
    const gone = [];
    for (const [hash, pass] of passes) {
      if (!match(pass)) continue;
      passes.delete(hash);
      gone.push(pass);
    }
    if (gone.length) persist();
    return gone;
  }

  const list = () => [...passes.values()].filter((p) => !expired(p)).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  // Browsers cap a cookie's life, so an app in use gets the same value again with a fresh one.
  const renewedCookie = (req) => (of(req) ? cookieHeader(cookieValue(req), COOKIE_MAX_AGE_S) : null);

  return { enabled: !!file, of, check, handover, redeem, revoke, list, renewedCookie, clearedCookie: cookieHeader('', 0) };
}

module.exports = { createDevicePasses, deviceName };
