// Dialer/directory & presence: the generic api() fetch wrapper and its
// connection-trouble/identity-mismatch bookkeeping, backoff-aware polling,
// call placement/acceptance, local contacts/block-list/display-name storage,
// and the contacts + non-contact-request list rendering. Split out of
// app.js as part of the client-code consolidation
// (CADS-webconference-demo#91); every function/const here is a verbatim
// move, comments included, with no behavior change.
//
// Circular with messenger-ui.js, on purpose: this module needs
// currentConversationEmail/openConversation/closeConversation/formatMsgTime
// (messenger-ui.js), and messenger-ui.js needs myContacts/blockedEmails/
// myNames/api/refreshContacts (here) -- same safe live-binding/hoisted-
// function reasoning as every other circular import in this consolidation
// (see pairing.js's header comment for the full explanation). dialerChatStore
// comes from chat-glue.js, its permanent home as of that consolidation cycle.

import {
  callNote, contactsList, contactsEmpty, requestsList, requestsEmpty, requestsBadge,
  dialForm, convName, convStatus, msgSearchInput, showConfirmOverlay, showAlertOverlay, log,
  simpleTiles, simpleTilesEmpty,
} from './ui-dom.js';
import { formatMsgTime, openConversation, closeConversation, currentConversationEmail, renderBlockedList } from './messenger-ui.js';
import { showActions } from './touch.js';
import { dialerChatStore } from './chat-glue.js';
import { inFamilyApp, shareContacts } from './native-app.js';
import { kidMode, mapFor, photosFor, startCodesFor, photoFromFile, portrait } from './kid-store.js';
import { kidCall } from './kid.js';
import { openPost, hasNews } from './kid-post.js';
import { listedGroups, shownGroups, authorShown, isMuted, rulesForApp } from './groups.js';
import { isGroup } from './chatStore.js';
import { showGroupActions, authorName } from './group-ui.js';
import { missedAt } from './missed-calls.js';
import { timeLimit } from './call-transport-shared.js';
import { t } from './texts.js';

function setCallNote(kind, text) {
  callNote.className = kind ? `call-note ${kind}` : '';
  callNote.textContent = text;
}

// CADS-webconference-demo#38 (finding 1): consecutive api() failures (a
// non-2xx response, or the network-error catch below) toggle a shared
// "connection trouble" banner in the messenger shell. Previously a downed
// bridge's 502s were parsed as if they were real JSON responses -- every
// background poll (heartbeat/incoming/contacts/access-requests) kept
// hammering it at full cadence with no visible sign anything was wrong.
// This also feeds pollEvery below (#38 finding 3) -- the same counter
// that surfaces the outage to the user is what backs the pollers off.
let apiConsecutiveFailures = 0;
// CADS-webconference-demo (live-reported): a 403 with code:'identity_mismatch'
// means identity.email (fixed at page load from the gate's verified email at
// that time) no longer matches the CURRENT gate session on this same open
// tab -- every identity-scoped call will keep failing this way forever, no
// amount of retrying fixes it, only a reload (which re-fetches /api/whoami
// fresh) does. Distinct from a transient outage: shown instead of, not
// alongside, #conn-trouble-banner/#presence-lost-banner, and skips their
// "maybe it'll recover" framing for a direct, actionable one. Sticky once
// set -- a stale identity doesn't un-become stale on its own, so there's no
// case where clearing this back to false on some later unrelated success
// would be correct.
let identityMismatchDetected = false;
function noteApiResult(ok, body) {
  apiConsecutiveFailures = ok ? 0 : apiConsecutiveFailures + 1;
  if (!ok && body && body.code === 'identity_mismatch' && !identityMismatchDetected) {
    identityMismatchDetected = true;
    const mismatchBanner = document.getElementById('identity-mismatch-banner');
    const connBanner = document.getElementById('conn-trouble-banner');
    const presenceBanner = document.getElementById('presence-lost-banner');
    if (connBanner) connBanner.hidden = true;
    if (presenceBanner) presenceBanner.hidden = true;
    // CADS-webconference-demo#80: identityMismatchDetected is a plain
    // module-level `let` -- it resets to false on every page load, so it
    // can only ever stop a SECOND timer within the SAME page lifetime, not
    // across a reload. If the mismatch is persistent (the gate session
    // stays genuinely unstable rather than a one-off drift -- live-reported:
    // this recurred for the same user even across manual reloads before
    // 05fe090 existed), the previous unconditional 4s auto-reload had
    // nothing stopping it from reloading into the SAME mismatch, reloading
    // again, forever -- turning the fix meant to remove one manual click
    // into an involuntary reload hammer: unusable tab, real battery/CPU
    // cost on a backgrounded-but-alive mobile tab. sessionStorage survives
    // a reload (unlike this module-level flag), so it's the right place for
    // a marker THAT auto-reload just happened -- checked before scheduling
    // another one.
    const RELOAD_LOOP_WINDOW_MS = 60000;
    const lastReloadAt = Number(sessionStorage.getItem('ct-webconference-last-mismatch-reload') || 0);
    const reloadedRecently = Date.now() - lastReloadAt < RELOAD_LOOP_WINDOW_MS;
    if (reloadedRecently) {
      log('identity mismatch detected again shortly after an auto-reload -- not reloading again automatically (would loop); sign out and back in if this persists');
      if (mismatchBanner) {
        const span = mismatchBanner.querySelector('span');
        if (span) span.textContent = t("Your saved login doesn't match your current session, even after reloading. Your login session may be unstable -- try signing out and back in.");
        mismatchBanner.hidden = false;
      }
      return;
    }
    if (mismatchBanner) mismatchBanner.hidden = false;
    log('identity mismatch detected (saved identity no longer matches the current gate session) -- reload required, will not self-resolve by retrying; auto-reloading shortly');
    // CADS-webconference-demo (live-reported): unlike the transient-network
    // banners, a mismatch has exactly one fix (reload) with no ambiguity --
    // there's no "maybe it recovers on its own" case to wait out, so making
    // the user find and click the button themselves is a pointless extra
    // step, not a safety margin. Auto-reloads after a few seconds (enough
    // to actually read the message first); the button stays for an
    // immediate manual reload too.
    sessionStorage.setItem('ct-webconference-last-mismatch-reload', String(Date.now()));
    setTimeout(() => location.reload(), 4000);
    return;
  }
  if (identityMismatchDetected) return; // sticky -- see comment above, don't let a later generic failure/success touch the other banners
  const banner = document.getElementById('conn-trouble-banner');
  if (banner) banner.hidden = apiConsecutiveFailures < 3;
}
let bridgeAnswers = true; // even an error is an answer; without one it is the own internet, as far as anybody can tell here
const noInternet = () => !navigator.onLine || !bridgeAnswers;

