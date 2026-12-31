// Mailbox: messages, photos and videos for somebody whose client is not open right now. The sender's client encrypts
// (mailbox.js of the web client), so this only ever holds ciphertext. What it does learn: who sends whom how much, when.
//
// An item is a small header per recipient device, sealed to that device's Noise key, plus the body in numbered parts.
// It is deleted as soon as every device it was sealed for has it, at the latest after ITEM_TTL_MS. Paired devices share
// a key; each names itself with a random installation id, and the key counts as served once all of them have the item.
//
// A message to a group is uploaded once, with headers for every recipient. When it is complete, each recipient gets an item
// of their own whose body is a hard link to the one file: the last one to pick it up frees the space, and picking up,
// deleting and cleaning up do not have to know that there were several. An older bridge reads these items as well.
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
const MAX_RECIPIENTS = 20;
const MB = 1024 * 1024;
const MAX_ITEMS_PER_RECIPIENT = 500;
const MAX_BYTES_PER_RECIPIENT = 500 * MB;
const MAX_BYTES_TOTAL = 3 * 1024 * MB;
// One sender alone cannot fill a mailbox, or the whole store, for everybody else.
const MAX_ITEMS_PER_SENDER = 150; // to one recipient
const QUIET_SHARE = 0.5; // of both limits in items, for quiet ones: reactions must leave room for messages
const MAX_BYTES_PER_SENDER = 260 * MB; // to one recipient: four of the largest films
const MAX_BYTES_SENT = 1536 * MB; // to all of them
const MAX_OPEN_UPLOADS = 8;
const SMALL_RESERVE = 25 * MB; // on top of every limit in bytes, for items of one part: texts arrive when films fill the rest
const STALLED_MS = 5 * 60 * 1000; // longer than one part may take (requestTimeout in server.js)
const KEYS_PER_EMAIL = 5;
const KEY_UNUSED_MS = 90 * DAY_MS;

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[0-9a-f]{32}$/;
const INSTALL_UNUSED_MS = 30 * DAY_MS; // longer away: then it counts as given up
const INSTALLS_PER_KEY = 5;

