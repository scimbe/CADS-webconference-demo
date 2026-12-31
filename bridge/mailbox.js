// Mailbox: messages, photos and videos for somebody whose client is not open right now. The sender's client encrypts
// (mailbox.js of the web client), so this only ever holds ciphertext. What it does learn: who sends whom how much, when.
//
// An item is a small header per recipient device, sealed to that device's Noise key, plus the body in numbered parts.
// It is deleted as soon as every device it was sealed for has it, at the latest after ITEM_TTL_MS. Paired devices share
// a key; each names itself with a random installation id, and the key counts as served once all of them have the item.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadJson, saveJson, isObject } = require('./state-file.js');

const DAY_MS = 24 * 3600 * 1000;
const ITEM_TTL_MS = 30 * DAY_MS;
const AFTER_FIRST_PICKUP_MS = 3 * DAY_MS; // an old, forgotten device must not keep a picked-up item for a month
const UPLOAD_TTL_MS = 3600 * 1000;
const PART_BYTES = 512 * 1024 + 16; // plain part + GCM tag
const MAX_PARTS = 120; // 60 MB
const MAX_SEALED_CHARS = 4096; // a key, a file name, a type
const MAX_ITEMS_PER_RECIPIENT = 200;
const MAX_BYTES_PER_RECIPIENT = 500 * 1024 * 1024;
const MAX_BYTES_TOTAL = 3 * 1024 * 1024 * 1024;
const KEYS_PER_EMAIL = 5;
const KEY_UNUSED_MS = 90 * DAY_MS;

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[0-9a-f]{32}$/;
const INSTALL_UNUSED_MS = 30 * DAY_MS; // longer away: then it counts as given up
const INSTALLS_PER_KEY = 5;