// CADS-webconference-demo#38 (finding 3): the six independent background
// polls (heartbeat/incoming/contacts/access-requests/contact-requests/
// background-delivery sweep) all used to fire at full fixed cadence
// regardless of whether the bridge was reachable -- during a sustained
// outage that's ~0.9 req/s of guaranteed-failing requests until the bridge
// recovers or the tab closes. Rather than a full poller-coordinator object,
// this reuses the outage signal finding 1 already maintains: once 3+
// consecutive api() failures are showing the "connection trouble" banner,
// each poll's own next tick backs off (capped at 60s) instead of a real
// coordinator with per-poller state -- deliberately the smaller of the two
// shapes, since the outage is already visible to the user via the banner;
// this only reduces wasted request volume during it. setTimeout recursion
// rather than setInterval also means a slow/hung fn() can't overlap itself
// (setInterval's own latent risk) -- fn is always fire-and-forget here
// (each caller's own .catch(()=>{})), so that shift in effective cadence
// is negligible. Auto-resets to base cadence the moment apiConsecutiveFailures
// next reaches 0 (the next successful call), no manual un-backoff needed.
//
// In the family app a page nobody has seen for a minute rests: a push wakes the device for whatever matters. The dialer
// says when that holds. The timers go on, so that the questions start again as soon as it does not. always: never rests.
const REST_AFTER_MS = 60000;
let mayRest = () => false;
const setMayRest = (fn) => { mayRest = fn; };
let hiddenSince = document.hidden ? Date.now() : 0;
const missedPolls = new Set();
document.addEventListener('visibilitychange', () => {
  hiddenSince = document.hidden ? Date.now() : 0;
  if (document.hidden) return;
  const due = [...missedPolls];
  missedPolls.clear();
  if (!identityMismatchDetected) due.forEach((fn) => fn());
});
const resting = () => !!hiddenSince && Date.now() - hiddenSince >= REST_AFTER_MS && mayRest();
function pollEvery(fn, baseMs, { always = false } = {}) {
  const tick = () => {
    // CADS-webconference-demo#72: a detected identity mismatch is terminal
    // (see noteApiResult's comment) -- backing off the cadence like a
    // transient outage still means every one of the six background pollers
    // keeps firing a doomed 403 forever, just slower. Stop rescheduling
    // entirely once it's known; the banner already told the user a reload
    // is what fixes this, retrying can't.
    if (identityMismatchDetected) return;
    if (!always && resting()) missedPolls.add(fn);
    else { missedPolls.delete(fn); fn(); }
    const down = apiConsecutiveFailures >= 3;
    const next = down ? Math.min(baseMs * 4, 60000) : baseMs;
    setTimeout(tick, next);
  };
  setTimeout(tick, baseMs);
}

// Never throws -- a network blip, a dropped connection, or a non-JSON error
// page all collapse to `{ error: '...' }` instead of an unhandled rejection
// that would otherwise leave whatever UI state was set right before this
// call (e.g. "Connecting…") stuck forever with no way forward. A non-2xx
// response no longer silently returns as if it were a success (#38 finding
// 1): the body is still returned as-is when it already carries its own
// `error` (e.g. the bridge's own `{error:"admin only"}`), but always gets
// `_status` set so a caller can distinguish "the bridge said no" from "the
// bridge is unreachable" without re-deriving it from response shape.
async function api(path, opts) {
  const signal = timeLimit(path.startsWith('/sync/') ? 300000 : 45000); // the bridge itself may need 40 s for /attest
  try {
    const resp = await fetch(`/api${path}`, {
      method: opts?.body ? 'POST' : 'GET',
      headers: opts?.body ? { 'content-type': 'application/json' } : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
      signal,
    });
    bridgeAnswers = true;
    const body = await resp.json().catch((e) => { if (signal?.aborted) throw e; return {}; });
    if (!resp.ok) {
      if (!body.error) body.error = `http ${resp.status}`;
      body._status = resp.status;
    }
    noteApiResult(resp.ok, body);
    return body;
  } catch (e) {
    bridgeAnswers = false;
    noteApiResult(false);
    return { error: `network error: ${e.message || e}` };
  }
}

