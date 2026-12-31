// The video-conferencing browser demo page's client logic: a real browser tab
// joining an Agent-Fabric channel over ws_channel.rs, running a real Noise_IK
// handshake, and using encrypted WebRTC signaling (crates/agent-wasm's
// SignalMessage) to drive a real RTCPeerConnection. This mirrors exactly the
// sequence proved end-to-end (against the real ct-edge binary) by
// scripts/e2e-video-call -- the same primitives, driven by real browser APIs
// (WebSocket, RTCPeerConnection, getUserMedia) instead of a Node.js test
// double for the WebSocket transport and no WebRTC stack at all.
//
// Configured entirely via URL query params (no build step, no bundler, matching
// this repo's other examples/*):
//   ws          the ws_channel.rs WebSocket URL (e.g. wss://host/ws/channel)
//   grant       this peer's hex-encoded SignedChannelGrant (ct-video-call-grant)
//   holderPriv  this peer's holder private key hex
//   noisePriv   this peer's Noise static private key hex
//   role        "caller" (Noise initiator, sends the SDP offer) or "callee"
//               (Noise responder, sends the SDP answer)
//
// Chat is a second, separate real WebRTC data channel ('chat') alongside the
// media tracks -- end-to-end DTLS-encrypted the same as the audio/video, not a
// simulation layered on top.

import init, * as wasm from './pkg/ct_agent_wasm.js';
import { t, applyTexts } from './texts.js';
import { ChatStore } from './chatStore.js';
import { MAX_MAIL_BYTES } from './mailbox.js';
import { noiseHandshake, onPeerNote, signAs, takeNote } from './peer-keys.js';
import { peerNoteText } from './messenger-ui.js';
import { kidMode } from './kid-store.js';
import { openStickerPicker } from './stickers.js';
import { openChatCamera, openVoice } from './chat-camera.js';
import { openGroupDialog } from './group-ui.js';
import { kidStuck } from './kid.js';
import {
  setupScreen, callScreen, btnHangup, addChatMessage,
  routeYou, routeSignal,
  idEntry, idVerifyError, idVerifyErrorDetail, idVerifyRetry,
  dialForm, logoutLink, contactsList,
  accessRemoveForm, accessRemoveEmail, accessNote, accessRemoveConsoleLink,
  videoGrid, localTile, msgMenuToggle,
  msgMenu, msgSearchForm, msgSearchInput, msgBackBtn,
  msgCallBtn, msgComposeForm, msgComposeInput, msgAttachBtn, msgAttachInput,
  convTitle, convMessages, onlyContactsToggle,
  tabChats, tabRequests, requestsList,
  sanitizeErrorMessage, isValidEmail,
  log, setStatus, showConnecting,
  hideConnecting, showSetupScreen, showCallScreen,
  showConfirmOverlay, showAlertOverlay,
} from './ui-dom.js';
import {
  forgetIdentityKeys,
  loadOrCreateIdentity,
  SUPPRESS_AUTO_IDENTITY_KEY,
} from './identity.js';
import {
  pairingKeyPair,
  pairingSharedKey,
  pairingEncrypt,
  pairingCodeFor,
  packAlong,
} from './pairing.js';
import {
  writeFramed,
  closeAfterFlush,
  joinChannel,
  withTimeout,
  WASM_INIT_TIMEOUT_MS,
} from './call-transport-shared.js';
import { keycloakAdminConsoleLink } from './access-requests.js';
import {
  renderBlockedList,
  currentConversationEmail,
  openConversation,
  formatFileSize,
  closeConversation,
} from './messenger-ui.js';
import {
  sendMessage,
  dialerChatStore,
} from './chat-glue.js';
import { runIdentityScreen } from './dialer.js';
import { setupNavigation } from './navigation.js';
import { kidCallScreen } from './kid.js';
import { showActions, onHold, onSwipe } from './touch.js';
import { inFamilyApp, signOutFamilyApp, reportCallWith } from './native-app.js';
import { callStarted, callWentWrong } from './reports.js';
import { TAG_BYE } from './call-protocol.js';
import { setupDeviceList } from './devices.js';
import { returnToDialerAfterHangup } from './call-controls.js';
import { runChannelMediaCall } from './call-channel.js';
import { runWebrtcMediaCall } from './call-webrtc.js';
import {
  setCallNote,
  api,
  startCallFromIdentity,
  myContacts,
  blockedEmails,
  onlyAcceptFromContacts,
  myEmail,
  myIdentity,
  refreshContacts,
  setOnlyAcceptFromContacts,
  showContactActions, filterContacts, nameMapFor,
} from './contacts.js';

applyTexts();