// Without `dir` the mailbox is off and every route answers 503.
function createMailbox({ dir, now = Date.now }) {
  const enabled = !!dir;
  const items = new Map(); // id -> {id, from, to, parts, sealed: {noisePub: base64}, got: [noisePub], has: {noisePub: [installation]}, received, bytes, createdAt, readyAt, pickedUpAt}
  let keys = {}; // email -> [{noisePub, holderPub, seenAt, by: [device pass id or 'login'], installs: {id: seenAt}}], newest last
  const keysFile = enabled && path.join(dir, 'keys.json');
  const metaFile = (id) => path.join(dir, `${id}.json`);
  const bodyFile = (id) => path.join(dir, `${id}.bin`);

  function writeJson(file, value) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  }

  if (enabled) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    keys = loadJson(keysFile, isObject) || {};
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('damaged-') && now() - fs.statSync(path.join(dir, name)).mtimeMs > ITEM_TTL_MS) fs.rmSync(path.join(dir, name));
      const id = name.split('.')[0];
      if (!ID.test(id)) continue;
      if (!name.endsWith('.json')) { // an upload the restart cut off has no .json yet
        if (!fs.existsSync(metaFile(id))) fs.rmSync(path.join(dir, name), { force: true });
        continue;
      }
      try { items.set(id, JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); } catch (e) {
        console.error(`bridge: setting unreadable mailbox item ${id} aside (${e.code || e.name})`);
        for (const f of [bodyFile(id), metaFile(id)]) if (fs.existsSync(f)) fs.renameSync(f, path.join(dir, `damaged-${path.basename(f)}`));
      }
    }
  }

  function remove(id) {
    items.delete(id);
    fs.rmSync(metaFile(id), { force: true });
    fs.rmSync(bodyFile(id), { force: true });
  }

  function sweep() {
    for (const item of items.values()) {
      const end = !item.readyAt ? item.createdAt + UPLOAD_TTL_MS
        : Math.min(item.readyAt + ITEM_TTL_MS, item.pickedUpAt ? item.pickedUpAt + AFTER_FIRST_PICKUP_MS : Infinity);
      if (now() > end) remove(item.id);
    }
  }

  // Only for a verified email: whoever is listed here can read what is sent to it from now on.
  // passId: the device pass it came with, none after a login in a browser.
  function sawKey(email, holderPub, noisePub, passId = 'login', install = '') {
    if (!enabled) return;
    const list = Object.hasOwn(keys, email) ? keys[email] : [];
    const known = list.find((k) => k.noisePub === noisePub && k.holderPub === holderPub);
    const seen = Object.entries(known?.installs || {}).filter(([id, at]) => id !== install && now() - at < INSTALL_UNUSED_MS);
    if (known?.by?.includes(passId) && now() - known.seenAt < DAY_MS && (!ID.test(install) || now() - (known.installs?.[install] || 0) < DAY_MS)) return;
    const installs = Object.fromEntries([...seen, ...(ID.test(install) ? [[install, now()]] : [])].slice(-INSTALLS_PER_KEY));
    const by = [...(known?.by || []).filter((id) => id !== passId), passId].slice(-10);
    keys[email] = [...list.filter((k) => k !== known && now() - k.seenAt < KEY_UNUSED_MS), { noisePub, holderPub, seenAt: now(), by, installs }].slice(-KEYS_PER_EMAIL);
    try { saveJson(keysFile, keys); } catch (e) { console.error(`bridge: could not persist mailbox keys: ${e.message}`); }
  }

  // A device was locked: nothing more is encrypted for its key, and what already waits for it goes. Unless the key is
  // still in use elsewhere: paired devices share one.
  function dropPass(email, passId, isActive) {
    if (!enabled || !Object.hasOwn(keys, email)) return;
    const before = keys[email];
    keys[email] = before
      .map((k) => (k.by?.includes(passId) ? { ...k, by: k.by.filter((id) => id === 'login' || isActive(id)) } : k))
      .filter((k) => !k.by || k.by.length);
    try { saveJson(keysFile, keys, { forget: true }); } catch (e) { console.error(`bridge: could not persist mailbox keys: ${e.message}`); }
    const gone = before.map((k) => k.noisePub).filter((noisePub) => !keys[email].some((k) => k.noisePub === noisePub));
    if (!gone.length) return;
    for (const item of [...items.values()].filter((i) => i.to === email)) {
      for (const noisePub of gone) delete item.sealed[noisePub];
      item.got = item.got.filter((noisePub) => !gone.includes(noisePub));
      if (item.got.length === Object.keys(item.sealed).length) remove(item.id);
      else if (item.readyAt) try { writeJson(metaFile(item.id), item); } catch (e) { console.error(`bridge: could not persist a mailbox item: ${e.message}`); }
    }
  }
  const keysOf = (email) => (Object.hasOwn(keys, email) ? keys[email] : []).filter((k) => now() - k.seenAt < KEY_UNUSED_MS);

  // -> {id} or {error, status}
  function start(from, { to, parts, sealed }) {
    sweep();
    const known = new Set(keysOf(to).map((k) => k.noisePub));
    const list = Array.isArray(sealed) ? sealed : [];
    if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) return { status: 413, error: 'too large' };
    if (!list.length || list.length > KEYS_PER_EMAIL
      || !list.every((s) => HEX64.test(s?.noisePub) && typeof s.data === 'string' && s.data.length <= MAX_SEALED_CHARS)) {
      return { status: 400, error: 'bad header' };
    }
    if (!list.every((s) => known.has(s.noisePub))) return { status: 409, error: 'unknown device' };
    const waiting = [...items.values()];
    const theirs = waiting.filter((i) => i.to === to);
    const size = parts * PART_BYTES;
    const sum = (l) => l.reduce((n, i) => n + i.parts * PART_BYTES, 0);
    if (theirs.length >= MAX_ITEMS_PER_RECIPIENT || sum(theirs) + size > MAX_BYTES_PER_RECIPIENT || sum(waiting) + size > MAX_BYTES_TOTAL) {
      return { status: 507, error: 'mailbox full' };
    }
    const item = {
      id: crypto.randomBytes(16).toString('hex'), from, to, parts, received: 0, bytes: [],
      sealed: Object.fromEntries(list.map((s) => [s.noisePub, s.data])), got: [], createdAt: now(),
    };
    items.set(item.id, item);
    fs.writeFileSync(bodyFile(item.id), '', { mode: 0o600 });
    return { id: item.id };
  }

  function ready(item) {
    item.readyAt = now();
    writeJson(metaFile(item.id), item);
  }

  // Parts come in order. Sending one again (its answer got lost) is fine. -> {ready} or {error, status}
  function part(from, id, n, bytes) {
    const item = items.get(id);
    if (!item || item.from !== from) return { status: 404, error: 'no such upload' };
    if (n < item.received) return { ready: !!item.readyAt, again: true };
    if (n !== item.received || n >= item.parts) return { status: 409, error: 'part out of order' };
    if (!bytes.length || bytes.length > PART_BYTES) return { status: 413, error: 'bad part size' };
    // an earlier try may have stopped halfway, on a full disk for example
    fs.truncateSync(bodyFile(id), item.bytes.reduce((a, b) => a + b, 0));
    fs.appendFileSync(bodyFile(id), bytes);
    item.bytes.push(bytes.length);
    item.received++;
    try { if (item.received === item.parts) ready(item); } catch (e) { // not stored: the sender has to send this part again
      delete item.readyAt;
      item.bytes.pop();
      item.received--;
      throw e;
    }
    return { ready: !!item.readyAt };
  }

  const mine = (email, id, noisePub, install) => {
    const item = items.get(id);
    return item?.readyAt && item.to === email && Object.hasOwn(item.sealed, noisePub) && !item.got.includes(noisePub)
      && !(Object.hasOwn(item.has || {}, noisePub) && item.has[noisePub].includes(install)) ? item : null;
  };

  function inbox(email, noisePub, install) {
    sweep();
    return [...items.values()].filter((i) => mine(email, i.id, noisePub, install)).sort((a, b) => a.readyAt - b.readyAt)
      .slice(0, 1) // the client asks again after each
      .map((i) => ({ id: i.id, from: i.from, parts: i.parts, sealed: i.sealed[noisePub], ts: i.readyAt }));
  }

  function read(email, noisePub, id, n, install) {
    const item = mine(email, id, noisePub, install);
    if (!item || !Number.isInteger(n) || n < 0 || n >= item.parts) return null;
    const bytes = Buffer.alloc(item.bytes[n]);
    const fd = fs.openSync(bodyFile(id), 'r');
    try { fs.readSync(fd, bytes, 0, bytes.length, item.bytes.slice(0, n).reduce((a, b) => a + b, 0)); } finally { fs.closeSync(fd); }
    return bytes;
  }

  // Without an installation id (an older client) the key counts as served at once.
  function done(email, noisePub, id, install) {
    const item = mine(email, id, noisePub, install);
    if (!item) return;
    let all = true;
    if (ID.test(install)) {
      const has = [...((item.has ||= {})[noisePub] || []), install];
      item.has[noisePub] = has;
      const installs = keysOf(email).find((k) => k.noisePub === noisePub)?.installs || {};
      all = Object.entries(installs).every(([other, at]) => has.includes(other) || now() - at >= INSTALL_UNUSED_MS);
    }
    if (all) item.got.push(noisePub);
    item.pickedUpAt ??= now();
    if (item.got.length === Object.keys(item.sealed).length) remove(id);
    else writeJson(metaFile(id), item);
  }

  const recipientOf = (id) => items.get(id)?.to;
  return { enabled, sawKey, dropPass, keysOf, start, part, inbox, read, done, sweep, recipientOf };
}

module.exports = { createMailbox, PART_BYTES };