async function pollCallStatus(channel, { onDone, timeoutMs = 15000, intervalMs = 1000, shouldAbort }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Checked before each round-trip so a caller-initiated Cancel (which
    // updates its own UI directly) stops this loop without racing onDone.
    if (shouldAbort && shouldAbort()) return;
    // api() no longer throws, so a single failed poll (transient network
    // blip) just retries on the next tick instead of aborting the whole
    // ringing/registration wait with an unhandled rejection.
    const { status } = await api(`/call-status?channel=${channel}`);
    if (status?.state === 'accepted_and_registered') return onDone(true, status);
    if (status?.state === 'pending_core_credential') return onDone(false, status);
    if (status?.state === 'declined') return onDone(false, status);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return onDone(false, { state: 'timeout' });
}

function startCallFromIdentity(identity, { role, channel, grant, ws, transport, peerEmail }) {
  // CADS-webconference-demo#63: the ONLY places that persist a contact were
  // the Requests-tab "Add" button, the block-list "Unblock" button, and the
  // "add a contact by email" search form -- placing or accepting a CALL
  // (this function, the single choke point for both the caller's dialForm
  // submit and the callee's #btn-accept) never touched myContacts at all.
  // A user who invites someone by calling them, or accepts an incoming
  // call, ended up with no durable contact record on either side -- lost on
  // the next reload/session, and the relationship had to be re-established
  // from scratch every time. On-attempt (here, before the reload) rather
  // than gated on the call actually connecting: simpler and more
  // messenger-like ("I called/answered this person" is itself the
  // relationship-forming act), matching how the search-form's own add
  // already works (adds immediately, not contingent on them ever replying).
  // myContacts.add is idempotent (Set-based dedup in localSetFor), so this
  // is safe to call on every call attempt without growing unbounded.
  // Marked as 'call': nobody has decided yet that this person may reach the child, see localSetFor.
  if (peerEmail && myContacts && !blockedEmails?.has(peerEmail)) myContacts.add(peerEmail, 'call');
  // CADS-webconference-demo#13: holderPriv/noisePriv deliberately left out
  // of this URL -- see run()'s matching comment for why (localStorage
  // recovery via myEmail instead). myEmail is unconditional rather than
  // peerEmail-gated, since it's load-bearing for that recovery on every
  // in-app call, not just an optional chat-store-keying nicety.
  //
  // Live-reported: myEmail/peerEmail used to travel as plain query-string
  // params alongside ws/grant/role -- real PII sitting in the address bar,
  // browser history, and anywhere this URL might get copied, shared, or
  // screenshotted (confirmed live: exactly that happened). Neither value
  // is actually NEEDED in the URL for this reload -- it's the SAME browser
  // tab reloading into itself, so sessionStorage (scoped to this one tab,
  // cleared when it closes, never rendered in the address bar or written
  // to browser history) carries them across it just as reliably. run()'s
  // own comment has the read-back side; it falls back to a URL param only
  // for a manually-built/CLI call link, which has no prior in-tab session
  // to have stashed anything in ahead of time -- that sharing mechanism is
  // unaffected.
  // sessionStorage failing (rare -- some private-browsing modes) would
  // silently lose myEmail, which run() needs to recover holderPriv/
  // noisePriv from localStorage on the other side of the reload (see its
  // own comment) -- falling back to the URL in that one case is strictly
  // better than a broken call, and still closes the leak for the normal
  // (storage-available) case, which is the overwhelming majority of them.
  let stashedOk = false;
  try {
    sessionStorage.setItem('ct-webconference-call-emails', JSON.stringify({ myEmail: identity.email, peerEmail: peerEmail || null }));
    stashedOk = true;
  } catch (_) {}
  const params = new URLSearchParams({ ws, grant, role });
  if (!stashedOk) params.set('myEmail', identity.email);
  if (transport === 'channel') params.set('transport', 'channel');
  // peerEmail alone stays optional/chat-store-keying-only, same as before.
  if (!stashedOk && peerEmail) params.set('peerEmail', peerEmail);
  location.search = params.toString(); // reload into the call screen -- keeps run() as the single entry point
}

// ============ Local contacts / block list / privacy setting ============
// Purely client-side (localStorage), scoped per identity like chatStore's
// Lamport clock -- distinct from BOTH presence (/api/contacts: who's
// actually online right now) and the tunnel's login allow-list (who's
// PERMITTED to authenticate at all). This is MY OWN curated "people I
// actually talk to" list. Adding someone here also grants them login
// access (see msgSearchForm's submit handler below) -- from the user's
// side these were never two different actions, just two different admin
// surfaces for the same intent. Removing/blocking, deliberately, does NOT
// revoke that access -- it only changes what *I* see; a real access-revoke
// stays a separate, explicit action (the "Revoke someone's login access"
// panel in the menu), since conflating "I don't want to see them" with
// "they may never log in again" would be a much bigger, easy-to-regret
// action to hide behind a small ✕.
// CADS-webconference-demo#87: entries are {present, ts} pairs, not a plain
// array -- a plain set union can't represent DELETION, so a stale remote
// sync state that still has an email A removed would resurrect it on merge.
// A tombstone (present:false, ts:<removal time>) lets remove() win over an
// older add() the same way a newer add() wins over an older remove() --
// last-write-wins per email, symmetric in both directions. Public API
// (all/has/add/remove) is unchanged so existing call sites don't need to
// change; merge() is new, used only by the sync loop.
//
// `by: 'call'` marks a contact that only exists because a call was answered. It counts everywhere except in the kids' mode:
// there it is as if the person were unknown, until a grown-up adds or pins them, which writes the entry without the mark.
function localSetFor(kind, email) {
  const key = `ct-webconference-${kind}:${email.toLowerCase()}`;
  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || '{"entries":{}}');
      if (Array.isArray(raw)) {
        // Migrate the pre-#87 plain-array format transparently: every
        // existing email becomes present, stamped "now" -- there's no real
        // historical timestamp for legacy entries, and "now" is the safe
        // default (it can only ever look too-recently-added, never
        // wrongly lose to an older remote tombstone it has no way to know
        // about).
        const entries = {};
        for (const e of raw) entries[e.toLowerCase()] = { present: true, ts: Date.now() };
        return { entries };
      }
      return raw && raw.entries ? raw : { entries: {} };
    } catch (_) {
      return { entries: {} };
    }
  }
  function save(state) {
    localStorage.setItem(key, JSON.stringify(state));
  }
  const counts = (entry) => !!entry?.present && !(entry.by === 'call' && kidMode());
  function put(e, entry) {
    const state = load();
    const known = state.entries[e.toLowerCase()];
    if (entry.by && known?.present) return;
    // Later than what is there, even if another device's clock is fast: otherwise the next sync would undo this.
    state.entries[e.toLowerCase()] = { ...entry, ts: Math.max(Date.now(), (Number(known?.ts) || 0) + 1) };
    save(state);
  }
  return {
    all() {
      const { entries } = load();
      return Object.keys(entries).filter((e) => counts(entries[e]));
    },
    has: (e) => counts(load().entries[e.toLowerCase()]),
    // Whether somebody has decided this, and not only a call.
    chosen(e) {
      const entry = load().entries[e.toLowerCase()];
      return !!entry?.present && entry.by !== 'call';
    },
    add: (e, by) => put(e, { present: true, ...(by && { by }) }),
    remove: (e) => put(e, { present: false }),
    entriesRaw() {
      return load().entries;
    },
    // Last-write-wins merge against a remote {email: {present, ts}} map,
    // used by the sync loop -- whichever side (local or remote) has the
    // newer ts for a given email wins; a tie keeps the local value.
    merge(remoteEntries) {
      const state = load();
      for (const [email, remote] of Object.entries(remoteEntries || {})) {
        if (!Number.isSafeInteger(remote?.ts)) continue;
        const local = state.entries[email];
        if (!local || remote.ts > local.ts) {
          state.entries[email] = remote;
        }
      }
      save(state);
    },
  };
}