// CADS-webconference-demo#38 (finding 6): a closed tab/navigation away from
// an active call previously sent no 'bye' at all -- the peer only learned
// via the heartbeat timeout (35s) or ICE 'failed'. Best-effort, not a
// replacement for either: 'pagehide' fires for tab close/navigation/mobile
// suspend (unlike 'beforeunload', which is unreliable and increasingly
// blocked), but a send during pagehide teardown isn't guaranteed to flush
// before the page is gone. For the common graceful-close case it usually
// does, and the peer learns ~instantly instead of waiting out the
// heartbeat; for the hard cases (crash, kill, dropped network) no bye was
// ever going to fly regardless, and the heartbeat/ICE-failed paths (#19,
// with an active ICE-restart attempt) remain the reliable fallback,
// unchanged. Deliberately NOT navigator.sendBeacon -- that's HTTP-only, and
// there is no HTTP path from this client to the peer's media transport (the
// WASM agent connects straight to the edge's ws_channel; the bridge isn't
// in the media path) -- it could only ever reach the bridge, not the peer.
// Set when either transport's call setup completes, cleared at the single
// choke point every termination path already funnels through
// (returnToDialerAfterHangup) so a later pagehide never fires a stale bye
// against an already-torn-down connection.
// Live-reported: mobile screen lock/backgrounding can bfcache-freeze this
// page instead of destroying it -- pagehide above already ran (and sent a
// 'bye', so the call is genuinely over from the peer's side), but nothing
// resets THIS page's own UI: a bfcache restore resumes execution from
// exactly the frozen DOM snapshot it suspended with, so if call-screen was
// showing when suspended, it's still showing now, with a dead/frozen
// underlying connection -- looks stuck on the call dialog (on mobile: a
// frozen local-camera frame with no working remote video/overlay) instead
// of back at the messenger shell, and nothing the user does short of a
// manual reload gets them out of it. Scoped to persisted restores while
// call-screen is actually visible: a fresh navigation (persisted=false)
// already runs the normal startup path correctly, and a bfcache restore
// back to the messenger shell (not in a call when suspended) has nothing
// broken to recover from -- its pollers/sockets are already covered by the
// visibilitychange handler elsewhere in this file. A full reload is the
// same guaranteed-correct recovery already used for identity-mismatch/
// presence-lost: there's no live call left to preserve, pagehide already
// ended it.
//
// Live-reported follow-up: this guard only checked callScreen -- but a
// mobile device backgrounded WHILE still stuck on #boot-loading (the very
// first thing painted, before either showSetupScreen() or showCallScreen()
// ever runs -- see WASM_INIT_TIMEOUT_MS's own comment in
// call-transport-shared.js for why that phase can get stuck at all) can
// ALSO get bfcache-frozen there. Worse, that in-flight init() call's own
// withTimeout backstop is itself a setTimeout, which is exactly the kind of
// timer real mobile browsers throttle/freeze while backgrounded (already
// well-established elsewhere in this file, e.g. the presence-socket
// reconnect backoff's own comment on this) -- so the one safety net meant
// to recover from a stall could itself be suspended right along with
// everything else, and a bfcache restore afterward would resume the exact
// same still-pending, still-stuck state. Checking #boot-loading's own
// hidden flag alongside callScreen's closes this the same guaranteed way:
// any bfcache restore that lands on either "stuck screen" forces the same
// full reload.
window.addEventListener('pageshow', (ev) => {
  if (!ev.persisted) return;
  const bootLoadingEl = document.getElementById('boot-loading');
  if (!callScreen.hidden || (bootLoadingEl && !bootLoadingEl.hidden)) location.reload();
});

// ============ Directory / dialer (email-based calling, no manual grant needed) ============
// See bridge/server.js's header comment for the full design and the one gated
// step (control-plane channel registration -- CADS-Tunnel#214). This section
// generates real key material locally, computes a real per-channel Noise-key
// attestation (matching ct_common::channel::member_noise_attest_bytes byte
// for byte), and talks to the bridge only in public keys / signatures.

// A real account switch needs BOTH halves cleared -- confirmed live (2026-08-03):
// /gate/logout alone clears ct_gate_session, but the gate's own check silently
// re-mints a fresh one from the still-active Keycloak SSO session with no
// visible prompt at all, landing back on the exact same account. /portal/logout
// alone ends that Keycloak SSO session (confirmed via its own interactive
// "sign in again" prompt afterward) but never touches ct_gate_session, which
// stays valid on its own until it expires regardless of Keycloak's state.
// So: clear the gate cookie first via a credentialed no-cors beacon fetch
// (Set-Cookie still applies even though the opaque response can't be read),
// then navigate to /portal/logout for the real interactive Keycloak logout.
// CADS-webconference-demo#33: scoped to exactly one identity's own keys, not
// a blanket localStorage.clear() -- localStorage is shared across every
// identity this browser has ever held (loadOrCreateIdentity explicitly
// supports switching between several), so clearing everything would destroy
// every OTHER identity's keys, contacts, blocklist, and Lamport clock too.
// On a shared/kiosk browser that's silent, irreversible data loss for
// whoever else's identity happened to be sitting in this browser -- their
// encrypted IndexedDB history survives, but its keying material
// (holderPriv) doesn't, so it becomes permanently undecryptable.
setupDeviceList();

