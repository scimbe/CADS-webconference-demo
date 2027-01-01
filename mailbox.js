// Messages, photos and videos for somebody whose client is not open: encrypted here, kept by the bridge
// (bridge/mailbox.js) until they are picked up.
//
// Every item has its own random AES key. The body is encrypted with it in parts, so that a video never has to fit into
// memory twice. The key, name and type travel in a header per recipient device: the first
// message of a Noise_IK handshake, which only the holder of that device's Noise key can open. It is signed by the sender's
// device, see peer-keys.js; the bridge alone cannot make one up.
import * as wasm from './pkg/ct_agent_wasm.js';
import { ensureWasmInit } from './identity.js';
import { isValidSeq, splitMark, GROUP_MARK } from './chatStore.js';
import { log } from './ui-dom.js';
import { timeLimit } from './call-transport-shared.js';
import { sign, signer, met } from './peer-keys.js';

const PART = 512 * 1024; // PART_BYTES in bridge/mailbox.js minus the GCM tag
const MAX_MAIL_BYTES = 60 * 1024 * 1024;
const TRIES = 4;
const MOST_SKIPPED = 20;
const isKey = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isTextOrNone = (s) => s === undefined || typeof s === 'string';

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => new Uint8Array((text.match(/../g) || []).map((h) => parseInt(h, 16)));
const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unbase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const aesKey = (raw, use) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [use]);
// The key is used for this one item only, so counting is a safe IV. Number and count are authenticated: parts cannot be
// swapped or left out.
const partRules = (n, parts) => {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(8, n);
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${n}/${parts}`) };
};

async function request(path, options) {
  const ms = /^(part|read)\?/.test(path) ? 300000 : 45000; // half a megabyte takes long on a bad line
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`/api/mailbox/${path}`, { ...options, signal: timeLimit(ms) });
      if (r.ok) return r;
      const error = new Error((await r.json().catch(() => ({}))).error || `http ${r.status}`);
      // 408: the part did not get through a slow line in time. The bridge accepts it again.
      error.final = r.status !== 408 && (r.status < 500 || r.status === 503 || r.status === 507);
      error.noMailbox = [401, 404, 503].includes(r.status);
      error.unfit = [400, 413].includes(r.status); // this one message will never go
      error.status = r.status;
      throw error;
    } catch (e) {
      if (e.final || i === TRIES) throw e;
      await new Promise((done) => setTimeout(done, 500 * 2 ** i));
    }
  }
}
const post = (path, body) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const facts = (from, to, seq, size, key, noise) => [from.toLowerCase(), to.toLowerCase(), seq ?? null, size, key, noise];

async function keysOf(identity, to) {
  const { keys } = await (await request(`keys?email=${encodeURIComponent(to)}`)).json();
  if (keys.length) met(identity.email, to, { holder: null, noises: keys, trusted: true });
  return keys;
}

// What the signature of an item covers, and its kind. A reaction has everything it says in the header, so all of that counts:
// nobody can move it to another message, chat or group.
const proofOf = (from, to, { seq, size, key, noise, about, react, group }) => (about === 'react'
  ? ['react', [...facts(from, to, null, size, key, noise), group?.id ?? null, group?.owner ?? null, react.n, react.author, react.seq, react.emoji, react.at]]
  : ['mail', facts(from, to, seq, size, key, noise)]);

// The header for every device of one recipient.
function seal(identity, to, keys, { seq, size, key, ...rest }) {
  const proof = sign(identity, ...proofOf(identity.email, to, { ...rest, seq, size, key, noise: identity.noisePub }));
  const header = new TextEncoder().encode(JSON.stringify({ seq, size, ...rest, key, noise: identity.noisePub, proof }));
  return keys.map((noisePub) => ({
    noisePub, data: base64(wasm.NoiseHandshake.newInitiator(identity.noisePriv, noisePub).writeMessage(header)),
  }));
}

// Large uploads that a bad line has cut off: which -> {raw, id, next, refused}. The next try goes on with part `next`.
const halfway = new Map();

// start(raw) announces the item to the bridge, with the key in its headers, and gives its answer.
async function upload(which, blob, start) {
  const parts = Math.ceil(blob.size / PART);
  let up = halfway.get(which);
  if (!up) {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    up = { ...await start(raw, parts), raw, next: 0 };
    if (parts > 1) halfway.set(which, up);
  }
  const key = await aesKey(up.raw, 'encrypt');
  try {
    for (; up.next < parts; up.next++) {
      const piece = await blob.slice(up.next * PART, (up.next + 1) * PART).arrayBuffer();
      const body = await crypto.subtle.encrypt(partRules(up.next, parts), key, piece);
      await request(`part?id=${up.id}&n=${up.next}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
    }
  } catch (e) {
    if (!e.status || e.status >= 500 || e.status === 408) throw e;
    halfway.delete(which); // the bridge does not know it any more, or does not want it: start anew
    throw Object.assign(e, { noMailbox: false });
  }
  halfway.delete(which);
  return up;
}

