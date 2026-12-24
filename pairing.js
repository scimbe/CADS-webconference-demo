// ============ Device pairing (#87) ============
// Honest scoping note (also in the #87 completion comment): the account
// owner asked for this to go over the existing ct_channel (ws_channel/
// Noise_IK) transport -- that would need a new grant type from
// `ct-video-call-grant`, a separately-compiled binary this repo doesn't
// build or control, so it's out of reach here. This uses the browser's
// native WebCrypto (ECDH P-256 + AES-GCM) instead, relayed through
// /api/pair/* -- the SAME security property (the bridge only ever sees
// public keys and a ciphertext it cannot decrypt, holding neither side's
// private key) over a different transport. Still live, still ephemeral,
// still requires both devices online within the pairing window.
//
// What the pairing code protects against, and what it does not: the 8-character code is shown on the new
// device and typed on the already-paired one, so it travels out of band between the two people's screens. The
// derived AES key is bound to the code and to both public keys (HKDF), so the identity can only be decrypted by
// the device that published that exact key under that exact code, and a different code or a substituted public key
// derives a different key and fails instead of silently succeeding. It does NOT hide anything from the bridge:
// the bridge relays the code (it looks the offer up by it) and both public keys, so a malicious or compromised
// bridge that actively substitutes keys can still run the exchange with each side. The protection is against
// passive observers and against a second, different offer for a code already in use -- not against the relay.
//
// Version skew: both devices must run the same version of this page. A page that was loaded before the HKDF
// binding (or one from after it) derives a different key, and the decrypt then fails -- see pairAsNewDevice.
//
// Split out of app.js as part of the client-code consolidation
// (CADS-webconference-demo#91); every function/const here is a verbatim
// move, comments included, with no behavior change. `api` is imported from
// contacts.js (its permanent home as of that consolidation cycle) -- a
// module-level import like any other now, no longer a circular one.

import { storageKeyFor, loadOrCreateIdentity, loadStoredIdentity, saveStoredIdentity, identityCreatedAt } from './identity.js';
import { api } from './contacts.js';
import { showConfirmOverlay, showAlertOverlay } from './ui-dom.js';

const PAIRING_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789'; // matches the bridge's PAIRING_CODE_RE
function generatePairingCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let code = '';
  for (let i = 0; i < 8; i++) code += PAIRING_CODE_ALPHABET[bytes[i] % PAIRING_CODE_ALPHABET.length];
  return code;
}
async function pairingKeyPair() {
  // CADS-webconference-demo#173: 'deriveBits' is required now too --
  // pairingSharedKey derives the raw ECDH bits first (then runs them
  // through HKDF) rather than deriving an AES key directly from ECDH.
  return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits']);
}
// CADS-webconference-demo#173: the AES key used to be the raw ECDH shared
// secret directly -- the 8-char pairing code (PAIRING_CODE_RE's own ~37-bit
// estimate) only ever selected WHICH offer to look up; nothing bound the
// derived key itself to the code or to the specific pair of public keys
// involved, so a relay that could substitute a public key in transit (the
// bridge itself only ever sees public keys and an opaque ciphertext -- see
// this file's header comment -- but a compromised relay or client bug is
// exactly the threat model worth hardening against here) left the comment's
// claim ("an opaque ciphertext it cannot decrypt") true only against a
// passive observer. Deriving through HKDF with both public keys' coordinates
// AND the code as `info` binds the result to this exact pairing session --
// a substituted key or a different code changes the derived key outright
// instead of silently succeeding.
async function pairingSharedKey(myPrivateKey, myPubJwk, theirPubJwk, code, usage) {
  const theirPublicKey = await crypto.subtle.importKey('jwk', theirPubJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirPublicKey }, myPrivateKey, 256);
  const baseKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  // Order-independent (sorted) so both sides -- which each call this with
  // "my"/"their" swapped -- compute the identical info string.
  const a = `${myPubJwk.x}.${myPubJwk.y}`;
  const b = `${theirPubJwk.x}.${theirPubJwk.y}`;
  const info = new TextEncoder().encode(`ct-webconference-pairing-v1:${[a, b].sort().join(':')}:${code}`);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}
async function pairingEncrypt(sharedKey, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sharedKey, new TextEncoder().encode(JSON.stringify(obj)));
  return { iv: Array.from(iv), ciphertext: Array.from(new Uint8Array(ciphertext)) };
}
async function pairingDecrypt(sharedKey, iv, ciphertext) {
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, sharedKey, new Uint8Array(ciphertext));
  return JSON.parse(new TextDecoder().decode(bytes));
}