logoutLink.addEventListener('click', async (ev) => {
  ev.preventDefault();
  if (!await showConfirmOverlay({
    title: t('Log out?'), body: t('The chats and contacts on this device will be gone for good.'), confirmLabel: t('Log out'),
  })) return;
  // A third piece, found by testing the full flow end-to-end: even once
  // both server-side sessions are genuinely gone (confirmed -- /api/whoami
  // correctly stops returning an email), runIdentityScreen()'s own
  // localStorage fallback ("if any identity already exists in this
  // browser, use the most recently used one automatically") silently
  // reuses the just-logged-out identity on the next visit instead of
  // prompting fresh. Clear it here too, or the other two fixes are moot.
  forgetIdentityKeys(myEmail);
  // Live-reported 2026-08-24: that third piece only covers the ONE
  // identity being logged out of -- forgetIdentityKeys is deliberately
  // scoped to a single email (#33/#42, see its own comment: a blanket
  // clear would destroy every OTHER identity ever used on this browser).
  // But that same scoping means if this browser has EVER held more than
  // one identity (exactly what testing "log out, log in as a different
  // account" produces), the just-logged-out identity's key disappears but
  // an OLDER one is still sitting there -- and runIdentityScreen's "use
  // the most recently used one automatically" fallback silently picks
  // THAT one instead of ever showing the entry form, landing back on some
  // old account regardless of which one was just logged out of. This flag
  // (sessionStorage -- survives the /portal/logout round trip in the same
  // tab, self-scopes to this one browsing session, needs no explicit
  // cleanup) tells the very next load of runIdentityScreen to skip that
  // auto-pick entirely and show the real entry form, however many other
  // identities remain cached.
  sessionStorage.setItem(SUPPRESS_AUTO_IDENTITY_KEY, '1');
  if (inFamilyApp) { // signed in by its device pass alone, there is no gate or Keycloak session to end
    await signOutFamilyApp(myEmail, api);
    location.href = '/';
    return;
  }
  // Host-bound gate sessions: the cookie belongs to THIS host, so only a request to this host can end it.
  // A gated path carrying ct_gate_logout=1 makes the gate's /gate/check (reached via forward_auth) answer 302 with
  // a Set-Cookie that clears it; redirect:'manual' keeps that answer from being followed, the cookie is applied
  // regardless. Today's gate ignores the parameter (plain whoami answer), so this is harmless there; the zone-wide
  // cookie is still cleared by the portal call below.
  try {
    await fetch('/api/whoami?ct_gate_logout=1', { credentials: 'include', redirect: 'manual', cache: 'no-store' });
  } catch (_) {}
  try {
    await fetch('https://bunsenbrenner.org/gate/logout?host=bunsenbrenner.org', {
      credentials: 'include',
      mode: 'no-cors',
    });
  } catch (_) {}
  location.href = 'https://bunsenbrenner.org/portal/logout';
});

// CADS-webconference-demo#42: purges just this identity's local keys (and,
// as a consequence, its own chat history -- see forgetIdentityKeys' own
// comment) WITHOUT ending the Keycloak/gate session the way logout does.
// Reloading afterward is deliberate rather than trying to hand-reset every
// piece of in-memory state (contacts, chatStore, open sockets, ...) --
// run()'s normal bootstrap already handles "no matching identity in
// localStorage" correctly on a fresh load, so reusing that path is both
// simpler and less error-prone than a manual partial reset.
// Live-reported: this used to be a native confirm() -- see pairing.js's
// loadOrPairIdentity for the same fix on the "no account on this device
// yet" dialog, sharing the same #confirm-overlay markup/helper.
document.getElementById('forget-identity-btn')?.addEventListener('click', async () => {
  const ok = await showConfirmOverlay({
    title: t('Forget this identity?'),
    body: t('The chats of {email} on this device can never be read again. You stay signed in and start anew here.', { email: myEmail || '' }),
    confirmLabel: t('Forget identity'),
  });
  if (!ok) return;
  forgetIdentityKeys(myEmail);
  location.reload();
});