const checked = (blob) => {
  if (!blob.size || blob.size > MAX_MAIL_BYTES) throw Object.assign(new Error('empty or too large'), { unfit: true });
  return blob;
};

// message: {seq, text} or {seq, blob, name, mime}. Rejects with .noMailbox if the other side cannot be reached this way:
// it has not opened the client since the mailbox exists, or this bridge has none. With .unfit if this message can never go.
async function sendMail(identity, to, { seq, text, blob = new Blob([text]), name, mime }) {
  await ensureWasmInit();
  const { size } = checked(blob);
  const about = text === undefined ? { name: String(name || '').slice(0, 200), mime: String(mime || '').slice(0, 100) } : { text: true };
  await upload(JSON.stringify([to, seq, size]), blob, async (raw, parts) => {
    const keys = await keysOf(identity, to);
    if (!keys.length) throw Object.assign(new Error('no device to send to'), { noMailbox: true });
    return (await post('start', { to, parts, sealed: seal(identity, to, keys, { seq, size, ...about, key: hex(raw) }) })).json();
  });
}

// The same for a group: uploaded once, with an own header for every recipient. recipients: [{email, tag}], message as above
// plus `group` (its signed state), or {about, group} for a change. Older clients show it in the private chat, so the text
// begins with the name of the group. A reaction is {about: 'react', react}, with `group` if it is for one: it has no `seq`,
// which makes older clients drop it. -> {sent, missed}: missed have no device yet or no room.
async function sendMailTo(identity, recipients, { seq, text, blob, name, mime, group, about, react }) {
  await ensureWasmInit();
  const mark = group ? `${group.emoji} ${group.name}: ${GROUP_MARK}` : '';
  const body = checked(blob || new Blob([about ? '.' : mark + text]));
  const head = {
    ...(blob ? { name: mark + String(name || '').slice(0, 120), mime: String(mime || '').slice(0, 100) } : { text: true }),
    ...(group && { group }), ...(about && { about }), ...(react && { react }),
  };
  const emails = recipients.map((r) => r.email);
  const nobody = { sent: [], missed: emails };
  let up;
  try {
    up = await upload(JSON.stringify([emails, seq, body.size, group?.id, group?.v, about]), body, async (raw, parts) => {
      const to = [];
      for (const { email, tag, keys } of await Promise.all(recipients.map(async (r) => ({ ...r, keys: await keysOf(identity, r.email) })))) {
        if (keys.length) to.push({ email, tag, sealed: seal(identity, email, keys, { seq, size: body.size, ...head, key: hex(raw) }) });
      }
      if (!to.length) throw Object.assign(new Error('no device to send to'), { nobody: true });
      const { id, refused } = await (await post('start', { parts, ...(about && { quiet: true }), to })).json();
      return { id, sent: to.map((r) => r.email).filter((e) => !refused.includes(e)) };
    });
  } catch (e) {
    if (e.nobody || [409, 507].includes(e.status)) return nobody;
    throw e;
  }
  return { sent: up.sent, missed: emails.filter((e) => !up.sent.includes(e)) };
}