// CADS-webconference-demo#54: contacts showed only the raw email with no
// way to label them -- a real gap versus any basic messenger. Local-only
// (same trust/durability tier as myContacts/blockedEmails above -- this
// identity's own private labels, never sent to the bridge or the peer),
// keyed the same way localSetFor's own storage key is.
function nameMapFor(email) {
  const key = `ct-webconference-names:${email.toLowerCase()}`;
  function all() {
    try {
      return JSON.parse(localStorage.getItem(key) || '{}');
    } catch (_) {
      return {};
    }
  }
  return {
    get(e) {
      return all()[e.toLowerCase()] || null;
    },
    set(e, name) {
      const map = all();
      const trimmed = (name || '').trim();
      if (trimmed) map[e.toLowerCase()] = trimmed;
      else delete map[e.toLowerCase()]; // empty name clears the label, falls back to the email
      localStorage.setItem(key, JSON.stringify(map));
    },
  };
}
let myContacts = null;
// Live-requested: which of myContacts show up as large tiles in simple mode
// (see renderSimpleScreen) -- same localSetFor('<kind>', email)
// storage mechanism myContacts itself already uses (add/remove/has/all,
// tombstone-based merge), just a different `kind` string, no new storage
// code needed. Instantiated alongside myContacts in runDialer.
let simplePins = null;
let myNames = null;
let blockedEmails = null;
let onlyAcceptFromContacts = false;
let myEmail = null; // set once in runDialer -- the logged-in identity's own email
let myIdentity = null; // set once in runDialer -- full identity object (needed by background delivery, which lives outside runDialer's own closure)
// CADS-webconference-demo#91: ES module imports are read-only from the
// importing side -- runDialer (still in app.js until a later dialer.js
// cycle) needs to actually ASSIGN these on login/logout, not just read
// them, so a plain live-binding export (which works fine for read-only
// consumers like sync.js/messenger-ui.js) isn't enough here. These setters
// are the minimal, necessary way to let app.js mutate this module's own
// state -- not a design embellishment, this app is genuinely broken
// without them (an imported binding can't be assigned to directly).
function setMyEmail(v) { myEmail = v; }
function setMyIdentity(v) { myIdentity = v; }
function setMyContacts(v) { myContacts = v; }
function setSimplePins(v) { simplePins = v; }
function setMyNames(v) { myNames = v; }
function setBlockedEmails(v) { blockedEmails = v; }
function setOnlyAcceptFromContacts(v) { onlyAcceptFromContacts = v; }
// How a person is called everywhere on the screen.
function nameOf(email) { return myNames?.get(email) || email; }
// Whom tiles and start codes may call. Always asked, not only cleaned up when somebody is blocked or removed here: the
// same done on another paired device arrives by sync and never touches the pins.
function mayCall(email) { return myContacts.has(email) && !blockedEmails.has(email); }