// ALREADY-PAIRED device side: looks up a code the user read off the new
// device, encrypts the CURRENT real identity to that device's ephemeral
// public key, and delivers it. myIdentity is the same global runDialer
// already sets for background delivery's own use.
document.getElementById('pair-device-btn')?.addEventListener('click', async () => {
  // Native prompt() left as-is here -- entering the code is a genuine text
  // input, which #confirm-overlay doesn't support (it's a message +
  // confirm/cancel dialog, not a form). The alert()s below it, which ARE
  // just a message + OK, are converted to showAlertOverlay for the same
  // reason as loadOrPairIdentity's own confirm()->showConfirmOverlay fix.
  const code = (prompt(t('Enter the pairing code shown on the new device:')) || '').replace(/\s/g, '').toUpperCase();
  if (!code) return;
  const failed = (why, body) => { log(`pairing: ${why}`); return showAlertOverlay({ title: t('That did not work'), body }); };
  const checkCode = t('Please check the code and try again.');
  try {
    const lookup = await api(`/pair/lookup?code=${encodeURIComponent(code)}`);
    if (lookup.error) return await failed(lookup.error, checkCode);
    // The code is made from the new device's key: with another one the account would go to whoever put it there.
    if (await pairingCodeFor(lookup.tempPubKeyJwk, myIdentity.email) !== code) {
      return await failed('the key does not belong to the code', t('Please close and open the app on both devices and try again.'));
    }
    const keyPair = await pairingKeyPair();
    const myPubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const sharedKey = await pairingSharedKey(keyPair.privateKey, myPubJwk, lookup.tempPubKeyJwk, code, 'encrypt');
    const { iv, ciphertext } = await pairingEncrypt(sharedKey, { ...myIdentity, along: await packAlong(myIdentity) });
    const resp = await api('/pair/deliver', { body: { code, oldDevicePubKeyJwk: myPubJwk, iv, ciphertext } });
    if (resp.error) return await failed(resp.error, checkCode);
    await showAlertOverlay({ title: t('Done!'), body: t('The other device is ready in a few seconds.') });
  } catch (e) {
    await failed(e.message || String(e), checkCode);
  }
});

document.getElementById('identity-mismatch-reload-btn')?.addEventListener('click', () => location.reload());

function setAccessNote(kind, text) {
  accessNote.textContent = text;
  accessNote.dataset.kind = kind;
}

accessRemoveForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  // CADS-webconference-demo#40 (finding 1): localSetFor's own add()/has()
  // already lowercase internally, so blockedEmails.add(email) below was
  // never actually bypassable by case alone -- but /allowlist/remove sends
  // this straight to the control plane's own login-allowlist endpoint with
  // no normalization at all, and every OTHER email this codebase touches
  // (identity storage, contacts, block list) is treated case-insensitively.
  // Normalizing here too, consistently.
  const email = accessRemoveEmail.value.trim().toLowerCase();
  if (!email) return;
  if (!isValidEmail(email)) return setAccessNote('error', t('{email} is not a valid e-mail address.', { email }));
  accessRemoveConsoleLink.hidden = true;
  setAccessNote('info', t('Revoking access for {email}…', { email }));
  // CADS-webconference-demo#9/#10: no callerEmail to send -- the bridge
  // derives the admin check from X-Gate-Email itself now, same as
  // /api/is-admin (#46) and approve/decline (#41).
  const resp = await api('/allowlist/remove', { body: { email } });
  if (resp.error) { log(`allowlist/remove: ${resp.error}`); return setAccessNote('error', t('The access could not be revoked. Please try again later.')); }
  // Revoking someone's login is also "I don't want to hear from them" --
  // fold in the same local block+remove-from-contacts side effects the
  // conversation-header Block button applies, so the two paths agree.
  blockedEmails.add(email);
  myContacts.remove(email);
  renderBlockedList();
  refreshContacts();
  setAccessNote('ok', t('{email} can no longer sign in and is now in your Blocked list.', { email }));
  accessRemoveConsoleLink.href = keycloakAdminConsoleLink(email);
  accessRemoveConsoleLink.hidden = false;
  accessRemoveEmail.value = '';
});

// Mobile full-screen call view: tapping the small self PiP swaps it with the
// big remote video (pure CSS, see index.html's #video-grid.swapped rules) --
// no-op on desktop, which never applies that class visually.
localTile.addEventListener('click', () => videoGrid.classList.toggle('swapped'));

