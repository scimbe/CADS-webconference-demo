// Messages, photos and videos for somebody whose client is not open: encrypted here, kept by the bridge
// (bridge/mailbox.js) until they are picked up.
//
// Every item has its own random AES key. The body is encrypted with it in parts, so that a video never has to fit into
// memory twice. The key, name and type travel in a header per recipient device: the first
// message of a Noise_IK handshake, which only the holder of that device's Noise key can open. It is signed by the sender's
// device, see peer-keys.js; the bridge alone cannot make one up.
import * as wasm from './pkg/ct_agent_wasm.js';
import { ensureWasmInit } from './identity.js';
import { isValidSeq } from './chatStore.js';
import { log } from './ui-dom.js';
import { sign, signer, met } from './peer-keys.js';

const PART = 512 * 1024; // PART_BYTES in bridge/mailbox.js minus the GCM tag
const MAX_MAIL_BYTES = 60 * 1024 * 1024;
const TRIES = 4;
const HEX64 = /^[0-9a-f]{64}$/;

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
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`/api/mailbox/${path}`, options);
      if (r.ok) return r;
      const error = new Error((await r.json().catch(() => ({}))).error || `http ${r.status}`);
      // 408: the part did not get through a slow line in time. The bridge accepts it again.
      error.final = r.status !== 408 && (r.status < 500 || r.status === 503 || r.status === 507);
      error.noMailbox = [401, 404, 503].includes(r.status);
      throw error;
    } catch (e) {
      if (e.final || i === TRIES) throw e;
      await new Promise((done) => setTimeout(done, 500 * 2 ** i));
    }
  }
}
const post = (path, body) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const facts = (from, to, seq, size, key, noise) => [from.toLowerCase(), to.toLowerCase(), seq, size, key, noise];

// message: {seq, text} or {seq, blob, name, mime}. Rejects with .noMailbox if the other side cannot be reached this way:
// it has not opened the client since the mailbox exists, or this bridge has none.
async function sendMail(identity, to, { seq, text, blob = new Blob([text]), name, mime }) {
  await ensureWasmInit();
  const { size } = blob;
  if (!size || size > MAX_MAIL_BYTES) throw new Error('empty or too large');
  const { keys } = await (await request(`keys?email=${encodeURIComponent(to)}`)).json();
  if (!keys.length) throw Object.assign(new Error('no device to send to'), { noMailbox: true });
  met(identity.email, to, { holder: null, noises: keys, trusted: true });
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const about = text === undefined ? { name: String(name || '').slice(0, 200), mime: String(mime || '').slice(0, 100) } : { text: true };
  const header = new TextEncoder().encode(JSON.stringify({
    seq, size, ...about, key: hex(raw), noise: identity.noisePub, proof: sign(identity, 'mail', facts(identity.email, to, seq, size, hex(raw), identity.noisePub)),
  }));
  const sealed = keys.map((noisePub) => ({
    noisePub, data: base64(wasm.NoiseHandshake.newInitiator(identity.noisePriv, noisePub).writeMessage(header)),
  }));
  const parts = Math.ceil(size / PART);
  const { id } = await (await post('start', { to, parts, sealed })).json();
  const key = await aesKey(raw, 'encrypt');
  for (let n = 0; n < parts; n++) {
    const piece = await blob.slice(n * PART, (n + 1) * PART).arrayBuffer();
    const body = await crypto.subtle.encrypt(partRules(n, parts), key, piece);
    await request(`part?id=${id}&n=${n}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
  }
}

// Names this installation to the bridge: devices paired with each other have the same keys, and each has to get everything.
function installId() {
  const key = 'ct-webconference-install';
  const id = localStorage.getItem(key) || hex(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem(key, id);
  return id;
}

// Picks up everything that waits. use(from, message) stores one message ({seq, ts, text} or {seq, ts, name, mime, bytes});
// if it throws, the bridge keeps the message for the next time.
async function receiveMail(identity, use) {
  await ensureWasmInit();
  const me = identity.noisePub, install = installId();
  for (;;) {
    const { items: [item] } = await (await request(`inbox?key=${me}&install=${install}`)).json();
    if (!item) return;
    let message = null;
    try {
      message = JSON.parse(new TextDecoder().decode(wasm.NoiseHandshake.newResponder(identity.noisePriv).readMessage(unbase64(item.sealed))));
    } catch (_) { /* not readable with this key: nothing will ever change that */ }
    const size = message?.size;
    const valid = message && isValidSeq(message.seq)
      && Number.isInteger(size) && size > 0 && size <= MAX_MAIL_BYTES && Math.ceil(size / PART) === item.parts;
    let intact = !!valid;
    if (valid) {
      const key = await aesKey(unhex(message.key), 'decrypt');
      const bytes = new Uint8Array(size);
      for (let n = 0; n < item.parts && intact; n++) {
        const body = await (await request(`read?key=${me}&install=${install}&id=${item.id}&n=${n}`)).arrayBuffer();
        const piece = await crypto.subtle.decrypt(partRules(n, item.parts), key, body).catch(() => null);
        intact = piece?.byteLength === Math.min(PART, size - n * PART);
        if (intact) bytes.set(new Uint8Array(piece), n * PART);
      }
      const { seq, name, mime, noise } = message;
      if (intact) {
        const holder = await signer(message.proof, 'mail', facts(item.from, identity.email, seq, size, message.key, noise));
        met(identity.email, item.from, { holder, noises: HEX64.test(noise) ? [noise] : [] });
      }
      if (intact) await use(item.from, message.text ? { seq, ts: item.ts, text: new TextDecoder().decode(bytes) } : { seq, ts: item.ts, name, mime, bytes });
    }
    if (!intact) log(`mailbox: dropped an item from ${item.from}: ${message ? valid ? 'damaged' : `invalid (seq ${message.seq}, size ${size})` : 'not for this key'}`);
    await post('done', { id: item.id, key: me, install });
  }
}

export { sendMail, receiveMail, installId, MAX_MAIL_BYTES };