// Non-contact incoming attempts held for review instead of ringing
// immediately (only populated when onlyAcceptFromContacts is on) -- see
// showIncoming's gating logic. In-memory only: a real "missed request"
// notification that outlives a reload would need server-side storage this
// bridge doesn't have; this is deliberately a same-session convenience,
// not pretended to be more durable than it is.
let pendingRequests = [];

// ============ Contacts / address book ============
// The list itself is now MY CONTACTS (myContacts, local), not raw presence
// -- /api/contacts (presence) is only consulted to annotate each contact's
// online/offline status, not to decide who's shown at all.
// CADS-webconference-demo#38 (finding 4): called from a 5s setInterval AND
// directly after almost every user action (send, open conversation, add/
// remove contact...) without awaiting/serializing either. On a slow network
// -- where the earlier /contacts round-trip is still in flight when the
// next trigger fires -- multiple overlapping calls raced renderContacts's
// own clear-and-rebuild of the list DOM, and each one recomputed the same
// currentConversationEmail status independently. Callers that DO await
// refreshContacts() (e.g. openConversation) still need a real completion
// signal, not a silent no-op, so an in-flight overlap joins the SAME
// promise instead of being dropped.
let refreshContactsInFlight = null;
// From the last /contacts answer: email -> would a call reach them, because they are here or because their phone rings.
let reachable = new Map();
const canReach = (email) => reachable.get(email);
function showPresence(there) {
  convStatus.textContent = there ? t('reachable') : t('not reachable right now');
  convStatus.dataset.online = there ? '1' : '0';
}
async function refreshContacts() {
  if (refreshContactsInFlight) return refreshContactsInFlight;
  refreshContactsInFlight = doRefreshContacts();
  try {
    await refreshContactsInFlight;
  } finally {
    refreshContactsInFlight = null;
  }
}
async function doRefreshContacts() {
  const mine = myContacts.all();
  // CADS-webconference-demo#11: scoped to exactly the emails this call
  // needs presence for -- see the endpoint's own comment for why. Already
  // bounded by MY OWN contact list, not by total account count -- this
  // poll's cost is O(my contacts), the same regardless of how many other
  // accounts exist on the server, so it stays cheap even at a very large
  // total user count.
  const resp = mine.length ? await api(`/contacts?emails=${encodeURIComponent(mine.join(','))}`) : { contacts: [] };
  reachable = new Map((resp.error ? [] : resp.contacts || []).map((c) => [c.email, !!(c.online || c.reachable)]));
  const contacts = mine.map((email) => ({ email, online: canReach(email) || false }));
  await renderContacts([...contacts, ...listedGroups().map((group) => ({ email: group.address, group, online: false }))]);
  // Reuses this SAME already-scoped presence fetch, same "no second poll"
  // reasoning as the open-conversation-header reuse just below -- simple
  // mode's tiles are a subset (simplePins) of the same myContacts/presence
  // data, at zero extra request cost.
  renderSimpleScreen(contacts);
  renderRequests();
  const photos = photosFor(myEmail).all();
  const bigCards = mapFor('cards', myEmail).all();
  shareContacts({
    contacts: mine.map((email) => ({ email, name: myNames?.get(email) || '', photo: photos[email], card: bigCards[email] ? true : undefined })),
    blocked: blockedEmails ? blockedEmails.all() : [],
    onlyContacts: onlyAcceptFromContacts || kidMode(),
    kid: kidMode(),
    groups: rulesForApp(),
  });
  // The open conversation's own header used to be set once, in
  // openConversation(), and never touched again -- if the peer's presence
  // changed while you kept that conversation open, the header just sat
  // there stale (confirmed live: still showed "offline" 7+ seconds after
  // the peer had genuinely come online and started heartbeating). Reusing
  // this SAME already-scoped poll instead of adding a second one -- the
  // open conversation's peer is always a contact (openConversation is only
  // ever reached from the contacts list), so its presence is already in
  // the map above at zero extra request cost.
  if (reachable.has(currentConversationEmail)) showPresence(canReach(currentConversationEmail));
}