msgMenuToggle.addEventListener('click', () => { msgMenu.hidden = !msgMenu.hidden; });
document.getElementById('msg-menu-back').addEventListener('click', () => { msgMenu.hidden = true; });
setupNavigation();
document.addEventListener('click', (ev) => {
  // a question the menu itself asked is answered outside of it
  if (!msgMenu.hidden && !msgMenu.contains(ev.target) && ev.target !== msgMenuToggle && !ev.target.closest('#confirm-overlay')) msgMenu.hidden = true;
});
// Adding a contact IS granting them access (see localSetFor's comment) --
// one action, both effects: /api/allowlist/add (server-side, so they can
// actually log in) and myContacts.add (client-side, so they show up in
// MY list). The allowlist call is best-effort -- report it, but still add
// the contact locally either way, since a duplicate/already-listed email
// isn't a real failure worth blocking on.
msgSearchForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const email = msgSearchInput.value.trim().toLowerCase();
  if (!email) return;
  // CADS-webconference-demo#40 (finding 4): this input's own type="email"
  // already blocks obviously-malformed values via the browser's native
  // constraint validation before submit even fires -- an explicit check
  // here is defense in depth (doesn't depend on that always firing) using
  // the input's own built-in validity UI rather than a new note element.
  if (!isValidEmail(email)) {
    msgSearchInput.reportValidity();
    return;
  }
  msgSearchInput.value = '';
  filterContacts();
  myContacts.add(email);
  const resp = await api('/allowlist/add', { body: { email } });
  if (resp.error) log(`allowlist/add for ${email} failed (added as a local contact anyway): ${resp.error}`);
  // Let them know: shows up in THEIR Requests tab next time they poll (see
  // pollContactRequests below), same as any real messenger's "X added you".
  // Best-effort -- a failure here doesn't block adding the contact locally.
  api('/contact-requests', { body: { fromEmail: myEmail, toEmail: email } }).catch(() => {});
  await refreshContacts();
  openConversation(email);
});
document.getElementById('new-group-btn').addEventListener('click', () => openGroupDialog());
msgBackBtn.addEventListener('click', closeConversation);
msgCallBtn.addEventListener('click', () => dialForm.requestSubmit());
convTitle.addEventListener('click', () => { if (currentConversationEmail) showContactActions(currentConversationEmail); });
onHold(contactsList, 'li[data-email]', (li) => showContactActions(li.dataset.email));
onHold(convMessages, '.chat-msg', (bubble) => {
  const text = bubble.querySelector('.text')?.textContent;
  if (text) showActions(text, [{ icon: '📋', label: t('Copy'), run: () => navigator.clipboard.writeText(text).catch((e) => log(`copy failed: ${e.message || e}`)) }]);
});
onSwipe(document.querySelector('.msg-list-pane'), { left: () => tabRequests.click(), right: () => tabChats.click() });
msgSearchInput.addEventListener('input', filterContacts);
msgComposeForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = msgComposeInput.value.trim();
  if (!text || !currentConversationEmail || !dialerChatStore || !myIdentity) return;
  msgComposeInput.value = '';
  if (!await sendTo(currentConversationEmail, { text }) && !msgComposeInput.value) msgComposeInput.value = text; // not even stored
});
// `to`: a person or a group. Says whether it is in the chat now; whether it has arrived is another question.
async function sendTo(to, content) {
  if (!to || !dialerChatStore || !myIdentity) return false;
  try {
    await sendMessage(myIdentity, to, content);
    return true;
  } catch (e) {
    log(`message not sent: ${e.message || e}`);
    const why = { empty: t('This file is empty.'), group: t('You are no longer in this group.') }[e.code];
    showAlertOverlay({ title: t('That did not work'), body: why || (e.notStored || e.name === 'QuotaExceededError' ? t('The storage is full. Please delete photos or apps.') : t('Please try again later.')) });
    return false;
  }
}
const stickerPanel = document.getElementById('msg-sticker-panel');
document.getElementById('msg-sticker-btn').addEventListener('click', () => {
  if (!stickerPanel.childElementCount) {
    openStickerPicker(stickerPanel, (text) => {
      stickerPanel.hidden = true;
      sendTo(currentConversationEmail, { text });
    });
  }
  stickerPanel.hidden = !stickerPanel.hidden;
});
// CADS-webconference-demo#50: attaching a file goes through the exact
// same pending-record -> outbox -> sendMessage path composing
// text does (see msgComposeForm's own handler just above) -- "offline
// behaves like messages" was the explicit design call here, so a file
// picked while the peer is offline queues and delivers automatically once
// they're back, same guarantee text already has.
// The camera remembers whose chat it was opened from: the answer belongs there, whatever is open by then.
msgAttachBtn.addEventListener('click', () => {
  const to = currentConversationEmail;
  if (!to) return;
  stickerPanel.hidden = true;
  showActions(t('Send'), [
    { icon: '📷', label: t('Camera'), run: () => openChatCamera((blob, name) => sendTo(to, { blob, name })) },
    { icon: '🎤', label: t('Voice message'), run: () => openVoice((blob, name) => sendTo(to, { blob, name })) },
    { icon: '📎', label: t('Attachment'), run: () => msgAttachInput.click() },
  ]);
});
msgAttachInput.addEventListener('change', async () => {
  const file = msgAttachInput.files[0];
  msgAttachInput.value = ''; // let the same file be picked again later
  if (!file || !currentConversationEmail || !dialerChatStore || !myIdentity) return;
  if (file.size > MAX_MAIL_BYTES) {
    setCallNote('warn', t('{name} is too large ({size}). At most {limit} can be sent.', { name: file.name, size: formatFileSize(file.size), limit: formatFileSize(MAX_MAIL_BYTES) }));
    return;
  }
  await sendTo(currentConversationEmail, { blob: file, name: file.name });
});
tabChats.addEventListener('click', () => {
  tabChats.classList.add('active');
  tabRequests.classList.remove('active');
  contactsList.hidden = false;
  requestsList.hidden = true;
});
tabRequests.addEventListener('click', () => {
  tabRequests.classList.add('active');
  tabChats.classList.remove('active');
  contactsList.hidden = true;
  requestsList.hidden = false;
});

