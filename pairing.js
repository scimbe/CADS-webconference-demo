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
// device and typed on the already-paired one, so it travels out of band between the two people's screens. It is a
// slow hash of the new device's public key (pairingCodeFor), and the old device computes it again from the key the
// bridge hands it before it encrypts anything. A bridge that puts its own key there would have to find one with the
// same code within the pairing window. What the bridge still can do is to hand the NEW device an identity of its
// own making: the new device has nothing to compare it with except the e-mail address.
//
// Version skew: the old device refuses the random code of a new device whose page is from before pairingCodeFor;
// reloading that page helps. The other way round works, the old page just does not check.
//
// Split out of app.js as part of the client-code consolidation
// (CADS-webconference-demo#91); every function/const here is a verbatim
// move, comments included, with no behavior change. `api` is imported from
// contacts.js (its permanent home as of that consolidation cycle) -- a
// module-level import like any other now, no longer a circular one.

import { storageKeyFor, loadOrCreateIdentity, loadStoredIdentity, saveStoredIdentity, identityCreatedAt } from './identity.js';
import { api, nameMapFor, localSetFor } from './contacts.js';
import { photosFor, photoFromFile } from './kid-store.js';
import { isGroup } from './chatStore.js';
import { t } from './texts.js';
import { showConfirmOverlay, showAlertOverlay, closeConfirmOverlay, idEntry, log } from './ui-dom.js';

const PAIRING_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789'; // matches the bridge's PAIRING_CODE_RE
const PAIRING_CODE_ROUNDS = 600000; // about a second on a phone; makes searching a second key for a code hopeless
// The e-mail address is the salt, otherwise one table made in advance would serve every pairing.
async function pairingCodeFor(pubJwk, email) {
  const encode = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey('raw', encode(`${pubJwk.x}.${pubJwk.y}`), 'PBKDF2', false, ['deriveBits']);
  const salt = encode(`ct-webconference-pairing-code-v1:${email.toLowerCase()}`);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PAIRING_CODE_ROUNDS }, key, 64);
  return Array.from(new Uint8Array(bits), (b) => PAIRING_CODE_ALPHABET[b % PAIRING_CODE_ALPHABET.length]).join('');
}
async function pairingKeyPair() {
  // CADS-webconference-demo#173: 'deriveBits' is required now too --
  // pairingSharedKey derives the raw ECDH bits first (then runs them
  // through HKDF) rather than deriving an AES key directly from ECDH.
  return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits']);
}
// CADS-webconference-demo#173: the AES key used to be the raw ECDH shared
// secret directly. Deriving through HKDF with both public keys' coordinates
// AND the code as `info` binds the result to this exact pairing session: a
// mixed-up offer or a different code gives a different key. This alone does
// NOT stop a relay that runs the exchange with each side using its own keys
// (it knows the code) -- pairingCodeFor does.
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

// Names, pinned people and photos exist only on the devices. They travel with the identity in a field of its own, so an old
// page on either side simply does without them. The bridge takes 64 KB, and every byte becomes about 3.6 characters there.
const MOST_ALONG = 16_500;
const ALONG_PHOTO_SIDE = 112;
const listOf = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (_) { return {}; } };
async function smallPhoto(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return photoFromFile(image, ALONG_PHOTO_SIDE);
}
// Never a reason for the pairing itself to fail: without `along` it goes on as before.
const packAlong = (identity) => pack(identity).catch((e) => { log(`names and photos stay here: ${e.message || e}`); });
async function pack(identity) {
  const email = identity.email.toLowerCase();
  const size = (along) => new TextEncoder().encode(JSON.stringify({ ...identity, along })).length;
  const along = { pins: localSetFor('simple-pins', email).all(), names: listOf(`ct-webconference-names:${email}`), photos: {} };
  if (size(along) > MOST_ALONG) return undefined;
  const photos = Object.entries(photosFor(email).all());
  photos.sort(([a], [b]) => along.pins.includes(b) - along.pins.includes(a));
  for (const [who, url] of photos) {
    const small = await smallPhoto(url).catch(() => null);
    if (small && size({ ...along, photos: { ...along.photos, [who]: small } }) <= MOST_ALONG) along.photos[who] = small;
  }
  return along;
}
// Only what is missing here: whatever somebody has set on this device stays.
function applyAlong(email, along) {
  try {
    const names = nameMapFor(email);
    for (const [who, name] of Object.entries(along?.names || {})) if (typeof name === 'string' && !names.get(who)) names.set(who, name.slice(0, 200));
    const pins = localSetFor('simple-pins', email);
    // not the groups: whether the child may see one is asked on its own tablet
    for (const who of along?.pins || []) if (typeof who === 'string' && !isGroup(who) && !(who.toLowerCase() in pins.entriesRaw())) pins.add(who);
    const photos = photosFor(email);
    for (const [who, url] of Object.entries(along?.photos || {})) if (/^data:image\/jpeg;base64,/.test(url) && !photos.get(who)) photos.set(who, url);
  } catch (e) { log(`names and photos did not come along: ${e.message || e}`); }
}