// Renders the chat list (messenger-row: avatar, name, last-message preview,
// timestamp, online dot, + chat/call/remove action icons) -- a real chat
// list, not a bare directory. Pulls the last message per contact from
// chatStore (if one exists yet) so a contact you've actually talked to
// shows a preview, same as any real messenger; a contact with no history
// yet just shows online/offline.
let lastRendered = '';
function previewOf(last, group) {
  if (last.corrupted) return t('⚠ this message could not be decrypted');
  if (group && last.from === 'peer' && !authorShown(last.author)) return t('Hidden: a message from {name}, who is not one of your contacts.', { name: authorName(last.author) });
  const type = last.fileMimeType || '';
  const summary = last.kind === 'file' // #50: a file has no text
    ? (type.startsWith('audio/') ? `🎤 ${t('Voice message')}` : `${type.startsWith('image') ? '📷' : type.startsWith('video') ? '🎬' : '📎'} ${last.fileName || t('file')}`)
    : last.text;
  if (last.from !== 'me') return group ? `${authorName(last.author)}: ${summary}` : summary;
  const waiting = last.of ? last.todo?.length >= last.of : last.pending;
  return `${waiting ? '🕓' : '✓'} ${summary}`;
}
// The list is drawn every few seconds, so the messages are only counted when something has changed.
const counted = new Map();
async function countUnread({ email, last, group }, since) {
  const key = `${myEmail} ${last.seq} ${last.ts} ${since} ${group ? group.members.length : ''}`;
  if (counted.get(email)?.key === key) return counted.get(email).count;
  const rows = await dialerChatStore.unreadSince(email, since).catch(() => []);
  const count = Math.max(1, rows.filter((m) => !group || !m.author || authorShown(m.author)).length);
  counted.set(email, { key, count });
  return count;
}
// `contacts` also has the groups: {email: address, group}
async function renderContacts(contacts) {
  const rows = await Promise.all(contacts.map(async ({ email, online, group }) => ({
    email, online, group, missed: missedAt(email), name: group ? group.name : nameOf(email), muted: !!group && isMuted(email),
    last: dialerChatStore ? await dialerChatStore.lastMessage(email) : null,
  })));
  if (myEmail) {
    const marks = readMarks();
    for (const row of rows) {
      if (!marks.isUnread(row.last) || (row.group && !authorShown(row.last.author))) continue;
      if (row.email === currentConversationEmail && document.visibilityState === 'visible') marks.markRead(row.last);
      else row.unread = await countUnread(row, marks.readUntil(row.email));
    }
  }
  const latest = (r) => Math.max(r.last?.ts || 0, r.missed || 0);
  rows.sort((a, b) => latest(b) - latest(a));
  // Redrawing under a finger loses the tap, and this runs every 5 s.
  const state = JSON.stringify([rows, currentConversationEmail, new Date().toDateString()]);
  if (state === lastRendered) return;
  lastRendered = state;
  contactsEmpty.hidden = rows.length > 0;
  const rendered = [];
  for (const { email, online, group, name, muted, last, unread, missed } of rows) {
    const li = document.createElement('li');
    li.dataset.email = email;
    li.dataset.name = name;
    li.dataset.online = online ? '1' : '0';
    if (email === currentConversationEmail) li.classList.add('active');
    if (unread) li.classList.add('unread');
    if (missed) li.classList.add('missed');
    const avatar = document.createElement('div');
    avatar.className = 'contact-avatar';
    avatar.textContent = group ? group.emoji : (name[0] || '?').toUpperCase();
    const body = document.createElement('div');
    body.className = 'msg-row-body';
    const top = document.createElement('div');
    top.className = 'msg-row-top';
    const nameEl = document.createElement('div');
    nameEl.className = 'msg-row-name';
    // CADS-webconference-demo#54: shows the display name if one's been set
    // (myNames, local-only -- see nameMapFor's own comment), the raw email
    // otherwise -- exactly the same fallback openConversation's header uses.
    nameEl.textContent = muted ? `${name} 🔕` : name;
    top.appendChild(nameEl);
    const preview = document.createElement('div');
    preview.className = 'msg-row-preview';
    preview.textContent = t('No messages yet');
    // CADS-webconference-demo#159: lastMessage() reads one row, not the whole conversation; this runs on a 5s poll.
    if (last) {
      const time = document.createElement('span');
      time.className = 'msg-row-time';
      time.textContent = formatMsgTime(last.ts);
      top.appendChild(time);
      if (unread) {
        const count = document.createElement('span');
        count.className = 'msg-row-count';
        count.textContent = unread > 99 ? '99+' : unread;
        count.setAttribute('aria-label', unread === 1 ? t('1 new message') : t('{count} new messages', { count: count.textContent }));
        top.appendChild(count);
      }
      preview.textContent = previewOf(last, group);
    }
    body.append(top);
    if (missed) {
      const line = document.createElement('div');
      line.className = 'msg-row-missed';
      line.textContent = t('📞 Missed call, {time}', { time: formatMsgTime(missed) });
      body.append(line);
    }
    body.append(preview);

    const actions = document.createElement('div');
    actions.className = 'msg-row-actions';
    const callBtn = document.createElement('button');
    callBtn.type = 'button';
    callBtn.setAttribute('aria-label', t('Call {name}', { name }));
    callBtn.textContent = '📹';
    callBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      callContact(email);
    });
    // for a mouse; a finger holds the row instead (app.js)
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'more';
    moreBtn.setAttribute('aria-label', t('More for {name}', { name }));
    moreBtn.textContent = '⋯';
    moreBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      showContactActions(email);
    });
    actions.append(...(group ? [] : [callBtn]), moreBtn);

    li.append(avatar, body, actions);
    li.addEventListener('click', () => openConversation(email));
    rendered.push(li);
  }
  contactsList.replaceChildren(contactsEmpty, ...rendered);
  filterContacts();
}

function callContact(email) {
  openConversation(email).then(() => dialForm.requestSubmit());
}

function filterContacts() {
  const wanted = msgSearchInput.value.trim().toLowerCase();
  for (const li of contactsList.querySelectorAll('li[data-email]')) {
    const { email, name } = li.dataset;
    li.classList.toggle('filtered', !`${isGroup(email) ? '' : email} ${name}`.toLowerCase().includes(wanted));
  }
}