onlyContactsToggle.addEventListener('change', () => {
  setOnlyAcceptFromContacts(onlyContactsToggle.checked);
  localStorage.setItem(`ct-webconference-settings:${dialerChatStore.identity.email.toLowerCase()}`, onlyAcceptFromContacts ? '1' : '0');
});

async function run() {
  // CADS-webconference-demo#87: without this, this origin's IndexedDB
  // (chatStore.js's encrypted chat history) sits in the browser's
  // "best-effort" storage bucket -- eligible for eviction under storage
  // pressure for any origin not visited recently, which independently
  // explains losing chat history even in the SAME browser after a long
  // gap. Best-effort and silently ignored on failure/unsupported browsers
  // (the browser may still deny it, e.g. without a user gesture on first
  // visit in some engines) -- this only ever improves retention odds, never
  // required for correctness.
  try { await navigator.storage?.persist?.(); } catch (_) {}
  const params = new URLSearchParams(location.search);
  // CADS-webconference-demo#14: the ?ws= value used to be trusted verbatim
  // from the URL -- a crafted link could point this at an attacker's own
  // WebSocket endpoint, which would then receive this browser's channel-
  // join handshake, including a signature over the "challenge" that
  // endpoint itself gets to choose (holderSign(holderPrivHex, ...) in
  // joinChannel), using the REAL holder private key straight out of the
  // same URL. There's no legitimate case where this should ever differ
  // from this deployment's own channel endpoint -- a grant is minted
  // against THIS deployment's operator key (mintGrants in the bridge), so
  // it's only ever usable against this same host's /ws/channel, whether
  // the link was auto-generated by startCallFromIdentity or hand-built via
  // the CLI's manual-link fallback. Deriving it from location.host instead
  // of trusting the query string closes the redirect entirely rather than
  // just validating it (still keying the "is this a call link at all"
  // check on the param's presence, so an old shared link with a stale/
  // wrong host still just works against THIS host, harmlessly).
  const wsUrl = params.has('ws') ? `wss://${location.host}/ws/channel` : null;
  const grantHex = params.get('grant');
  let holderPrivHex = params.get('holderPriv');
  let noisePrivHex = params.get('noisePriv');
  // CADS-webconference-demo#40 (finding 5): role used to be accepted as
  // whatever string showed up in the URL -- isCaller below just checked
  // `=== 'caller'`, so ANY other value (a typo, a stale/hand-edited link)
  // silently became "callee" instead of failing. Narrowed to the only two
  // real values.
  const roleParam = params.get('role');
  const role = roleParam === 'caller' || roleParam === 'callee' ? roleParam : null;
  const transportMode = params.get('transport') === 'channel' ? 'channel' : 'webrtc';
  // Optional for a manually-built call link, which has no identity to key
  // the chat store to -- chat just isn't persisted for that session, same
  // as always. Unconditional (not just chat-store keying) for every
  // in-app call now -- see the #13 key-recovery block right below.
  // CADS-webconference-demo#40 (finding 3): these come straight from the
  // URL with no shape check -- an invalid value would still key the
  // encrypted chat store's IndexedDB rows under whatever garbage was in the
  // query string. Treated the same as "absent" (chat just isn't persisted)
  // rather than used as-is, same reasoning as the length checks above.
  //
  // Live-reported: see startCallFromIdentity's own comment (contacts.js) --
  // for a normal in-app call these no longer travel in the URL at all;
  // read back from the same sessionStorage entry that reload just wrote,
  // then discard it immediately (single-use -- this call's own reload is
  // its only consumer, so there's no reason for it to linger in storage
  // after being read). Falls back to the URL params below when nothing was
  // stashed -- either a manually-built/CLI call link (never wrote one to
  // begin with) or the rare sessionStorage-unavailable case
  // startCallFromIdentity's own try/catch already accounts for.
  let myEmailParam = params.get('myEmail');
  let peerEmailParam = null; // never from the address: a link could claim to be somebody from the family
  let startedHere = false;
  try {
    const stashed = JSON.parse(sessionStorage.getItem('ct-webconference-call-emails') || 'null');
    if (stashed) {
      startedHere = true;
      sessionStorage.removeItem('ct-webconference-call-emails');
      if (stashed.myEmail) myEmailParam = stashed.myEmail;
      if (stashed.peerEmail) peerEmailParam = stashed.peerEmail;
    }
  } catch (_) {}
  const myEmail = isValidEmail(myEmailParam) ? myEmailParam : null;
  const peerEmail = isValidEmail(peerEmailParam) ? peerEmailParam : null;

  if (!wsUrl || !grantHex || !role) {
    await runIdentityScreen();
    return;
  }
  // CADS-webconference-demo#13: holderPriv/noisePriv used to ride in this
  // same URL for every in-app call (startCallFromIdentity's reload) --
  // meaning both private keys sat in browser history and in every proxy/
  // server access log for that page-load GET, for as long as those persist.
  // Neither key ever actually needs to leave the tab: this identity's keys
  // are already sitting in localStorage (loadOrCreateIdentity's own
  // storage, keyed by email) from whenever this identity was first created,
  // long before this call was placed or accepted. myEmail is enough to load
  // them straight back out of there -- loadOrCreateIdentity is idempotent,
  // and this identity necessarily already exists, since it's what placed or
  // accepted the call in the first place. requireExisting: true (#42) --
  // "necessarily already exists" only holds for the SAME browser profile
  // that placed/accepted the call; opening this same URL in a different
  // browser/private window has no such identity, and silently minting a
  // fresh one here would hand the rest of run() keys that don't match what
  // the grant/attestation were actually issued for -- an opaque join
  // failure instead of an honest error about why.
  if ((!holderPrivHex || !noisePrivHex) && myEmail) {
    // loadOrCreateIdentity is now async (navigator.locks-based cross-tab
    // atomicity, see its own comment) -- awaited here since the result is
    // read synchronously right below, unlike pairing.js's own two call
    // sites, which already correctly unwrap it via their enclosing async
    // function's own `return` semantics.
    const identity = await loadOrCreateIdentity(myEmail, { requireExisting: true });
    holderPrivHex = identity.holderPriv;
    noisePrivHex = identity.noisePriv;
    signAs(identity);
    onPeerNote((contact) => { if (!kidMode()) addChatMessage(peerNoteText(takeNote(myEmail, contact), nameMapFor(myEmail).get(contact) || contact), 'system'); });
  }
  // Falls through here for a manually-built/CLI call link, which has no
  // myEmail to recover keys from locally and so still carries them in the
  // URL -- that's a separate, pre-existing sharing mechanism (its whole
  // point is to be pasted somewhere else), not something this pass
  // redesigns; flagged as remaining scope on the issue.
  if (!holderPrivHex || !noisePrivHex) {
    location.replace(location.pathname); // not under the call's address: the Android app takes that for a running call
    return;
  }
  // Everybody can send a link. Only a call started or accepted on this page may switch on camera and microphone unasked.
  if (!startedHere) {
    document.getElementById('boot-loading').hidden = true;
    if (!await showConfirmOverlay({ title: t('Join this call?'), body: t('Your camera and microphone will be switched on.'), confirmLabel: t('Join') })) {
      location.replace(location.pathname);
      return;
    }
  }
  showCallScreen();
  showConnecting(peerEmail && (myEmail && nameMapFor(myEmail).get(peerEmail) || peerEmail));
  kidCallScreen(peerEmail, myEmail);
  reportCallWith(peerEmail);
  callStarted();
  // Until the call has its own controls (setupControls): hanging up works from the first moment.
  let sayBye = () => {};
  btnHangup.onclick = () => {
    setStatus('you-hung-up');
    try { sayBye(); } catch { /* gone already */ }
    returnToDialerAfterHangup(400);
  };
  document.getElementById('transport-badge').textContent = transportMode === 'channel' ? 'direct-channel' : 'webrtc';
  document.getElementById('chat-transport-note').textContent =
    t(transportMode === 'channel' ? '— tunneled through the same Noise_IK channel' : '— over a real WebRTC data channel');

  // Live-reported: see WASM_INIT_TIMEOUT_MS's own comment in
  // call-transport-shared.js -- a stalled (not errored) fetch here used to
  // hang forever with no error and no way for run().catch() below to ever
  // fire, leaving the page frozen on whatever was showing at the time.
  await withTimeout(init('./pkg/ct_agent_wasm_bg.wasm'), WASM_INIT_TIMEOUT_MS, `loading the call module timed out after ${WASM_INIT_TIMEOUT_MS / 1000}s`);

  setStatus('joining');
  routeYou.classList.add('live');
  const { stream, peerNoiseHex } = await joinChannel(wsUrl, grantHex, holderPrivHex);
  if (!peerNoiseHex) throw new Error('no peer Noise key in ack -- peer not registered with a Noise key');

  setStatus('noise-handshake');
  const isCaller = role === 'caller';
  // Live-reported: a hard page reload mid-call re-enters this function
  // fresh with the same call-screen URL params -- see joinChannel's own
  // comment (call-transport-shared.js) for the full root-cause detail.
  // These readFramed calls had no timeout override and silently inherited
  // the full 60s ambient STALL_TIMEOUT_MS meant for an ongoing call's
  // quiet periods, not a fresh setup attempt that should fail fast.
  const noiseTransport = await noiseHandshake(stream, { peerNoiseHex, noisePrivHex, isCaller, peerEmail });
  sayBye = () => {
    writeFramed(stream, noiseTransport.encrypt(transportMode === 'channel' ? new Uint8Array([TAG_BYE]) : wasm.encodeSignalBye()));
    closeAfterFlush(stream.ws);
  };
  log('Noise_IK handshake complete -- signaling channel is now authenticated + encrypted');
  routeSignal.classList.add('live');

  // Only constructed when both emails are known (see startCallFromIdentity) --
  // a manually-built call link has no identity to key the store to, and
  // chat for that session just isn't persisted, same as always.
  const chatStore = myEmail && peerEmail ? new ChatStore({ email: myEmail, holderPriv: holderPrivHex }) : null;

  if (transportMode === 'channel') {
    await runChannelMediaCall(stream, noiseTransport, isCaller, chatStore, peerEmail, wsUrl, grantHex, holderPrivHex, noisePrivHex);
    return;
  }

  await runWebrtcMediaCall(stream, noiseTransport, isCaller, chatStore, peerEmail, wsUrl, grantHex, holderPrivHex, noisePrivHex);
}