// NEW device side: generates an ephemeral keypair, publishes it under a
// fresh code, shows the code to the user, and polls until an
// already-paired device delivers the real identity encrypted to it (or
// the 5-minute window lapses). Applies the Bully-style tie-break
// (#87: oldest createdAt wins) against any identity this browser may
// already hold for the same email, so pairing can never silently discard
// a genuinely older, real local identity in favor of a newer one.
async function pairAsNewDevice(email) {
  const keyPair = await pairingKeyPair();
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const code = generatePairingCode();
  const offerResp = await api('/pair/offer', { body: { email, code, tempPubKeyJwk: pubJwk } });
  if (offerResp.error) throw new Error(offerResp.error);
  // Live-reported: this used to be a native alert() -- see loadOrPairIdentity's
  // own comment for the same fix on the confirm() just below it.
  await showAlertOverlay({
    title: 'Pairing code',
    body:
      `${code}\n\nOn your OTHER (already set up) device: open the menu -> ` +
      `"Pair a new device" and enter this code. This continues automatically once paired ` +
      `-- times out in 5 minutes.`,
  });
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    const poll = await api(`/pair/poll?code=${encodeURIComponent(code)}`);
    if (poll.ready) {
      const sharedKey = await pairingSharedKey(keyPair.privateKey, pubJwk, poll.oldDevicePubKeyJwk, code, 'decrypt');
      let receivedIdentity;
      try {
        receivedIdentity = await pairingDecrypt(sharedKey, poll.iv, poll.ciphertext);
      } catch (e) {
        throw new Error('The other device sent its account, but this page could not read it. The two devices are most likely running different versions of the app, or the code was typed wrong. Reload the page on BOTH devices and pair again');
      }
      const key = storageKeyFor(email);
      // CADS-webconference-demo#119 follow-up: this reads-then-writes the
      // SAME localStorage key identity.js's loadOrCreateIdentity does, so it
      // needs the SAME navigator.locks lock name to actually serialize
      // against it -- a tab finishing pairing here and another tab's
      // concurrent loadOrCreateIdentity() for the same brand-new email
      // would otherwise still race each other even after #119, just across
      // two different functions instead of within one.
      // CADS-webconference-demo#133: reads/writes go through identity.js's
      // loadStoredIdentity/saveStoredIdentity now, not raw localStorage --
      // same encryption-at-rest the normal load/create path gets, applied
      // here too rather than only closing the gap in one of the two places
      // the identity blob is written.
      const merge = async () => {
        const existing = await loadStoredIdentity(key);
        if (existing) {
          // This browser already independently held a DIFFERENT identity for
          // this email (e.g. used before pairing existed) -- the older key
          // wins; a tie also keeps the existing one (arbitrary but
          // deterministic, and never discards what was already here).
          if (identityCreatedAt(existing) <= identityCreatedAt(receivedIdentity)) return existing;
        }
        await saveStoredIdentity(key, receivedIdentity);
        return receivedIdentity;
      };
      if (typeof navigator === 'undefined' || !navigator.locks) return merge();
      return navigator.locks.request(`ct-webconference-identity-lock:${key}`, merge);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('pairing timed out -- the other device never delivered within 5 minutes');
}

// Offers pairing ONLY when this browser has no local identity for this
// email yet -- an existing local identity always just loads normally
// (unchanged behavior), so this never interrupts the common case of
// reopening the app on a device that's already set up.
async function loadOrPairIdentity(email) {
  if (localStorage.getItem(storageKeyFor(email))) return loadOrCreateIdentity(email);
  // Live-reported: this used to be a native browser confirm() -- replaced
  // with an in-page overlay (ui-dom.js's showConfirmOverlay/#confirm-overlay)
  // explaining the choice instead of a jarring browser popup.
  const wantsPairing = await showConfirmOverlay({
    title: 'No account on this device yet',
    body: `No account found on this device yet for ${email}. Pair with an already-set-up device instead of starting a brand-new, empty account here?`,
    confirmLabel: 'Pair with another device',
    cancelLabel: 'Start fresh on this device',
  });
  if (wantsPairing) {
    try {
      return await pairAsNewDevice(email);
    } catch (e) {
      await showAlertOverlay({
        title: 'Pairing failed',
        body: `${e.message || e}. Starting a new, empty account on this device instead.`,
      });
    }
  }
  return loadOrCreateIdentity(email);
}

export {
  PAIRING_CODE_ALPHABET,
  generatePairingCode,
  pairingKeyPair,
  pairingSharedKey,
  pairingEncrypt,
  pairingDecrypt,
  pairAsNewDevice,
  loadOrPairIdentity,
};
