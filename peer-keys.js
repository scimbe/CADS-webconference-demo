// Who is really on the other end. The edge and the bridge name the keys of the other side; without a memory of our own
// they could name others and listen. So every device signs calls and mail with its holder key, and this one remembers the
// keys of each contact from their first use on (like ssh does). A key never seen before gets a quiet line in the chat:
// usually somebody has a new phone. Nothing is ever refused because of it, or grandma could not call after buying one.
// Whoever swaps the keys before the very first contact stays unnoticed.
import * as wasm from './pkg/ct_agent_wasm.js';
import { bytesToHex, hexToBytes } from './identity.js';
import { writeFramed, readFramed, CHANNEL_OPEN_TIMEOUT_MS } from './call-transport-shared.js';
import { log } from './ui-dom.js';

const HEX64 = /^[0-9a-f]{64}$/;
const MOST = 30; // keys per contact and kind
const bytesOf = (kind, facts) => new TextEncoder().encode(JSON.stringify(['familienruf-proof-v1', kind, ...facts]));

const sign = (identity, kind, facts) => ({
  holder: identity.holderPub, sig: bytesToHex(wasm.holderSign(identity.holderPriv, bytesOf(kind, facts))),
});

// The signer's key, false if the signature is wrong, null if there is none or this browser cannot check it.
async function signer(proof, kind, facts) {
  if (!proof?.holder) return null;
  try {
    if (!HEX64.test(proof.holder)) return false;
    const key = await crypto.subtle.importKey('raw', hexToBytes(proof.holder), 'Ed25519', false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hexToBytes(proof.sig), bytesOf(kind, facts)) && proof.holder;
  } catch (e) {
    return e.name === 'NotSupportedError' ? null : false;
  }
}

const storeKey = (me) => `ct-webconference-peer-keys:${me.toLowerCase()}`; // goes with the identity, see forgetIdentityKeys
function load(me) {
  try { return JSON.parse(localStorage.getItem(storeKey(me))) || {}; } catch { return {}; }
}
// Has this contact signed with that key before?
function knows(me, contact, holder) {
  const all = load(me), name = contact.toLowerCase();
  return !!holder && Object.hasOwn(all, name) && all[name].holders.includes(holder);
}
function change(me, contact, fn) {
  const all = load(me);
  const name = contact.toLowerCase();
  const mine = Object.hasOwn(all, name) ? all[name] : { holders: [], noises: [] };
  const result = fn(mine);
  all[name] = mine;
  try { localStorage.setItem(storeKey(me), JSON.stringify(all)); } catch { /* full: asks again next time */ }
  return result;
}

const listeners = new Set();
const onPeerNote = (fn) => listeners.add(fn);

// holder is what signer() gave, noises are the keys the contact is reached by. trusted: they count without a signature,
// because this side chose to encrypt to them.
// Notes one of 'new' (another device) and 'unproven' (not signed, although this contact signs) for the chat.
function met(me, contact, { holder, noises, trusted = false }) {
  if (!me || !contact) return null;
  const note = change(me, contact, (known) => {
    const add = (list, keys) => list.splice(0, Infinity, ...[...new Set([...list, ...keys])].slice(-MOST));
    let found = null;
    if (holder === false || (holder === null && !trusted && known.holders.length)) found = 'unproven';
    else if (holder) {
      if (known.holders.length && !known.holders.includes(holder)) found = 'new';
      add(known.holders, [holder]);
      add(known.noises, noises); // vouched for by their owner
    } else if (trusted) {
      if (known.noises.length && noises.some((n) => !known.noises.includes(n))) found = 'new';
      add(known.noises, noises);
    }
    if (found) known.note = found;
    return found;
  });
  if (note) {
    log(`keys of ${contact}: ${note}`);
    for (const fn of listeners) fn(contact.toLowerCase());
  }
  return note;
}

// The note for a chat, once.
function takeNote(me, contact) {
  return change(me, contact, (known) => { const { note } = known; delete known.note; return note || null; });
}

let own = null;
const signAs = (identity) => { own = identity; };

// The two messages of Noise_IK. Each carries a signature over the other side's Noise key: somebody in between, who has
// another one, cannot pass it on. Older clients send nothing there and ignore it.
async function noiseHandshake(stream, { peerNoiseHex, noisePrivHex, isCaller, peerEmail }) {
  const hs = isCaller ? wasm.NoiseHandshake.newInitiator(noisePrivHex, peerNoiseHex) : wasm.NoiseHandshake.newResponder(noisePrivHex);
  const identity = own?.noisePriv === noisePrivHex ? own : null;
  const mine = identity
    ? new TextEncoder().encode(JSON.stringify(sign(identity, 'call', [isCaller ? 'caller' : 'callee', peerNoiseHex]))) : new Uint8Array(0);
  let theirs;
  if (isCaller) {
    await writeFramed(stream, hs.writeMessage(mine));
    theirs = hs.readMessage(await readFramed(stream, CHANNEL_OPEN_TIMEOUT_MS));
  } else {
    theirs = hs.readMessage(await readFramed(stream, CHANNEL_OPEN_TIMEOUT_MS));
    await writeFramed(stream, hs.writeMessage(mine));
  }
  if (!hs.isFinished()) throw new Error('Noise handshake did not finish after 2 messages');
  if (identity && peerEmail) {
    let proof = null;
    try { proof = JSON.parse(new TextDecoder().decode(theirs)); } catch { /* an older client */ }
    void signer(proof, 'call', [isCaller ? 'callee' : 'caller', identity.noisePub])
      // Only the caller knows whom it talks to from the handshake alone: it chose the key.
      .then((holder) => met(identity.email, peerEmail, { holder, noises: isCaller ? [peerNoiseHex] : [], trusted: isCaller }));
  }
  return hs.intoTransport();
}

export { sign, signer, knows, met, takeNote, onPeerNote, signAs, noiseHandshake };