run().catch((e) => {
  // See sanitizeErrorMessage's own comment -- log() already sanitizes what
  // it's given, but this is the one place an error can ALSO reach
  // console.error and #status directly, neither of which goes through it.
  const safeMessage = sanitizeErrorMessage(e.message || e);
  console.error('run() failed:', safeMessage);
  setStatus('error: ' + safeMessage);
  log(`error: ${safeMessage}`);
  // CADS-webconference-demo#83: setStatus/log above write into the call
  // screen (#status/#status-text/#status-pill/#log), which stays hidden
  // until a call actually starts -- fine for a failure mid-call (the
  // "Connecting to X…" case the comment below already covers), but useless
  // for a failure on a plain landing visit, where runIdentityScreen's very
  // first line (await init(wasm)) can throw BEFORE showSetupScreen() ever
  // runs. That left the page looking loaded-but-dead: no setup form, no
  // error, nothing but a blank hero and a console line nobody but a
  // developer would see. setupScreen.hidden here is exactly that
  // signature -- reuse the existing #id-verify-error panel (already
  // styled as an error with a working Retry-via-reload button) instead of
  // adding a new element, same "reload to recover" framing #32 and the
  // identity-mismatch banner already use elsewhere.
  if (!callScreen.hidden) {
    // Trying again would not help: the grant is used up, and the page no longer knows who the call is with.
    callWentWrong(`could not start: ${safeMessage}`);
    addChatMessage(t('The call could not be connected.'), 'system');
    returnToDialerAfterHangup(2500);
    return;
  }
  if (setupScreen.hidden) {
    showSetupScreen(); // the waiting screen would cover the message
    kidStuck();
    idEntry.hidden = true;
    idVerifyErrorDetail.textContent = '';
    idVerifyError.hidden = false;
    idVerifyRetry.addEventListener('click', () => location.reload());
    // Live-reported: hanging up should always land back on the contacts
    // view -- if the reload returnToDialerAfterHangup triggers can't
    // actually complete startup (a genuine connection problem right at
    // that moment, e.g. the fresh page's own WASM_INIT_TIMEOUT_MS firing --
    // see that constant's own comment), the user shouldn't have to notice
    // this panel and click Retry themselves; it should just keep trying on
    // its own. Same reload-loop-prevention shape as noteApiResult's own
    // identity-mismatch auto-reload (contacts.js) -- a SEPARATE
    // sessionStorage key, since this is a different failure class (a
    // transient startup/connectivity problem, not a stale identity) and
    // the two auto-reload loops must never suppress each other. Auto-
    // retries once per window; if it's still failing after that, this
    // degrades to the same manual-Retry panel as before rather than
    // flashing forever against a genuinely persistent problem.
    const AUTO_RETRY_WINDOW_MS = 15000;
    const lastAutoRetryAt = Number(sessionStorage.getItem('ct-webconference-last-startup-retry') || 0);
    if (Date.now() - lastAutoRetryAt > AUTO_RETRY_WINDOW_MS) {
      sessionStorage.setItem('ct-webconference-last-startup-retry', String(Date.now()));
      idVerifyErrorDetail.textContent = t('Trying again…');
      setTimeout(() => location.reload(), 3000);
    }
  } else {
    // Live-reported ("system frozen" after a mobile connection drop mid-
    // handshake): a failure here (joinChannel/handshake throwing before
    // real peer connectivity was ever reached) used to just hide the
    // "Connecting to X…" spinner and rely on the small #status-text pill
    // at the top of the call screen -- easy to miss entirely on mobile's
    // full-screen call view, leaving "waiting for peer…" sitting on
    // screen with no visible next step. setStatus/log above already show
    // the real error; this now ALSO funnels through the same single
    // termination choke point a normal Hang Up uses
    // (returnToDialerAfterHangup), so the page actually recovers back to
    // a working dialer instead of sitting stuck -- the status-pill error
    // text stays visible for the same ~1.2s delay every other hangup
    // already gives before the reload fires.
    returnToDialerAfterHangup();
  }
  hideConnecting();
});