function showContactActions(email) {
  if (isGroup(email)) { showGroupActions(email); return; }
  const name = nameOf(email);
  const pinned = simplePins?.has(email) ?? false;
  const known = myContacts.has(email);
  showActions(name, [
    currentConversationEmail !== email && { icon: '💬', label: t('Open chat'), run: () => openConversation(email) },
    { icon: '📹', label: t('Video call'), run: () => callContact(email) },
    myNames && {
      icon: '✎', label: t('Rename'), run: () => { // the name stays on this device (see nameMapFor)
        const next = prompt(t('Name for {email}:', { email }), myNames.get(email) || '');
        if (next === null) return;
        myNames.set(email, next);
        if (currentConversationEmail === email) convName.textContent = nameOf(email);
        refreshContacts();
      },
    },
    simplePins && {
      icon: '📌', label: pinned ? t('Remove from the simple view') : t('Show in the simple view'),
      run: () => {
        if (pinned) simplePins.remove(email);
        else {
          simplePins.add(email);
          if (known) myContacts.add(email); // now somebody has decided it
        }
        refreshContacts();
      },
    },
    pinned && {
      icon: '💌', label: mapFor('cards', myEmail).get(email) ? t("In kids' mode: no longer show messages large") : t("In kids' mode: show new messages large, once"),
      run: () => {
        const big = mapFor('cards', myEmail);
        big.set(email, big.get(email) ? null : 1);
        refreshContacts();
      },
    },
    { icon: '🖼', label: t('Choose a photo'), run: () => choosePhoto(email) },
    photosFor(myEmail).get(email) && { icon: '✖', label: t('Remove the photo'), run: () => { photosFor(myEmail).set(email, null); refreshContacts(); } },
    pinned && inFamilyApp && {
      icon: '🏠', label: t('Start code for the tablet\'s home page'), run: async () => {
        const code = startCodesFor(myEmail).of(email);
        const copied = await navigator.clipboard.writeText(code).then(() => true, () => false);
        showAlertOverlay({
          title: t('Start code for {name}', { name }),
          body: `${code}\n\n${copied ? `${t('Copied.')} ` : ''}${t("Whoever has this code can start a call to {name} from this tablet in kids' mode. It does nothing on other devices.", { name })}`,
        });
      },
    },
    {
      icon: '🚫', label: t('Block'), danger: true, run: async () => {
        if (!await showConfirmOverlay({ title: t('Block {name}?', { name }), body: t('They can no longer call or write to you. You can undo this in the settings.'), confirmLabel: t('Block') })) return;
        blockedEmails.add(email);
        myContacts.remove(email);
        simplePins?.remove(email);
        renderBlockedList();
        if (currentConversationEmail === email) closeConversation();
        refreshContacts();
      },
    },
    known && {
      icon: '🗑', label: t('Remove contact'), danger: true, run: async () => {
        if (!await showConfirmOverlay({ title: t('Remove {name}?', { name }), body: t('They disappear from your list. Your chat is kept and comes back if you add them again.'), confirmLabel: t('Remove') })) return;
        myContacts.remove(email);
        simplePins?.remove(email);
        if (currentConversationEmail === email) closeConversation();
        refreshContacts();
      },
    },
  ]);
}

// Until when each chat has been read, on this device. Chats from before this existed count as read.
// The photo stays on this device, like the name.
function choosePhoto(email) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = async () => {
    if (!input.files[0]) return;
    try {
      photosFor(myEmail).set(email, await photoFromFile(input.files[0]));
      refreshContacts();
    } catch (e) {
      log(`photo not usable: ${e.message || e}`);
      showAlertOverlay({ title: t('This photo does not work'), body: t('Please choose another picture.') });
    }
  };
  input.click();
}

function readMarks() {
  const key = `ct-webconference-read:${myEmail.toLowerCase()}`;
  let marks = null;
  try { marks = JSON.parse(localStorage.getItem(key)); } catch (_) {}
  const save = () => localStorage.setItem(key, JSON.stringify(marks));
  if (!marks) { marks = { since: Date.now(), peers: {} }; save(); }
  return {
    readUntil: (email) => marks.peers[email.toLowerCase()] || marks.since,
    isUnread(last) { return last?.from === 'peer' && last.ts > this.readUntil(last.peerEmail); },
    markRead: (last) => { marks.peers[last.peerEmail] = last.ts; save(); },
  };
}

// ============ Simple mode (large-button tiles for pinned contacts) =======
// Live-requested large-button call screen for kids/grandparents. `contacts`
// is the SAME {email,online}[] doRefreshContacts already fetched for the
// normal contacts list -- filtered here to simplePins, not a second fetch.
// Harmless to call even while #simple-screen is hidden (just writes to DOM
// nobody's looking at yet), same "safe on a hidden screen" reasoning this
// consolidation already relies on elsewhere (e.g. camera.js's
// btnSwitchCamera.hidden write from inside getLocalMedia).
let lastTiles = '';
function renderSimpleScreen(contacts) {
  if (!simpleTiles) return; // defensive -- only null if index.html's markup is missing
  const pinned = simplePins ? simplePins.all().filter(mayCall) : [];
  const groups = shownGroups();
  const byEmail = new Map(contacts.map((c) => [c.email, c.online]));
  // Redrawing under a finger loses the tap, see renderContacts.
  const photos = photosFor(myEmail).all();
  const state = JSON.stringify([
    pinned.map((email) => [email, nameOf(email), photos[email.toLowerCase()], byEmail.get(email), missedAt(email)]),
    groups.map((g) => [g.address, g.name, g.emoji, hasNews(g.address)]),
  ]);
  if (state === lastTiles) return;
  lastTiles = state;
  // simple-practice-btn is a SIBLING of #simple-tiles (see index.html), not a
  // child -- this container only ever holds dynamically-rendered pinned-
  // contact tiles, safe to fully clear every render.
  simpleTiles.textContent = '';
  simpleTilesEmpty.hidden = pinned.length + groups.length > 0;
  for (const email of pinned) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'simple-tile';
    const dot = document.createElement('span');
    dot.className = 'simple-tile-online-dot';
    dot.dataset.online = byEmail.get(email) ? '1' : '0';
    const photo = photosFor(myEmail).get(email);
    const icon = portrait('👤', photo, 'simple-tile-icon');
    const name = document.createElement('span');
    name.className = 'simple-tile-name';
    // Same fallback as the normal contacts list -- the display name if one's
    // been set (nameMapFor, e.g. "Mama"/"Papa"), the raw email otherwise.
    name.textContent = nameOf(email);
    tile.append(dot, icon, name);
    const missed = missedAt(email);
    if (missed) {
      const mark = document.createElement('span');
      mark.className = 'simple-tile-missed';
      mark.textContent = '📞';
      tile.append(mark);
    }
    tile.setAttribute('aria-label', t(missed ? 'Call {name}, has called' : 'Call {name}', { name: name.textContent }));
    // With its own calling screen: the call note and "Cancel call" are in the messenger, which this view hides.
    tile.addEventListener('click', () => kidCall(email));
    simpleTiles.appendChild(tile);
  }
  for (const { address, name, emoji } of groups) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'simple-tile simple-tile-group';
    tile.dataset.group = address;
    tile.toggleAttribute('data-news', hasNews(address));
    const icon = document.createElement('span');
    icon.className = 'simple-tile-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = emoji;
    const label = document.createElement('span');
    label.className = 'simple-tile-name';
    label.textContent = name;
    tile.append(icon, label);
    tile.setAttribute('aria-label', t('Open {name}', { name }));
    tile.addEventListener('click', () => openPost({ address }));
    simpleTiles.appendChild(tile);
  }
}