// Names this installation to the bridge: devices paired with each other have the same keys, and each has to get everything.
function installId() {
  const key = 'ct-webconference-install';
  const id = localStorage.getItem(key) || hex(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem(key, id);
  return id;
}

// The header of an item, or what is wrong with it. It comes from another person's device, so nothing in it is certain.
function openHeader(identity, item) {
  let m = null;
  try {
    m = JSON.parse(new TextDecoder().decode(wasm.NoiseHandshake.newResponder(identity.noisePriv).readMessage(unbase64(item.sealed))));
  } catch (_) { /* not readable with this key: nothing will ever change that */ }
  if (!m || typeof m !== 'object') return { wrong: 'not for this key' };
  const { seq, size, group, about, react } = m;
  const what = about === undefined ? isValidSeq(seq)
    : about === 'react' ? !!react && typeof react === 'object' && size === 1 && isKey(m.proof?.holder)
      : !!group && ['state', 'leave'].includes(about); // changes of a group have no number
  if (!what || !Number.isInteger(size) || size <= 0 || size > MAX_MAIL_BYTES || Math.ceil(size / PART) !== item.parts
    || !isKey(m.key) || !isTextOrNone(m.name) || !isTextOrNone(m.mime)) return { wrong: `invalid (seq ${JSON.stringify(seq)}, size ${JSON.stringify(size)})` };
  return { message: m };
}

// Picks up everything that waits. use(from, message) stores one message ({seq, ts, text} or {seq, ts, name, mime, bytes}, from
// a group also {group}, or {group, about}; a reaction is {about, react}); if it throws, the bridge keeps the message for the
// next time. One that cannot be stored or read right now is left out for this round: it must not keep the others waiting.
async function receiveMail(identity, use) {
  await ensureWasmInit();
  const me = identity.noisePub, install = installId();
  const skipped = [];
  while (skipped.length < MOST_SKIPPED) {
    const { items: [item] } = await (await request(`inbox?key=${me}&install=${install}${skipped.length ? `&skip=${skipped.join()}` : ''}`)).json();
    if (!item || skipped.includes(item.id)) return; // the second: a bridge that does not know `skip`
    const later = (why) => { log(`mailbox: an item from ${item.from} has to wait: ${why}`); skipped.push(item.id); };
    let { message, wrong } = openHeader(identity, item);
    if (message) {
      const { seq, size, name, mime, noise, group, about, react } = message;
      const key = await aesKey(unhex(message.key), 'decrypt');
      const bytes = new Uint8Array(size);
      try {
        for (let n = 0; n < item.parts && !wrong; n++) {
          const body = await (await request(`read?key=${me}&install=${install}&id=${item.id}&n=${n}`)).arrayBuffer();
          const piece = await crypto.subtle.decrypt(partRules(n, item.parts), key, body).catch(() => null);
          if (piece?.byteLength === Math.min(PART, size - n * PART)) bytes.set(new Uint8Array(piece), n * PART); else wrong = 'damaged';
        }
      } catch (e) {
        if (!e.status) throw e; // no network
        later(e.message);
        continue;
      }
      const holder = wrong ? null : await signer(message.proof, ...proofOf(item.from, identity.email, message));
      // Whoever knows groups or reactions signs properly. So this is one member's message, delivered under the name of another.
      if ((group || about) && holder === false) wrong = 'wrong signature';
      if (!wrong) {
        met(identity.email, item.from, { holder, noises: isKey(noise) ? [noise] : [] });
        const clean = (s) => (group && s ? splitMark(s).rest : s);
        try {
          await use(item.from, {
            seq, ts: item.ts, ...(group && { group }), ...(about && { about }), ...(about === 'react' && { react }),
            ...(message.text ? { text: clean(new TextDecoder().decode(bytes)) } : { name: clean(name), mime, bytes }),
          });
        } catch (e) {
          later(e.message || e);
          continue;
        }
      }
    }
    if (wrong) log(`mailbox: dropped an item from ${item.from}: ${wrong}`);
    await post('done', { id: item.id, key: me, install });
  }
}

export { sendMail, sendMailTo, receiveMail, installId, MAX_MAIL_BYTES };