// Without `dir` the mailbox is off and every route answers 503.
function createMailbox({ dir, now = Date.now }) {
  const enabled = !!dir;
  // of: the upload this came from, if others got it as well
  const items = new Map(); // id -> {id, from, to, parts, sealed: {noisePub: base64}, got: [noisePub], has: {noisePub: [installation]}, received, bytes, createdAt, readyAt, pickedUpAt, of}
  // Complete ones stay listed for a while (readyAt set): the sender may have missed the answer to the last part.
  const uploads = new Map(); // id -> {id, from, parts, received, bytes, createdAt, activeAt, readyAt, recipients: [{to, sealed, tag, quiet}]}
  let keys = {}; // email -> [{noisePub, holderPub, seenAt, by: [device pass id or 'login'], installs: {id: seenAt}}], newest last
  const keysFile = enabled && path.join(dir, 'keys.json');
  const metaFile = (id) => path.join(dir, `${id}.json`);
  const bodyFile = (id) => path.join(dir, `${id}.bin`);

  const newId = () => crypto.randomBytes(16).toString('hex');
  const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);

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
      try {
        const item = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (!isItem(item, id)) throw new Error('unexpected content');
        // a power cut may have kept the header but not all of the body
        if (fs.statSync(bodyFile(id)).size < sum(item.bytes)) throw new Error('body incomplete');
        items.set(id, item);
      } catch (e) { setAside(id, e); }
    }
  }

  function isItem(item, id) {
    return isObject(item) && item.id === id && typeof item.from === 'string' && typeof item.to === 'string'
      && isObject(item.sealed) && Array.isArray(item.got) && Number.isFinite(item.readyAt) && Number.isFinite(item.createdAt)
      && Array.isArray(item.bytes) && item.bytes.length === item.parts && item.bytes.every((n) => Number.isInteger(n) && n > 0);
  }

  function setAside(id, e) {
    items.delete(id);
    // not the message of a parse error: it quotes part of the content
    console.error(`bridge: setting unusable mailbox item ${id} aside (${e.code || (e.name === 'Error' ? e.message : e.name)})`);
    for (const f of [bodyFile(id), metaFile(id)]) if (fs.existsSync(f)) fs.renameSync(f, path.join(dir, `damaged-${path.basename(f)}`));
  }

  function remove(id) {
    items.delete(id);
    fs.rmSync(metaFile(id), { force: true });
    fs.rmSync(bodyFile(id), { force: true });
  }

  function dropUpload({ id, readyAt }) {
    uploads.delete(id);
    if (!readyAt) fs.rmSync(bodyFile(id), { force: true }); // else the body belongs to the items
  }

  function sweep() {
    for (const upload of uploads.values()) if (now() > upload.createdAt + UPLOAD_TTL_MS) dropUpload(upload);
    for (const item of items.values()) {
      if (now() > Math.min(item.readyAt + ITEM_TTL_MS, item.pickedUpAt ? item.pickedUpAt + AFTER_FIRST_PICKUP_MS : Infinity)) remove(item.id);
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
  // still in use elsewhere: paired devices share one. An upload still under way is checked when it is complete.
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
      else try { writeJson(metaFile(item.id), item); } catch (e) { console.error(`bridge: could not persist a mailbox item: ${e.message}`); }
    }
  }
  const keysOf = (email) => (Object.hasOwn(keys, email) ? keys[email] : []).filter((k) => now() - k.seenAt < KEY_UNUSED_MS);

  // null if `to` can be sent this, else {error, status}, with `full` if a limit is in the way (`of`: that recipient's)
  function refusal(from, to, parts, sealed, quiet) {
    const known = new Set(keysOf(to).map((k) => k.noisePub));
    const list = Array.isArray(sealed) ? sealed : [];
    if (!list.length || list.length > KEYS_PER_EMAIL
      || !list.every((s) => HEX64.test(s?.noisePub) && typeof s.data === 'string' && s.data.length <= MAX_SEALED_CHARS)) {
      return { status: 400, error: 'bad header' };
    }
    if (!list.every((s) => known.has(s.noisePub))) return { status: 409, error: 'unknown device' };

    const small = parts === 1;
    const open = [...uploads.values()].filter((u) => !u.readyAt);
    const waiting = [...open, ...items.values()];
    const own = (l) => l.filter((i) => i.from === from);
    if (own(open).length >= MAX_OPEN_UPLOADS * (small ? 2 : 1)) return { status: 429, error: 'too many uploads at once', full: true };
    const over = (l, limit) => sum(l.map((i) => (i.readyAt ? sum(i.bytes) : i.parts * PART_BYTES))) + parts * PART_BYTES > limit + (small ? SMALL_RESERVE : 0);
    const theirs = waiting.filter((i) => (i.recipients ? i.recipients.some((r) => r.to === to) : i.to === to));
    const share = quiet ? QUIET_SHARE : 1;
    if (theirs.length >= MAX_ITEMS_PER_RECIPIENT * share || own(theirs).length >= MAX_ITEMS_PER_SENDER * share
      || over(theirs, MAX_BYTES_PER_RECIPIENT) || over(own(theirs), MAX_BYTES_PER_SENDER)) return { status: 507, error: 'mailbox full', full: true, of: to };
    const bodies = [...new Map(waiting.map((i) => [i.of || i.id, i])).values()]; // a shared one counts once
    if (over(bodies, MAX_BYTES_TOTAL) || over(own(bodies), MAX_BYTES_SENT)) return { status: 507, error: 'mailbox full', full: true };
    return null;
  }

  // A film that broke off on a bad line is begun again as a new upload. What is left of the earlier tries must not take the
  // room of the next one. -> whether there was one
  function dropStalled(from, to) {
    const [oldest] = [...uploads.values()]
      .filter((u) => u.from === from && !u.readyAt && now() - u.activeAt > STALLED_MS && (!to || u.recipients.some((r) => r.to === to)))
      .sort((a, b) => a.activeAt - b.activeAt);
    if (oldest) dropUpload(oldest);
    return !!oldest;
  }

  // to: one address with its `sealed`, or a list of {email, sealed, tag} which share one body.
  // -> {id, refused: [email]}, or {error, status} if nobody can be sent this
  function start(from, { to, parts, sealed, quiet }) {
    sweep();
    if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) return { status: 413, error: 'too large' };
    const all = Array.isArray(to) ? to : [{ email: to, sealed }];
    if (!all.length || all.length > MAX_RECIPIENTS || new Set(all.map((r) => r?.email)).size !== all.length
      || !all.every((r) => r && typeof r.email === 'string' && (r.tag === undefined || ID.test(r.tag)))) return { status: 400, error: 'bad recipients' };
    let refusals;
    do refusals = all.map((r) => refusal(from, r.email, parts, r.sealed, quiet === true)); while (refusals.some((r) => r?.full && dropStalled(from, r.of)));
    const recipients = all.filter((r, i) => !refusals[i]).map((r) => ({
      to: r.email, sealed: Object.fromEntries(r.sealed.map((s) => [s.noisePub, s.data])), tag: r.tag, quiet: quiet === true,
    }));
    if (!recipients.length) return refusals[0];
    const id = newId();
    fs.writeFileSync(bodyFile(id), '', { mode: 0o600 });
    uploads.set(id, { id, from, parts, received: 0, bytes: [], createdAt: now(), activeAt: now(), recipients });
    return { id, refused: all.filter((r, i) => refusals[i]).map((r) => r.email) };
  }

  // Everybody gets an item. -> [{to, tag, quiet}]: whom to tell. Throws if it could not be stored, then nobody has one.
  function ready(upload) {
    const { id, from, parts, received, bytes, createdAt } = upload;
    const readyAt = now();
    const made = [], stored = [];
    try {
      for (const { to, sealed, tag, quiet } of upload.recipients) {
        const known = keysOf(to).map((k) => k.noisePub);
        const open = Object.entries(sealed).filter(([noisePub]) => known.includes(noisePub)); // the others were locked meanwhile
        if (!open.length) continue;
        const item = { id: made.length ? newId() : id, from, to, parts, received, bytes: [...bytes], sealed: Object.fromEntries(open), got: [], createdAt, readyAt };
        made.push(item);
        if (item.id !== id) {
          try {
            fs.linkSync(bodyFile(id), bodyFile(item.id));
            item.of = id;
          } catch (_) { fs.copyFileSync(bodyFile(id), bodyFile(item.id)); } // a disk without links: a file of its own, counted as such
        }
        writeJson(metaFile(item.id), item);
        stored.push({ to, tag, quiet });
      }
    } catch (e) {
      for (const item of made) fs.rmSync(metaFile(item.id), { force: true });
      for (const item of made) if (item.id !== id) fs.rmSync(bodyFile(item.id), { force: true });
      throw e;
    }
    for (const item of made) items.set(item.id, item);
    return stored;
  }

  // Parts come in order. Sending one again (its answer got lost) is fine. -> {ready, stored} or {error, status}
  function part(from, id, n, bytes) {
    const upload = uploads.get(id) || items.get(id); // an item: complete, and the bridge was restarted since
    if (!upload || upload.from !== from) return { status: 404, error: 'no such upload' };
    if (n < upload.received) return { ready: !!upload.readyAt, again: true };
    if (n !== upload.received || n >= upload.parts) return { status: 409, error: 'part out of order' };
    if (!bytes.length || bytes.length > PART_BYTES) return { status: 413, error: 'bad part size' };
    upload.activeAt = now();
    // an earlier try may have stopped halfway, on a full disk for example
    fs.truncateSync(bodyFile(id), sum(upload.bytes));
    // flush: once the sender hears "stored" a power cut must not take it away. Part by part, so that nothing waits long.
    fs.appendFileSync(bodyFile(id), bytes, { flush: true });
    upload.bytes.push(bytes.length);
    upload.received++;
    if (upload.received < upload.parts) return { ready: false };
    let stored;
    try { stored = ready(upload); } catch (e) { // the sender has to send this part again
      upload.bytes.pop();
      upload.received--;
      throw e;
    }
    if (!stored.length) { // all devices were locked meanwhile: the sender asks for the keys again
      dropUpload(upload);
      return { status: 409, error: 'unknown device' };
    }
    upload.readyAt = now();
    upload.recipients = [];
    return { ready: true, stored };
  }

  const mine = (email, id, noisePub, install) => {
    const item = items.get(id);
    return item && item.to === email && Object.hasOwn(item.sealed, noisePub) && !item.got.includes(noisePub)
      && !(Object.hasOwn(item.has || {}, noisePub) && item.has[noisePub].includes(install)) ? item : null;
  };

  // skip: what this client could not store just now; it must not hold back the rest
  function inbox(email, noisePub, install, skip = []) {
    sweep();
    return [...items.values()].filter((i) => !skip.includes(i.id) && mine(email, i.id, noisePub, install)).sort((a, b) => a.readyAt - b.readyAt)
      .slice(0, 1) // the client asks again after each
      .map((i) => ({ id: i.id, from: i.from, parts: i.parts, sealed: i.sealed[noisePub], ts: i.readyAt }));
  }

  function read(email, noisePub, id, n, install) {
    const item = mine(email, id, noisePub, install);
    if (!item || !Number.isInteger(n) || n < 0 || n >= item.parts) return null;
    const bytes = Buffer.alloc(item.bytes[n]);
    try {
      const fd = fs.openSync(bodyFile(id), 'r');
      try {
        if (fs.readSync(fd, bytes, 0, bytes.length, sum(item.bytes.slice(0, n))) < bytes.length) throw new Error('body incomplete');
      } finally { fs.closeSync(fd); }
    } catch (e) {
      if (e.code && e.code !== 'ENOENT') throw e; // may work the next time
      setAside(id, e); // never will: out of the way of what waits behind it
      return null;
    }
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

  return { enabled, sawKey, dropPass, keysOf, start, part, inbox, read, done, sweep };
}

module.exports = { createMailbox, PART_BYTES };