// ============ Requests (non-contact incoming attempts, held for review) ==
const waitingRequest = document.getElementById('waiting-request');
let lastRequests = '';
function renderRequests() {
  const waiting = pendingRequests.map((r) => r.email).filter((email) => !myContacts.has(email));
  const state = JSON.stringify(waiting.map((email) => [email, nameOf(email)]));
  if (state === lastRequests) return; // redrawing under a finger loses the tap, see renderContacts
  lastRequests = state;
  requestsList.replaceChildren(requestsEmpty, ...waiting.map(requestRow));
  requestsEmpty.hidden = waiting.length > 0;
  requestsBadge.hidden = waiting.length === 0;
  requestsBadge.textContent = String(waiting.length);
  // The first one also stands above the chats: not everybody looks behind a second tab.
  waitingRequest.replaceChildren(...waiting.slice(0, 1).map(requestRow));
  waitingRequest.hidden = waiting.length === 0;
}
function requestRow(email) {
  const li = document.createElement('li');
  const avatar = document.createElement('div');
  avatar.className = 'contact-avatar';
  avatar.textContent = (nameOf(email)[0] || '?').toUpperCase();
  const body = document.createElement('div');
  body.className = 'msg-row-body';
  const nameEl = document.createElement('div');
  nameEl.className = 'msg-row-name';
  nameEl.textContent = nameOf(email);
  const note = document.createElement('div');
  note.className = 'msg-row-preview';
  note.textContent = t('Wants to be added to your contacts');
  body.append(nameEl, note);
  const actions = document.createElement('div');
  actions.className = 'msg-request-actions';
  const acceptBtn = document.createElement('button');
  acceptBtn.type = 'button';
  acceptBtn.className = 'accept';
  acceptBtn.textContent = t('Add');
  acceptBtn.addEventListener('click', () => {
    myContacts.add(email);
    pendingRequests = pendingRequests.filter((r) => r.email !== email);
    api('/contact-requests/clear', { body: { email: myEmail, fromEmail: email } }).catch(() => {});
    refreshContacts();
  });
  const declineBtn = document.createElement('button');
  declineBtn.type = 'button';
  declineBtn.className = 'decline';
  declineBtn.textContent = t('Dismiss');
  declineBtn.addEventListener('click', () => {
    pendingRequests = pendingRequests.filter((r) => r.email !== email);
    api('/contact-requests/clear', { body: { email: myEmail, fromEmail: email } }).catch(() => {});
    renderRequests();
  });
  actions.append(acceptBtn, declineBtn);
  li.append(avatar, body, actions);
  return li;
}

// Set while an outgoing call is ringing (placed but not yet accepted/declined/
// registered), cleared once it resolves either way. Lets the Cancel button
// (added alongside /api/cancel) abort pollCallStatus's wait from the outside.
let outgoingChannel = null;
// See setMyEmail's own comment -- same reasoning, app.js needs write access.
function setOutgoingChannel(v) { outgoingChannel = v; }

export {
  readMarks,
  setCallNote,
  noteApiResult,
  noInternet,
  pollEvery, setMayRest,
  api,
  pollCallStatus,
  startCallFromIdentity,
  localSetFor,
  nameMapFor,
  myContacts,
  simplePins,
  myNames,
  blockedEmails,
  nameOf,
  mayCall,
  canReach,
  showPresence,
  onlyAcceptFromContacts,
  myEmail,
  myIdentity,
  pendingRequests,
  refreshContacts,
  doRefreshContacts,
  renderContacts,
  showContactActions,
  filterContacts,
  renderRequests,
  outgoingChannel,
  apiConsecutiveFailures,
  identityMismatchDetected,
  setMyEmail,
  setMyIdentity,
  setMyContacts,
  setSimplePins,
  setMyNames,
  setBlockedEmails,
  setOnlyAcceptFromContacts,
  setOutgoingChannel,
};