// NEW device side: generates an ephemeral keypair, publishes it under a
// fresh code, shows the code to the user, and polls until an
// already-paired device delivers the real identity encrypted to it (or
// the 5-minute window lapses, or the person cancels: null). Applies the Bully-style tie-break
// (#87: oldest createdAt wins) against any identity this browser may
// already hold for the same email, so pairing can never silently discard
// a genuinely older, real local identity in favor of a newer one.
async function pairAsNewDevice(email) {
  const keyPair = await pairingKeyPair();
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const code = await pairingCodeFor(pubJwk, email);
  const offerResp = await api('/pair/offer', { body: { email, code, tempPubKeyJwk: pubJwk } });
  if (offerResp.error) { log(`pairing offer: ${offerResp.error}`); throw new Error(t('Please try again later.')); }
  // The code stays on the screen while this waits; it is needed until the other device has it.
  let cancelled = false;
  const cancel = showConfirmOverlay({
    title: t('Pairing code'),
    body: `${code}\n\n${t('On your other device, open the menu, tap "Add another device" and enter this code. Then it goes on here by itself.')}`,
    confirmLabel: null,
  }).then(() => { cancelled = true; });
  const deadline = Date.now() + 5 * 60 * 1000;
  while (!cancelled && Date.now() < deadline) {
    const poll = await api(`/pair/poll?code=${encodeURIComponent(code)}`);
    if (poll.ready) {
      if (!cancelled) closeConfirmOverlay();
      const sharedKey = await pairingSharedKey(keyPair.privateKey, pubJwk, poll.oldDevicePubKeyJwk, code, 'decrypt');
      let receivedIdentity, along;
      try {
        ({ along, ...receivedIdentity } = await pairingDecrypt(sharedKey, poll.iv, poll.ciphertext));
      } catch (e) {
        throw new Error(t('Please close and open the app on both devices and try again.'));
      }
      // The bridge must not be able to slip in the account of somebody else.
      if (receivedIdentity.email?.toLowerCase() !== email.toLowerCase()) throw new Error(t('The other device is signed in with a different e-mail address.'));
      applyAlong(email, along);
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
    await Promise.race([cancel, new Promise((r) => setTimeout(r, 2000))]);
  }
  if (cancelled) return null;
  closeConfirmOverlay();
  throw new Error(t('The code was not entered within 5 minutes.'));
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
  idEntry.hidden = true; // whoever gets here has an address already
  // Whatever goes wrong or is cancelled leads back to the question: a new, empty account is only made on request.
  while (!await showConfirmOverlay({
    title: t('Welcome!'),
    body: t('You are new on this device as {email}. If you already use another device, your older chats stay there unless you connect the two.', { email }),
    confirmLabel: t('Start fresh on this device'),
    cancelLabel: t('I already have another device'),
  })) {
    try {
      const identity = await pairAsNewDevice(email);
      if (identity) return identity;
    } catch (e) {
      log(`pairing: ${e.message || e}`);
      await showAlertOverlay({ title: t('That did not work'), body: e.message || String(e) });
    }
  }
  return loadOrCreateIdentity(email);
}

export {
  PAIRING_CODE_ALPHABET,
  pairingCodeFor,
  pairingKeyPair,
  pairingSharedKey,
  pairingEncrypt,
  pairingDecrypt,
  packAlong,
  pairAsNewDevice,
  loadOrPairIdentity,
};
