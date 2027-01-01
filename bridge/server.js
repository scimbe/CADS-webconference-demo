// webconference-demo-bridge: a small directory + presence + call-signaling
// service so two browser tabs can find each other by email and place a call
// without any manual ct-video-call-grant/CLI step. Plain Node, zero deps,
// matching CADS-flappy-demo/CADS-cookbook-demo's own bridge convention.
//
// What this holds server-side: the channel OPERATOR's private key (pure
// local ed25519 signing, same as ct-video-call-grant -- never a DNS/TLS
// credential) and an in-memory directory (email -> holder/noise PUBLIC keys
// + last-seen). It never sees or needs anyone's holder/noise PRIVATE key --
// those stay in the browser's localStorage, generated locally.
//
// Real, disclosed trade-off: this bridge (the operator) necessarily learns
// call metadata -- which two emails are connecting, and when -- the same way
// a phone exchange knows who's calling whom. It never sees the call's actual
// audio/video/chat content, which stays end-to-end encrypted exactly as
// without this directory layer.
//
// Registering a freshly-minted channel with the control plane (POST
// /me/channels + .../members) authenticates as the workflow-maintainer
// account. Preferred: CT_OIDC_CLIENT_ID/CT_OIDC_CLIENT_SECRET, a durable
// service-account credential (POST /me/service-accounts) this bridge
// exchanges for a fresh 5-minute bearer token itself, on demand -- doesn't
// expire on its own the way the two fallbacks below do, which is what kept
// breaking real calls ("POST /me/channels -> 401 missing bearer token")
// every few hours whenever a manually-minted credential expired. Fallback
// (only if no service account is configured): CT_OIDC_TOKEN (a raw,
// manually-obtained bearer token) or CT_PORTAL_SESSION_COOKIE (the portal's
// own session cookie value, ~8h TTL -- also the ONLY option for the
// login-allowlist add/remove routes below, which are cookie-only and don't
// accept a bearer token at all, service-account or otherwise).

const http = require('http');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mediaFallbackDecision } = require('./media-fallback.js');
const { createPush } = require('./push.js');
const { createDevicePasses } = require('./device-passes.js');
const { createMailbox, PART_BYTES } = require('./mailbox.js');
const { createReports, who } = require('./reports.js');
const { loadJson, saveJson, isObject, writesFailing } = require('./state-file.js');
const { createSyncStore, mergeEntries, compactRow } = require('./sync-store.js');

// CADS-webconference-demo#30: these three are this bridge's highest-value
// secrets (the operator key can mint grants for any channel; the OIDC
// secret and portal session cookie authenticate as the workflow-maintainer
// account against the control plane) -- all three used to live as plain
// `environment:` entries in the compose file, readable via `docker
// inspect`/`docker compose config`/`/proc/1/environ` by anyone who can
// reach the host or the docker socket. Standard Docker-secrets convention
// (same one the official postgres/mysql images use): if `<NAME>_FILE` is
// set, read the value from that file (a Docker `secrets:` mount lands at
// /run/secrets/<name>, never in `environment:` or `docker inspect`
// output); otherwise fall back to the plain env var, so an operator who
// hasn't migrated to secrets yet isn't broken by this. Full closure needs
// the docker-compose secrets: wiring, not just this read-side support.
function readSecret(name) {
  const filePath = process.env[`${name}_FILE`];
  if (filePath) {
    try {
      return fs.readFileSync(filePath, 'utf8').trim();
    } catch (e) {
      console.error(`bridge: failed to read ${name}_FILE (${filePath}):`, e.message);
      return undefined;
    }
  }
  return process.env[name];
}

// 1: a request without the login gate's X-Gate-Email acts as nobody. Otherwise the bridge believes the address a request
// claims, which is only right for a demo without a login (see identityAllowed).
const REQUIRE_LOGIN = process.env.WEBCONFERENCE_REQUIRE_LOGIN === '1';
if (!REQUIRE_LOGIN) console.warn('bridge: WEBCONFERENCE_REQUIRE_LOGIN is not 1 -- whoever gets here without a login can act as any address');
// CADS-webconference-demo#174: shared with the origin's Caddy, which sends it as X-Proxy-Secret. With it, X-Gate-Email
// counts only on requests that really came through Caddy.
const PROXY_SECRET = (readSecret('WEBCONFERENCE_PROXY_SECRET') || '').trim();
if (!PROXY_SECRET && process.env.WEBCONFERENCE_PROXY_SECRET_FILE) {
  console.error('bridge: WEBCONFERENCE_PROXY_SECRET_FILE is set but gives no secret');
  process.exit(1);
}

// A key that came as a plain variable, as a file only this user can read: on a command line it would be in the process
// list, and in the log whenever the helper fails. -> undefined if there is no key or no place for the file.
let keyDir;
function privateKeyFile(name, key) {
  if (!key) return undefined;
  try {
    if (!keyDir) {
      keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-key-')); // 0700
      process.on('exit', () => fs.rmSync(keyDir, { recursive: true, force: true }));
    }
    const file = path.join(keyDir, name);
    fs.writeFileSync(file, key, { mode: 0o600 });
    return file;
  } catch (e) {
    console.error(`bridge: no private file for the ${name} key (${e.code}) -- it is passed on the command line`);
    return undefined;
  }
}

const LISTEN = process.env.WEBCONFERENCE_BRIDGE_LISTEN || '0.0.0.0:8791';
const CP_URL = process.env.CT_AGENT_CP_URL || 'https://bunsenbrenner.org';
// Derived from CT_AGENT_HOSTNAME -- the SAME variable the agent service is
// given, both ultimately sourced from one value in .env.selfservice. Never a
// separately-specified URL: a prior hardcoded fallback here
// (wss://site-34a13a96.bunsenbrenner.org/ws/channel, this tunnel's OLD
// hostname from before it was rebound to the real one) silently pointed the
// browser at a dead tunnel for hours after the rebind, because nothing forced
// this value to move in lockstep with the agent's own hostname. There is now
// exactly one place this hostname is configured.
const AGENT_HOSTNAME = process.env.CT_AGENT_HOSTNAME;
if (!AGENT_HOSTNAME) {
  console.error('bridge: CT_AGENT_HOSTNAME is required (same value passed to the agent service)');
  process.exit(1);
}
const WS_URL = `wss://${AGENT_HOSTNAME}/ws/channel`;
// Same edge endpoint without the login gate, for account-free games (see handlePlay); the edge still checks every join.
const PLAY_WS_URL = `wss://${AGENT_HOSTNAME}/ws/play`;
const OPERATOR_KEY = readSecret('CT_CHANNEL_OPERATOR_KEY'); // 64-hex private key, from `ct-agent channel operator-init`
// CADS-webconference-demo#30: readSecret() above already supports the
// _FILE convention for reading OPERATOR_KEY into this process's own
// memory -- but mintGrants() below used to pass OPERATOR_KEY inline on
// the child's argv regardless of where it came from, which still put the
// key in /proc/<pid>/cmdline (visible to any same-user process) for the
// duration of every mint call. Kept separately from the read-and-trimmed
// OPERATOR_KEY above so mintGrants can hand the CHILD the file path
// itself (via ct-video-call-grant's own --operator-private-file, which
// reads it in-process) instead of the key value, whenever a file backs
// it. Without a _FILE the key goes into a file of our own, see privateKeyFile.
const OPERATOR_KEY_FILE = process.env.CT_CHANNEL_OPERATOR_KEY_FILE || privateKeyFile('operator', OPERATOR_KEY);
const GRANT_BIN = process.env.CT_VIDEO_CALL_GRANT_BIN || '/usr/local/bin/ct-video-call-grant';
// This tunnel's own portal id (the UUID-ish string in /portal/tunnels/:id/...),
// needed only for the login-allowlist add/remove proxy below -- optional
// because the address book's contact *list* (presence-based) works without it.
const TUNNEL_ID = process.env.WEBCONFERENCE_TUNNEL_ID || '';
const PRESENCE_TTL_MS = 45_000;
const CALL_TTL_MS = 60_000;

// CADS-webconference-demo#18/#133 follow-up: coturn's ephemeral-credential shared
// secret (bunsenbrenner.org, CADS-Tunnel#520) -- HMAC-signs short-lived TURN
// usernames per the standard "REST API for TURN Server" mechanism (RFC-adjacent,
// coturn's own convention), so no static TURN password ever ships to a browser.
// Server-side only, never logged, never returned to a client.
const TURN_SHARED_SECRET = readSecret('TURN_SHARED_SECRET');
const TURN_URLS = (process.env.WEBCONFERENCE_TURN_URLS || 'turn:bunsenbrenner.org:3478?transport=udp,turn:bunsenbrenner.org:3478?transport=tcp')
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);
const TURN_CREDENTIAL_TTL_SECS = 600; // 10 min, per core's recommendation
// How long a call waits for a nominated ICE pair before switching to the
// direct channel (see ice-watchdog.js for why 10s). Clamped client-side to 3-60s.
const ICE_FALLBACK_TIMEOUT_MS = Number(process.env.WEBCONFERENCE_ICE_FALLBACK_TIMEOUT_MS) || 10000;

// CADS-webconference-demo#134 follow-up: aggregate-only ICE outcome telemetry, spec'd
// by core to feed CADS-Tunnel#517-V2's traffic-offload measurement. Deliberately NO
// IPs/candidate details, ever -- only the coarse pair type (host/srflx/relay) and a
// connect-latency sample. In-memory only (no persistence requirement per core); resets
// on every bridge restart, which is fine for a running-average metric like this.
const ICE_OUTCOME_PAIR_TYPES = ['host', 'srflx', 'relay'];
const iceOutcomeCounts = { host: 0, srflx: 0, relay: 0 };
const iceOutcomeReconnectCounts = { host: 0, srflx: 0, relay: 0 };
// Bounded ring buffer of recent latency samples -- enough for a meaningful
// average/min/max/p95 without unbounded growth over a long-running process.
const ICE_OUTCOME_LATENCY_CAP = 500;
const iceOutcomeLatenciesMs = [];

// Who's allowed to revoke someone else's login access. Comma-separated,
// case-insensitive. Empty (unset): nobody, every admin route answers 503 (see
// requireAdmin). The caller is whoever the login gate verified.
const ADMIN_EMAILS = new Set(
  (process.env.WEBCONFERENCE_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);
if (ADMIN_EMAILS.size === 0) {
  console.warn('bridge: WEBCONFERENCE_ADMIN_EMAILS not set -- nobody can admit or remove people (/api/access-requests, /api/allowlist answer 503)');
}

if (TUNNEL_ID && ADMIN_EMAILS.size && !readSecret('CT_PORTAL_SESSION_COOKIE')) {
  console.warn('bridge: CT_PORTAL_SESSION_COOKIE not set -- admitting and removing people will fail here, use the portal');
}

if (!OPERATOR_KEY || !/^[0-9a-f]{64}$/i.test(OPERATOR_KEY)) {
  console.error('bridge: CT_CHANNEL_OPERATOR_KEY (64-hex) is required');
  process.exit(1);
}

// email -> { holderPub, noisePub, lastSeen }
const directory = new Map();
// channel -> { callerEmail, calleeEmail, grantForCaller, grantForCallee, createdAt,
//              callerAttest, calleeAttest, status }
const pendingCalls = new Map();

// toEmail (lowercased) -> [{ fromEmail, createdAt }]. "A adds B as a
// contact" also asks B to add A back -- otherwise A can message/call B
// (allowlist/add already grants B login) while B's own contact list never
// hears about it. The one who added sends it only once, so it is kept on
// disk next to the access requests, see persistContactRequests.
const contactRequests = new Map();
// email (lowercased) -> { email, createdAt }. CADS-webconference-demo#36 --
// someone not yet on the login allow-list asking to be admitted.
// CADS-webconference-demo#41 (finding 3): unlike the maps above, this one is
// mirrored to a single JSON file (ACCESS_REQUESTS_FILE) on every add/
// approve/decline, so a bridge restart no longer silently drops every
// pending request -- the in-memory Map stays the runtime source of truth
// (every read goes through it), the file is only a load-on-boot /
// write-through backup. The admins' phones can be told, see notifyAdmins.
const accessRequests = new Map();
// A state file whose directory the process cannot write to used to fail only as a log line on every later
// persist, so access requests and the sync store silently stopped surviving a restart (seen after the bridge
// image started running as the unprivileged `node` user against an existing, root-owned volume). Check at start
// with a real write and stop with a message that names the directory and the fix.
function assertStateDirWritable(file, what) {
  const dir = path.dirname(path.resolve(file));
  const probe = path.join(dir, `.write-probe-${process.pid}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch (e) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '?';
    console.error(`bridge: cannot start -- the state directory ${dir} (for ${what}: ${file}) is not writable by uid ${uid} (${e.code || e.message}).`);
    console.error('bridge: persisted state would silently be lost on the next restart. Fix the ownership of that directory/volume once:');
    console.error(`bridge:   chown -R ${uid}:${uid} <that directory or volume>   (compose deployments: docker compose ... run --rm webconference-demo-bridge-init)`);
    process.exit(1);
  }
}
const ACCESS_REQUESTS_FILE = process.env.WEBCONFERENCE_ACCESS_REQUESTS_FILE || './access-requests.json';
assertStateDirWritable(ACCESS_REQUESTS_FILE, 'access requests');
for (const entry of loadJson(ACCESS_REQUESTS_FILE, Array.isArray) || []) {
  if (entry && typeof entry.email === 'string') accessRequests.set(entry.email.toLowerCase(), entry);
}
console.log(`loaded ${accessRequests.size} pending access request(s) from ${ACCESS_REQUESTS_FILE}`);
function persistAccessRequests() {
  try {
    saveJson(ACCESS_REQUESTS_FILE, [...accessRequests.values()]);
  } catch (e) {
    console.log(`could not persist access requests to ${ACCESS_REQUESTS_FILE}: ${e.message}`);
  }
}
const CONTACT_REQUESTS_FILE = path.join(path.dirname(ACCESS_REQUESTS_FILE), 'contact-requests.json');
for (const [to, list] of Object.entries(loadJson(CONTACT_REQUESTS_FILE, isObject) || {})) {
  if (Array.isArray(list)) contactRequests.set(to, list.filter((r) => typeof r?.fromEmail === 'string' && Number.isFinite(r.createdAt)));
}
function persistContactRequests() {
  try { saveJson(CONTACT_REQUESTS_FILE, Object.fromEntries(contactRequests)); } catch (e) {
    console.error(`bridge: could not persist contact requests: ${e.message}`);
  }
}
const ACCESS_REQUEST_STALE_MS = 14 * 24 * 60 * 60 * 1000;
function pruneAccessRequests() {
  const before = accessRequests.size;
  for (const [key, r] of accessRequests) if (Date.now() - r.createdAt > ACCESS_REQUEST_STALE_MS) accessRequests.delete(key);
  if (accessRequests.size !== before) persistAccessRequests();
}
pruneAccessRequests();
setInterval(pruneAccessRequests, 3600 * 1000).unref();

// CADS-webconference-demo#87/#88: cross-device sync store. email (lowercased)
// -> { nextRevision, messages: [...], contacts: {entries}, blocked: {entries} }.
//
// This bridge NEVER decrypts or inspects message content -- `messages` rows
// are exactly what chatStore.js already stores locally (conversation, seq,
// from, ts, pending, kind, iv, ciphertext, and the file fields for a file
// row), forwarded here opaquely for another of the SAME identity's devices
// to pull and decrypt with the key only that identity holds (never this
// bridge). `contacts`/`blocked` are the tombstone-aware {present, ts} entry
// maps contacts.js's localSetFor already builds -- merged here with the exact
// same last-write-wins-by-ts rule as the client's own merge(), so the
// server converges to the same state any two directly-syncing clients
// would reach. `messages` uses one MONOTONIC REVISION COUNTER per identity
// (not a per-conversation seq) so a client only needs to remember ONE
// "last seen revision" number to page through every conversation's deltas
// in one pull loop, instead of tracking a cursor per conversation.
//
// Deliberately does NOT cover nameMapFor's per-contact display-name labels
// (out of scope for this pass -- lower-stakes personal labels, not access-
// or security-relevant like contacts/blocklist; flagged in the completion
// comment, not silently dropped).
const SYNC_STORE_FILE = process.env.WEBCONFERENCE_SYNC_STORE_FILE || './sync-store.json';
assertStateDirWritable(SYNC_STORE_FILE, 'the sync store');
assertStateDirWritable(path.join(`${SYNC_STORE_FILE}.d`, 'x'), 'the sync store'); // where sync-store.js keeps the accounts
// CADS-webconference-demo#77's own precedent: unbounded per-identity growth
// here is the exact same shared-storage-exhaustion shape that issue fixed
// client-side -- bounding it server-side too, FIFO-pruned oldest-revision-
// first once exceeded, same reasoning.
const MAX_SYNC_MESSAGES_PER_IDENTITY = 20_000;
// CADS-webconference-demo#160: row COUNT alone doesn't bound total bytes --
// a handful of real file/image attachments (each stored as a JSON number
// array, ~3.5-4x the raw bytes) can still make one identity's state huge
// well under the 20,000-row cap. Tracked incrementally (approxMessageBytes
// below) rather than re-serializing the whole array on every push just to
// check it.
const MAX_SYNC_BYTES_PER_IDENTITY = 100 * 1024 * 1024; // 100MB of JSON-encoded message rows
const syncStore = createSyncStore({ file: SYNC_STORE_FILE });
console.log(`loaded sync state for ${syncStore.size} identit(y/ies)`);
// CADS-webconference-demo#160: pushes are written a moment later and together (sync-store.js), so what is still waiting
// has to be flushed before the process ends. SIGTERM (`docker stop`, every redeploy) and SIGINT end it without an 'exit'
// event unless there is a listener.
process.on('exit', () => syncStore.flush());
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));

// Push devices of the Android family app -- see push.js. Off without a service account.
const PUSH_DEVICES_FILE = process.env.WEBCONFERENCE_PUSH_DEVICES_FILE || './push-devices.json';
const push = createPush({
  serviceAccount: readSecret('WEBCONFERENCE_FCM_SERVICE_ACCOUNT'),
  file: PUSH_DEVICES_FILE,
  apiBase: process.env.WEBCONFERENCE_FCM_API_BASE,
  passValid: (id) => !devicePasses.enabled || devicePasses.list().some((p) => p.id === id),
});
if (push.enabled) assertStateDirWritable(PUSH_DEVICES_FILE, 'push devices');
// Keep the family app signed in after one real login -- see device-passes.js. Off without the variable, which only the
// compose file sets whose Caddyfile also strips a client's own X-Gate-Email and asks /internal/device-pass.
const DEVICE_PASSES_FILE = process.env.WEBCONFERENCE_DEVICE_PASSES_FILE || '';
const devicePasses = createDevicePasses({ file: DEVICE_PASSES_FILE });
if (devicePasses.enabled) assertStateDirWritable(DEVICE_PASSES_FILE, 'device passes');
// Holds encrypted messages and pictures until the recipient opens the client -- see mailbox.js. Off without the variable.
const MAILBOX_DIR = process.env.WEBCONFERENCE_MAILBOX_DIR || '';
if (MAILBOX_DIR) assertStateDirWritable(path.join(MAILBOX_DIR, 'keys.json'), 'mailbox');
const mailbox = createMailbox({ dir: MAILBOX_DIR });
if (mailbox.enabled) {
  setInterval(() => {
    try { mailbox.sweep(); } catch (e) { console.error(`bridge: could not clean up the mailbox: ${e.message}`); }
  }, 3600 * 1000).unref();
}
// Error reports of the clients -- see reports.js. Off without the variable.
const REPORTS_FILE = process.env.WEBCONFERENCE_REPORTS_FILE || '';
if (REPORTS_FILE) assertStateDirWritable(REPORTS_FILE, 'error reports');
const reports = createReports({ file: REPORTS_FILE });
function sweepReports() {
  try { reports.sweep(); } catch (e) { console.error(`bridge: could not clean up the error reports: ${e.message}`); }
}
if (reports.enabled) { sweepReports(); setInterval(sweepReports, 24 * 3600 * 1000).unref(); }
const MAIL_PUSH_TTL_S = 3 * 24 * 3600;
// Tells an open client, and wakes the family app on every device that is registered with one of the recipient's keys.
// tag: names the group to the recipient's app and to nobody else. quiet: nothing to show, a group was changed.
function announceMail(from, { to, tag, quiet }) {
  wsPush(to, { type: 'mail' });
  if (quiet) return;
  for (const holderPub of new Set(mailbox.keysOf(to).map((k) => k.holderPub))) void push.send(to, holderPub, { type: 'mail', from, ...(tag && { tag }) }, MAIL_PUSH_TTL_S);
}

// Tells the administrators' phones that something needs them. Off unless WEBCONFERENCE_ADMIN_NOTICES is 1. Only a keyword
// goes out, the app has the sentence for it; apps that do not know the type ignore it.
// server, disk, backup, ok: from scripts/check-host.sh through /internal/notice. request: somebody wants to be admitted.
const ADMIN_NOTICES = process.env.WEBCONFERENCE_ADMIN_NOTICES === '1';
const HOST_NOTICES = ['server', 'disk', 'backup', 'ok'];
async function notifyAdmins(what) {
  if (!ADMIN_NOTICES) return false;
  const told = await Promise.all([...ADMIN_EMAILS].map((email) => push.sendAll(email, { type: 'notice', what }, MAIL_PUSH_TTL_S)));
  return told.includes(true);
}
// Everybody on the internet can cause this one.
const REQUEST_NOTICE_EVERY_MS = 3600 * 1000;
let requestNoticeAt = 0;
function notifyAccessRequest() {
  if (Date.now() - requestNoticeAt < REQUEST_NOTICE_EVERY_MS) return;
  requestNoticeAt = Date.now();
  void notifyAdmins('request');
}

// A lost device must go silent as well: no more pushes with callers' names, no open presence socket.
// lost: it was locked, not just signed out or in again by its owner, so its key is retired too.
function revokeDevicePasses(match, { lost = false } = {}) {
  const locked = [];
  try {
    return devicePasses.revoke((pass) => {
      if (!match(pass)) return false;
      locked.push(pass);
      push.dropPass(pass.id);
      for (const socket of wsClients.get(pass.email) || []) if (socket.devicePassId === pass.id) socket.destroy();
      return true;
    });
  } catch (e) {
    console.error(`bridge: could not persist a device pass revocation: ${e.message}`);
    return null;
  } finally {
    const active = new Set(devicePasses.list().map((p) => p.id));
    if (lost) for (const pass of locked) mailbox.dropPass(pass.email, pass.id, (id) => active.has(id));
  }
}
// Shorter than CALL_TTL_MS: a wake-up that arrives later could no longer be answered in time.
const PUSH_CALL_TTL_S = 45;
// Stops the ringing on every device that was woken: answered, declined elsewhere, or the caller hung up.
// missed: nobody took it and nobody turned it down. That is worth knowing days later, also on a phone that was off.
function pushRingingOver(call, missed = false) {
  if (call.kind !== 'call') return;
  const news = missed && { missed: true, from: call.callerEmail, at: call.createdAt };
  if (missed) wsPush(call.calleeEmail, { type: 'missed', from: news.from, at: news.at });
  const end = { type: 'end', callId: call.callId, ...news };
  if (missed) void push.sendAll(call.calleeEmail, end, MAIL_PUSH_TTL_S);
  // Shows nothing, and Android stops treating an app's urgent pushes as urgent if too many of them show nothing.
  else void push.send(call.calleeEmail, call.calleeHolderPub, end, PUSH_CALL_TTL_S, { priority: 'NORMAL' });
}

// CADS-webconference-demo#87: a single message row's ciphertext (JSON-
// array-encoded, ~3.5-4x the raw bytes -- see sync.js's own comment) can
// exceed MAX_BODY_BYTES on its own for a real file/image attachment, even
// after batching multiple SMALL rows together (#87's first fix). The
// client now splits an oversized row's ciphertext into fixed-size chunks
// (sync.js's SYNC_CIPHERTEXT_CHUNK_BYTES) sent as separate /sync/push
// calls; this reassembles them here, in memory only -- deliberately NOT
// part of `syncStore`, since a partial (possibly
// abandoned) upload is exactly the kind of transient state that has no
// business surviving a restart or bloating the on-disk store.
// Key: `${email}:${conversation}:${seq}:${from}` -- flat rather than
// nested per-email, since that's the only granularity anything here
// actually needs.
const pendingChunkedMessages = new Map();
// Same FIFO-eviction reasoning as MAX_SYNC_MESSAGES_PER_IDENTITY above --
// an identity that starts (chunkIndex 0) many large uploads and never
// finishes any of them (abandoned tab, crashed device) would otherwise
// leak one in-memory buffer per abandoned upload forever. A fresh
// chunkIndex 0 for the same key always resets/reclaims its own slot (a
// legitimate retry-from-scratch), so this only bounds truly distinct,
// still-incomplete uploads.
const MAX_PENDING_CHUNKED_UPLOADS_PER_IDENTITY = 20;
// CADS-webconference-demo#160: the count cap above bounds how many DISTINCT
// incomplete uploads one identity can hold, but not for how LONG -- a
// client that starts an upload (chunkIndex 0) and then goes away for good
// (closed tab, uninstalled, dead device) left its buffer sitting in that
// identity's small budget forever, right alongside genuinely in-progress
// ones. 10 minutes is generous for a real multi-chunk upload (even a
// slow/retrying one) and short relative to this bridge's day-scale sweep
// intervals elsewhere.
const PENDING_CHUNK_UPLOAD_TTL_MS = 10 * 60_000;
function pruneExpiredChunkUploads() {
  const cutoff = Date.now() - PENDING_CHUNK_UPLOAD_TTL_MS;
  for (const [key, pending] of pendingChunkedMessages) {
    if (pending.startedAt < cutoff) pendingChunkedMessages.delete(key);
  }
}
setInterval(pruneExpiredChunkUploads, 60_000).unref();
// CADS-webconference-demo#160 -- see MAX_SYNC_CHUNK_COUNT's own comment at
// its one call site.
const MAX_SYNC_CHUNK_COUNT = 20_000;
function pendingChunkKeysFor(email) {
  const prefix = `${email}:`;
  return [...pendingChunkedMessages.keys()].filter((k) => k.startsWith(prefix));
}
// CADS-webconference-demo#160: state.approxMessageBytes is maintained
// incrementally by these two instead of re-running
// JSON.stringify(state.messages) on every push/evict just to enforce
// MAX_SYNC_BYTES_PER_IDENTITY -- cheap even for a very large, long-lived
// store.
function pushSyncMessageRow(state, row) {
  state.messages.push(compactRow(row));
  state.approxMessageBytes += JSON.stringify(row).length;
}
function popOldestSyncMessageRow(state) {
  const [row] = state.messages.splice(0, 1);
  if (row) state.approxMessageBytes -= JSON.stringify(row).length;
}

// CADS-webconference-demo#87: live device-pairing relay. Honest scoping
// note (see the completion comment on #87 for the full disclosure): the
// account owner asked for this to go over the existing ct_channel
// (ws_channel/Noise_IK) transport -- that would need a new grant type from
// `ct-video-call-grant`, a separately-compiled binary this repo doesn't
// build or control, so it's out of reach for this pass. This relay
// achieves the SAME security property with standard WebCrypto (ECDH +
// AES-GCM) instead: this bridge only ever sees each side's ECDH PUBLIC key
// and an AES-GCM ciphertext it has no way to decrypt (it never holds
// either device's ECDH private key) -- functionally equivalent to relaying
// opaque bytes over a channel it can't read, just over plain HTTP instead
// of the WS channel transport. Still live, still ephemeral (single-use,
// short TTL, in-memory only -- same durability tier as pendingCalls/
// contactRequests above), still requires both devices online within the
// TTL window, same as the ws_channel version would have.
//
// code (the short pairing code shown on the new device, typed on the
// existing one) -> { email, tempPubKeyJwk, offeredAt, result }. `result`,
// once the existing device delivers it, is
// { oldDevicePubKeyJwk, iv, ciphertext } -- new device's poll consumes and
// deletes the whole entry (single-use).
const pairingOffers = new Map();
const PAIRING_TTL_MS = 5 * 60 * 1000;
const PAIRING_CODE_RE = /^[A-Z2-9]{8}$/; // Crockford-ish alphabet (no 0/O/1/I confusion), 8 chars -- ~37 bits, brute-force bounded further by the rate limiter below
function prunePairingOffers() {
  const cutoff = Date.now() - PAIRING_TTL_MS;
  for (const [code, offer] of pairingOffers) {
    if (offer.offeredAt < cutoff) pairingOffers.delete(code);
  }
}
// CADS-webconference-demo#163: declared before the FIRST makeRateLimiter()
// call below (pairingRateLimited) -- makeRateLimiter itself is a hoisted
// function declaration so calling it early is fine, but it closes over
// this array, which is not; declaring it any later (even just above the
// function itself, textually closer) would TDZ-throw on this exact call.
const allRateLimiters = [];
function pruneRateLimiters() {
  const now = Date.now();
  for (const { hits, windowMs } of allRateLimiters) {
    for (const [key, entry] of hits) {
      if (now - entry.windowStart > windowMs) hits.delete(key);
    }
  }
}
setInterval(pruneRateLimiters, 5 * 60_000).unref();

// Same fixed-window-per-IP shape as accessRequestRateLimited/callRateLimited
// above -- bounds both a brute-force guess sweep across the code space and
// plain memory growth from offer spam, without needing per-code state.
const pairingRateLimited = makeRateLimiter(20, 5 * 60 * 1000);

// CADS-webconference-demo#41 (finding 2): this is the one endpoint the
// gate exemption in Caddyfile.selfservice deliberately leaves reachable
// with NO authentication at all -- by design (it's the one way a rejected
// registrant can reach this bridge before being admitted), but that also
// means it's open to the whole internet with none of the "already
// gate-authenticated" cost every other endpoint implicitly has. Simple
// fixed-window per-IP cap (not sliding, not persisted across restarts --
// this whole feature is already in-memory-only per the comment above) plus
// a hard ceiling on total pending requests, so flooding this can't grow
// memory or spam the admin panel unbounded. At the ceiling new requests are
// refused: making room would let a flood push out the people who really wait.
const ACCESS_REQUEST_RATE_LIMIT = 30; // new addresses per window; through the tunnel everybody comes from the same IP
const ACCESS_REQUEST_RATE_WINDOW_MS = 10 * 60 * 1000;
const ACCESS_REQUEST_MAX_PENDING = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Simple fixed-window limiter (not sliding, not persisted across
// restarts -- matches this whole bridge's existing in-memory-only
// durability tier). Generalized out of what was originally a one-off for
// access-requests, now also used by /api/call (CADS-webconference-demo#12,
// finding 8's "rate-limit /api/call per identity" -- keyed by IP rather
// than the claimed fromEmail specifically, since an ungated deployment has
// no way to verify that email is real, and per-IP still bounds the actual
// resource cost: each call spawns a real execFile process).
function makeRateLimiter(maxCount, windowMs) {
  const hits = new Map(); // key -> { count, windowStart }
  allRateLimiters.push({ hits, windowMs });
  return function rateLimited(key) {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.windowStart > windowMs) {
      hits.set(key, { count: 1, windowStart: now });
      return false;
    }
    entry.count++;
    return entry.count > maxCount;
  };
}
const accessRequestRateLimited = makeRateLimiter(ACCESS_REQUEST_RATE_LIMIT, ACCESS_REQUEST_RATE_WINDOW_MS);
// CADS-webconference-demo#12 (finding 8): each /api/call spawns a real
// execFile process (mintGrants) -- with no cap at all, hammering this
// endpoint forks a new process per request, exhausting the process table
// (or at minimum burning real CPU signing grants nobody will ever use).
// 20/min per caller IP is generous for real usage (placing a call, or a
// background chat-delivery attempt, is a rare human-paced action) while
// still bounding the actual fork rate an attacker could sustain.
const CALL_RATE_LIMIT = 20;
const CALL_RATE_WINDOW_MS = 60 * 1000;
const callRateLimited = makeRateLimiter(CALL_RATE_LIMIT, CALL_RATE_WINDOW_MS);
const mailRateLimited = makeRateLimiter(60, 60 * 1000); // new items; their parts are bounded by the item
const contactRequestRateLimited = makeRateLimiter(30, 3600 * 1000); // new ones per sender; each writes a file
const contactPushRateLimited = makeRateLimiter(1, 24 * 3600 * 1000); // per sender and recipient, also if it is sent again
const reportRateLimited = makeRateLimiter(10, 60 * 1000);
const pushRegisterRateLimited = makeRateLimiter(30, 60 * 1000); // once per page load, and each one writes a file
// CADS-webconference-demo#134/#517-V2 hardening pass: unlike /api/call above, both
// /api/ice-config and /api/ice-outcome already REQUIRE a gate-verified identity (401
// otherwise, see their own handlers) -- so keying by the verified email itself, not IP,
// is the more precise and harder-to-evade choice here (a shared-NAT/corporate-proxy IP
// would otherwise unfairly bucket multiple real, distinct users together). Two separate
// concerns: (a) each /api/ice-config call mints a real coturn allocation credential --
// core's own coturn quotas are finite (per their #520 report: user-quota 8, total-quota
// 60), so hammering this endpoint could exhaust a legitimate user's own allocation
// headroom before they ever place a real call; (b) /api/ice-outcome accepts
// client-reported telemetry with NO server-side way to verify it's true -- unbounded
// posting would let one compromised/buggy client poison the aggregate metrics core's
// own #517-V2 measurement relies on. Limits generous for real usage (a handful of ICE
// restarts per call is the realistic ceiling) while bounding both costs.
const deviceHandoverRateLimited = makeRateLimiter(10, 60 * 1000);
const CHALLENGE = /^[\w-]{43}$/; // SHA-256 in base64url
const iceConfigRateLimited = makeRateLimiter(10, 60 * 1000);
const iceOutcomeRateLimited = makeRateLimiter(20, 60 * 1000);
// Real client IP, not the reverse proxy's own socket -- Caddy's
// reverse_proxy sets X-Forwarded-For by default; falls back to the raw
// socket address if that's ever missing (e.g. a direct request bypassing
// Caddy entirely, which happens routinely in local/dev testing).
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return xff.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}
// email -> channel (the most recent incoming call offered to this email)
const incomingByEmail = new Map();

// Incoming-call push over a raw WebSocket (GET /api/ws?email=...), so a
// callee learns about a ring immediately instead of waiting for the next
// /api/incoming poll tick. Hand-rolled (RFC 6455 handshake + minimal framing)
// rather than an `ws` npm dependency, matching this bridge's own "plain
// Node, zero deps" convention from the header comment above. The existing
// poll in app.js is deliberately left in place as a fallback -- if a socket
// never connects, drops, or this code has a bug, the callee still gets the
// call within one poll interval, just not instantly.
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// email -> Set of raw net.Sockets already upgraded to a WebSocket connection, one per open page, the newest last
const wsClients = new Map();
// Pages from before 2027 can leave replaced sockets behind that still answer pings.
const WS_MAX_PER_EMAIL = 10;
function wsAdd(email, socket) {
  if (!wsClients.has(email)) wsClients.set(email, new Set());
  const sockets = wsClients.get(email).add(socket);
  for (const oldest of sockets) {
    if (sockets.size <= WS_MAX_PER_EMAIL) break;
    sockets.delete(oldest);
    oldest.destroy();
  }
}
function wsDrop(email, socket) {
  const sockets = wsClients.get(email);
  if (sockets?.delete(socket) && !sockets.size) wsClients.delete(email);
}

function wsAcceptKey(clientKey) {
  return crypto.createHash('sha1').update(clientKey + WS_MAGIC).digest('base64');
}

function wsFrame(obj) {
  const payload = Buffer.from(JSON.stringify(obj));
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

// To every open page of the account. newestOnly: for what a client takes on without asking, or two would do it at once.
// -> whether any took it
function wsPush(email, obj, { newestOnly = false } = {}) {
  let taken = false;
  for (const socket of [...(wsClients.get(email) || [])].reverse()) {
    if (!wsWrite(email, socket, obj)) continue;
    taken = true;
    if (newestOnly) break;
  }
  return taken;
}
function wsWrite(email, socket, obj) {
  if (socket.destroyed) return false;
  try {
    // CADS-webconference-demo#12 (finding 5): socket.write()'s return value
    // (false = the kernel send buffer is full, data is queued in userspace
    // instead) used to be ignored entirely -- a slow-draining or stalled
    // client would have frames buffer up in Node's own memory unbounded.
    // Real backpressure (pause upstream production until 'drain') doesn't
    // apply here -- there's no upstream to pause, each push is triggered by
    // an independent incoming call -- so this instead just surfaces the
    // signal: a client repeatedly failing to drain is either gone or badly
    // stalled, worth logging so it's visible rather than silently growing.
    const drained = socket.write(wsFrame(obj));
    if (!drained) console.warn(`bridge: wsPush to ${who(email)} did not drain immediately (client reading slowly or stalled)`);
    return true;
  } catch (_) {
    return false;
  }
}

// CADS-webconference-demo#12 (findings 1, 3, 4): this channel is push-only
// (server->client) -- a real client only ever sends tiny RFC 6455 control
// frames (close/ping/pong), never application data. Three real gaps this
// closes:
// - No frame size cap at all: `len` came straight from an attacker-
//   controlled 16- or 64-bit length field and was trusted outright: a
//   client claiming a multi-GB payload while trickling bytes would have
//   made this buffer without bound waiting for a frame that never
//   completes. WS_MAX_CLIENT_FRAME_BYTES rejects (destroys the socket on)
//   anything bigger than any legitimate control frame could ever need.
// - O(n^2) buffering: Buffer.concat([buf, chunk]) on EVERY incoming chunk
//   re-copies the entire accumulated buffer each time -- a slow byte-drip
//   with no complete frame arriving is quadratic in total bytes received.
//   Capping the buffer size above also bounds the blast radius of this
//   (a real fix would restructure to an array of chunks + lazy concat, but
//   with the size cap in place the worst case is now O(WS_MAX^2), a fixed
//   small constant, not O(attacker-controlled n^2)).
// - No heartbeat: a silently-dropped half-open TCP connection (network
//   blip, killed client, no clean FIN/close frame ever sent) left wsClients
//   holding a socket forever, with wsPush still writing into it (the
//   .destroyed check only catches a CLEANLY closed socket, not a half-open
//   one the OS hasn't noticed is dead yet). Server-side pings + a
//   last-pong watchdog (below, alongside sweepExpired) now detects and
//   cleans these up instead of leaking indefinitely.
const WS_MAX_CLIENT_FRAME_BYTES = 1024;
const WS_PING_INTERVAL_MS = 30_000;
const WS_PONG_TIMEOUT_MS = 90_000; // 3 missed pings -- forgiving of a slow/busy client, not of a genuinely dead one
function wsPingFrame() {
  return Buffer.from([0x89, 0x00]); // FIN=1, opcode 0x9 (ping), empty payload, unmasked (server frame)
}
function wsAttachReader(socket, onClose) {
  let buf = Buffer.alloc(0);
  socket._wsLastPong = Date.now();
  const onData = (chunk) => {
    if (buf.length + chunk.length > WS_MAX_CLIENT_FRAME_BYTES) {
      onClose();
      try { socket.destroy(); } catch (_) {}
      return;
    }
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b1 = buf[1];
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (len > WS_MAX_CLIENT_FRAME_BYTES) {
        onClose();
        try { socket.destroy(); } catch (_) {}
        return;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return; // wait for the rest
      const opcode = buf[0] & 0x0f;
      buf = buf.slice(offset + maskLen + len);
      if (opcode === 0x8) {
        onClose();
        try { socket.end(); } catch (_) {}
        return;
      } else if (opcode === 0xa) {
        socket._wsLastPong = Date.now(); // pong
      }
      // 0x9 (ping) from a client is unexpected on this push-only channel --
      // no server-side use for responding to it, safely ignored.
    }
  };
  socket.on('data', onData);
  // gone without a close frame: Node keeps the other direction open, and the newest page would look alive until the next pings
  socket.on('end', () => { onClose(); socket.destroy(); });
  socket.on('close', onClose);
  socket.on('error', onClose);
}
function wsHeartbeatSweep() {
  const now = Date.now();
  for (const [email, sockets] of wsClients) for (const socket of sockets) {
    if (socket.destroyed) {
      wsDrop(email, socket);
      continue;
    }
    if (now - socket._wsLastPong > WS_PONG_TIMEOUT_MS) {
      console.log(`bridge: WS client ${who(email)} missed ${WS_PONG_TIMEOUT_MS / WS_PING_INTERVAL_MS} pongs -- treating as dead, closing`);
      try { socket.destroy(); } catch (_) {}
      wsDrop(email, socket);
      continue;
    }
    try { socket.write(wsPingFrame()); } catch (_) {}
  }
}
setInterval(wsHeartbeatSweep, WS_PING_INTERVAL_MS).unref();

// CADS-webconference-demo#81: this used to consult ONLY the directory
// entry's lastSeen, which is refreshed exclusively by the client's HTTP
// /api/heartbeat poll (contacts.js's pollEvery, 15s base cadence) -- a signal
// that background-tab browser timer throttling degrades well past
// PRESENCE_TTL_MS (desktop Chrome slows setTimeout recursion to ~1/min
// after ~5min backgrounded; mobile browsers routinely freeze it outright).
// A tab backgrounded for a couple minutes was marked offline and every
// incoming call refused at the check below, even with its incoming-call
// WebSocket still open and answering the server's own ping/pong watchdog
// (wsHeartbeatSweep, WS_PING_INTERVAL_MS/WS_PONG_TIMEOUT_MS above) -- a
// signal NOT subject to JS-timer throttling, since the ping/pong itself is
// server-initiated and network-level, not a client setTimeout loop. Now
// treats an account with a socket still in wsClients (not yet swept for a
// stale pong) as online too -- strictly additive: never makes an actually-dead
// client look online (wsHeartbeatSweep already removes those), only
// recognizes a genuinely-alive one the HTTP heartbeat alone was blind to.
function isOnline(entry, email) {
  if (entry && Date.now() - entry.lastSeen < PRESENCE_TTL_MS) return true;
  return [...(wsClients.get(email) || [])].some((s) => !s.destroyed && Date.now() - s._wsLastPong < WS_PONG_TIMEOUT_MS);
}

const CALL_GRANT_TTL_SECS = 4 * 3600; // a reconnect joins with the call's first grant, so it has to outlast long calls
function mintGrants(holderAPub, holderBPub) {
  const operatorArgs = OPERATOR_KEY_FILE ? ['--operator-private-file', OPERATOR_KEY_FILE] : ['--operator-private', OPERATOR_KEY];
  return runGrantBin(holderAPub, holderBPub, operatorArgs, CALL_GRANT_TTL_SECS);
}
function runGrantBin(holderAPub, holderBPub, operatorArgs, ttlSecs) {
  return new Promise((resolve, reject) => {
    // CADS-webconference-demo#12: no timeout meant a hung/misbehaving
    // ct-video-call-grant process left this request (and the caller
    // awaiting it) stuck forever. Local key-signing has no reason to take
    // anywhere near this long; 10s is a generous ceiling, not a tight one.
    // maxBuffer: Node's own default (1MB) already covers this CLI's real
    // output (a few lines of hex, well under a KB) with room to spare --
    // set explicitly rather than left implicit, so a future change to this
    // CLI that somehow started spamming stdout fails loudly (ERR_CHILD_
    // PROCESS_STDIO_MAXBUFFER) instead of silently relying on whatever
    // Node's own default happens to be on a given version.
    // CADS-webconference-demo#30: --operator-private-file (read by the child
    // itself) when a file backs the key, so it never appears on this argv at
    // all -- see OPERATOR_KEY_FILE's own comment above for why.
    execFile(GRANT_BIN, [holderAPub, holderBPub, ...operatorArgs, '--ttl-secs', String(ttlSecs)], { timeout: 10_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      // Never pass `err` on: its message, cmd and spawnargs carry the command line, which may hold the operator key.
      if (err) return reject(new Error(`code=${err.code} signal=${err.signal} killed=${err.killed} ${String(stderr).replaceAll(operatorArgs[1], '<key>').slice(0, 500)}`));
      const out = {};
      for (const line of stdout.trim().split('\n')) {
        const idx = line.indexOf('=');
        if (idx === -1) continue;
        out[line.slice(0, idx)] = line.slice(idx + 1);
      }
      if (!out.channel_id_hex || !out.grant_a_hex || !out.grant_b_hex) {
        return reject(new Error('unexpected ct-video-call-grant output')); // not the output itself: it holds grants
      }
      resolve({ channel: out.channel_id_hex, grantA: out.grant_a_hex, grantB: out.grant_b_hex, operatorPub: out.operator_public_hex });
    });
  });
}

// Durable service-account credentials (POST /me/service-accounts, minted
// once via the portal, never expiring on their own -- only on rotate/
// revoke). Preferred over CT_OIDC_TOKEN/CT_PORTAL_SESSION_COOKIE below:
// both of those are short-lived (a client_credentials access_token is
// good for 5 minutes; the portal session cookie for 8 hours) and were
// only ever manual stopgaps -- this repeatedly broke real calls
// ("POST /me/channels -> 401 missing bearer token") every time whichever
// human-minted credential happened to expire between manual refreshes.
const OIDC_CLIENT_ID = process.env.CT_OIDC_CLIENT_ID;
const OIDC_CLIENT_SECRET = readSecret('CT_OIDC_CLIENT_SECRET');
const OIDC_TOKEN_URL = process.env.CT_OIDC_TOKEN_URL || 'https://auth.bunsenbrenner.org/realms/ct-demo/protocol/openid-connect/token';

const CP_TIMEOUT_MS = 10_000; // CADS-webconference-demo#170: a control plane that hangs must not hang the calls
let cachedToken = null; // { value, expiresAt } -- expiresAt in epoch ms
async function getBearerToken() {
  if (!OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) return null;
  // 30s safety margin so a token never gets used right as it's expiring
  // (the request would land server-side after expiry and 401 anyway).
  if (cachedToken && cachedToken.expiresAt - 30_000 > Date.now()) return cachedToken.value;
  const resp = await fetch(OIDC_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: OIDC_CLIENT_ID, client_secret: OIDC_CLIENT_SECRET }).toString(),
    signal: AbortSignal.timeout(CP_TIMEOUT_MS),
  });
  if (!resp.ok) {
    console.error(`bridge: service-account token exchange failed: ${resp.status} ${await resp.text().catch(() => '')}`);
    return null;
  }
  const body = await resp.json();
  cachedToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cachedToken.value;
}

async function cpFetch(path, body) {
  const serviceToken = await getBearerToken();
  const token = serviceToken || readSecret('CT_OIDC_TOKEN');
  const sessionCookie = readSecret('CT_PORTAL_SESSION_COOKIE');
  const headers = { 'content-type': 'application/json' };
  if (token) headers['authorization'] = `Bearer ${token}`;
  else if (sessionCookie) headers['cookie'] = `ct_portal_session=${sessionCookie}`;
  const resp = await fetch(`${CP_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(CP_TIMEOUT_MS) });
  return { status: resp.status, text: await resp.text().catch(() => '') };
}

// Like cpFetch, but for the portal's own HTML-form routes (login-allowlist
// add/remove) -- cookie-only, no bearer fallback: those handlers call
// portal::session_subject_for directly, not the dual-auth subject_of_channel
// /me/channels gets, so a future CT_OIDC_TOKEN (once core's service-account
// API lands) won't cover this specific pair of endpoints on its own.
// `redirect: 'manual'` avoids needlessly following the 302 back to the full
// /portal/tunnels HTML page.
//
// Live-diagnosed bug (found while investigating an unrelated report): the
// `status === 0 ? 200 : status` mapping below assumed BROWSER fetch's
// opaque-redirect behavior for `redirect: 'manual'` (status forced to 0,
// type 'opaqueredirect', for exactly this reason -- treating it as success
// was the original intent). This bridge runs in Node, where fetch (undici)
// does NOT implement that browser security model: a manual-redirect
// response's real 3xx status and Location header are directly visible
// (confirmed empirically -- resp.type was 'basic', status was the genuine
// 303, never 0 for this code in this runtime). So `status === 0` never
// actually triggers here, and the REAL status flows straight through the
// `>= 400` check every caller uses -- meaning ANY redirect, including an
// auth-failure one, has been silently reported as success. Confirmed live:
// portal_api.rs's login_allowlist_add_route (the control-plane handler this
// calls) redirects to the bare "/portal" specifically when
// session_subject_for(...) returns None (an expired/invalid
// CT_PORTAL_SESSION_COOKIE) -- every OTHER path (real success, or any other
// handler's own auth-failure guard) redirects somewhere more specific
// (e.g. "/portal/tunnels"). With the CT_PORTAL_SESSION_COOKIE this
// deployment currently has configured genuinely expired, every allowlist
// add/remove call landed on that exact "/portal" failure redirect, which
// this bridge reported back as {ok:true} -- an admin clicking Admit/Revoke
// (or approving an access request) saw success and had the request cleared
// from their pending list, while NOTHING was actually granted or revoked
// control-plane-side. Now treats a redirect to exactly "/portal" as the
// distinguishable failure it is; any other redirect (or a genuine 2xx) is
// still treated as success, same as before for the actual-success case.
async function cpFetchForm(path, fields) {
  const sessionCookie = readSecret('CT_PORTAL_SESSION_COOKIE');
  if (!sessionCookie) return { status: 401, text: 'CT_PORTAL_SESSION_COOKIE not configured' };
  const resp = await fetch(`${CP_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `ct_portal_session=${sessionCookie}` },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(CP_TIMEOUT_MS),
  });
  if (resp.status >= 300 && resp.status < 400) {
    const location = resp.headers.get('location');
    let locationPath = location;
    try { locationPath = location ? new URL(location, CP_URL).pathname : location; } catch (_) { /* keep raw location */ }
    if (locationPath === '/portal') {
      return { status: 401, text: 'control plane redirected to /portal -- CT_PORTAL_SESSION_COOKIE is likely expired or invalid' };
    }
    return { status: 200, text: '' };
  }
  const status = resp.status === 0 ? 200 : resp.status;
  return { status, text: await resp.text().catch(() => '') };
}

// CADS-webconference-demo#169: five routes each re-implemented this same
// check two different ways (gateVerifiedEmail(req) || '' here now, vs the
// equivalent-in-practice-but-drift-prone raw
// (req.headers['x-gate-email'] || '').trim().toLowerCase() some of them
// used before this). One place now, and one policy: without a configured
// admin nobody is one. Sends the response itself and returns null
// on failure so a call site's own `if (!requireAdmin(...)) return;` reads
// the same as every other early-return guard in this file.
function requireAdmin(req, res) {
  const caller = gateVerifiedEmail(req) || '';
  if (ADMIN_EMAILS.size === 0) {
    json(res, 503, { error: 'admin not configured (WEBCONFERENCE_ADMIN_EMAILS unset)' });
    return null;
  }
  if (!ADMIN_EMAILS.has(caller)) {
    json(res, 403, { error: 'admin only' });
    return null;
  }
  return true;
}

// CADS-webconference-demo#169: /api/allowlist/add and
// /api/access-requests/approve duplicated this exact cpFetchForm call and
// its 502 mapping; /api/allowlist/remove duplicated the mapping a third
// time. CADS-webconference-demo#134 follow-up's own fix (surfacing
// cpFetchForm's `text` diagnosis instead of a bare status code) now only
// has to exist once.
function mapAllowlistError(resp) {
  if (resp.status < 400) return null;
  return { error: `control plane -> ${resp.status}${resp.text ? `: ${resp.text}` : ''}` };
}
async function allowlistAdd(email) {
  return mapAllowlistError(await cpFetchForm(`/portal/tunnels/${TUNNEL_ID}/login-allowlist`, { email }));
}
async function allowlistRemove(email) {
  return mapAllowlistError(await cpFetchForm(`/portal/tunnels/${TUNNEL_ID}/login-allowlist/${encodeURIComponent(email)}/remove`, {}));
}

// Attempts real control-plane registration for a pending call once both
// sides' attestations are in. Never fabricates success: reports the exact
// failure (almost always 401 today, see header comment) rather than
// pretending the channel is usable.
async function tryRegister(call) {
  if (!call.callerAttest || !call.calleeAttest) return; // wait for both sides
  // Somebody hung up, maybe while the control plane was answering: that stands, nobody may join an empty call.
  const over = () => ['cancelled', 'declined'].includes(call.status.state);
  if (over()) return;
  try {
    await register(call, over);
  } catch (e) {
    if (over()) return;
    call.status = { state: 'pending_core_credential', detail: `control plane: ${e.message}`.slice(0, 300) };
    console.error(`bridge: channel registration failed for ${call.channel}: ${call.status.detail}`);
  }
}
async function register(call, over) {
  const reg = await cpFetch('/me/channels', { channel: call.channel, operator_pubkey: call.operatorPub });
  if (over()) return;
  if (reg.status !== 200) {
    call.status = { state: 'pending_core_credential', detail: `POST /me/channels -> ${reg.status} ${reg.text}`.slice(0, 300) };
    console.error(`bridge: channel registration failed for ${call.channel}: ${call.status.detail}`);
    return;
  }
  const memA = await cpFetch(`/me/channels/${call.channel}/members`, call.callerAttest);
  const memB = await cpFetch(`/me/channels/${call.channel}/members`, call.calleeAttest);
  if (over()) return;
  if (memA.status !== 200 || memB.status !== 200) {
    call.status = {
      state: 'pending_core_credential',
      detail: `members -> caller=${memA.status} callee=${memB.status} ${memA.text || memB.text}`.slice(0, 300),
    };
    console.error(`bridge: channel registration failed for ${call.channel}: ${call.status.detail}`);
    return;
  }
  call.status = { state: 'accepted_and_registered' };
  pushRingingOver(call);
  // The "ringing" phase is over the moment a call is genuinely accepted --
  // without this, incomingByEmail keeps pointing at this (now long-finished)
  // channel forever, since sweepExpired() deliberately never expires an
  // accepted_and_registered call. Every subsequent /api/incoming poll (or a
  // page reload after hangup re-subscribing to the same poll) then kept
  // re-surfacing this already-completed call as a brand-new incoming ring,
  // requiring a manual Decline just to clear it before a new call could be
  // placed at all.
  if (incomingByEmail.get(call.calleeEmail) === call.channel) incomingByEmail.delete(call.calleeEmail);
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

// CADS-webconference-demo#12: no cap here at all meant a single request
// body of any size just kept accumulating in memory until the connection
// ended -- a real, trivial DoS vector. 64KB is generous for what this API
// actually sends (the largest real payload is an attestation blob, still
// well under a few KB); this rejects anything past that instead of trying
// to buffer it.
const MAX_BODY_BYTES = 65_536;
function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []; // decoded in one go: a chunk may end in the middle of a letter
    let bytes = 0;
    let rejected = false;
    req.on('data', (c) => {
      if (rejected) return; // already over the cap -- drop further chunks, memory growth already stopped
      bytes += c.length;
      if (bytes > MAX_BODY_BYTES) {
        rejected = true;
        // Deliberately NOT req.destroy() here (regression, caught live): it
        // tears down the request's underlying socket, which the response
        // shares -- Caddy then saw the backend connection just die and
        // reported a bare 502 to the browser instead of ever getting the
        // clean 413 below a chance to be written. Just stop accumulating
        // and let the connection wind down normally once the client
        // finishes sending (or times out on its own) -- the memory-growth
        // concern this cap exists for is already fully addressed by no
        // longer collecting them.
        reject(new Error('request body too large'));
        return;
      }
      parts.push(c);
    });
    req.on('end', () => {
      if (rejected) return; // already settled via the reject() above
      const data = Buffer.concat(parts).toString('utf8');
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// A binary body of at most `max` bytes. Like readBody it keeps reading after the limit instead of tearing the socket down.
async function readBytes(req, max) {
  const parts = [];
  let size = 0;
  for await (const c of req) if ((size += c.length) <= max) parts.push(c);
  if (size > max) throw new Error('request body too large');
  return Buffer.concat(parts);
}

// CADS-webconference-demo#12 (finding 2): directory and contactRequests
// were never swept at all -- entries only ever left on a clean
// unregister/clear that doesn't exist for either map, so a client that
// simply disappears (closes the tab, network dies, abandons a test
// identity) leaked its entry forever. Neither causes a FUNCTIONAL bug on
// its own (isOnline() already treats a stale directory entry as offline
// via PRESENCE_TTL_MS, regardless of whether the entry still exists) --
// this is purely about bounding unbounded memory growth over the
// deployment's lifetime. Thresholds deliberately generous (days, not the
// ~45s PRESENCE_TTL_MS) -- this is a leak-prevention sweep, not a
// liveness check; a real but currently-offline user's directory
// registration shouldn't vanish just because they haven't opened the app
// in a while.
const DIRECTORY_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const CONTACT_REQUEST_STALE_MS = 7 * 24 * 60 * 60 * 1000;
// Robustness audit finding (proactive review, not yet live-reproduced --
// needs a genuinely long-running bridge process to observe, not a timing
// race): the CALL_TTL_MS check just below deliberately skips any call
// that already reached accepted_and_registered -- see tryRegister's own
// comment above ("sweepExpired() deliberately never expires an
// accepted_and_registered call") -- so incomingByEmail doesn't keep
// re-surfacing a long-finished call as a fresh incoming ring. That
// reasoning is correct for the SHORT-term (~60s CALL_TTL_MS) window, but
// nothing else ever prunes an accepted call's own pendingCalls entry --
// unlike directory/contactRequests just below, which both get this exact
// generous (days, not the short liveness window) leak-prevention sweep.
// Every call this bridge ever successfully connects leaves one entry
// (caller/callee emails, grants, attestations) sitting in memory for the
// rest of the process's life, unboundedly, on a service explicitly meant
// to be a durable, long-running deployment (see #68's own framing).
// Every reader of pendingCalls (/api/attest, /api/cancel, /api/decline,
// /api/call-status, /api/incoming) already handles a missing entry
// gracefully (404 or {incoming:null}) -- the exact same response a truly
// nonexistent/already-expired channel produces today -- so pruning a
// call this stale is safe: no legitimate client still polls a channel
// from a call accepted a week ago.
const ACCEPTED_CALL_STALE_MS = 7 * 24 * 60 * 60 * 1000;
function sweepExpired() {
  const now = Date.now();
  for (const [channel, call] of pendingCalls) {
    if (call.status?.state === 'accepted_and_registered') {
      if (now - call.createdAt > ACCEPTED_CALL_STALE_MS) pendingCalls.delete(channel);
      continue;
    }
    if (now - call.createdAt > CALL_TTL_MS) {
      pendingCalls.delete(channel);
      if (incomingByEmail.get(call.calleeEmail) === channel) incomingByEmail.delete(call.calleeEmail);
      if (call.status?.state === 'ringing') pushRingingOver(call, true);
    }
  }
  for (const [email, entry] of directory) {
    if (now - entry.lastSeen > DIRECTORY_STALE_MS) directory.delete(email);
  }
  let expired = false;
  for (const [toEmail, list] of contactRequests) {
    const fresh = list.filter((r) => now - r.createdAt <= CONTACT_REQUEST_STALE_MS);
    if (fresh.length !== list.length) {
      expired = true;
      if (fresh.length) contactRequests.set(toEmail, fresh);
      else contactRequests.delete(toEmail);
    }
  }
  if (expired) persistContactRequests();
  // Defensive only -- wsHeartbeatSweep (its own, faster interval) already
  // removes a destroyed socket the moment its ping/pong watchdog notices;
  // this just catches anything that ever slips past that for another
  // reason (e.g. the 'close'/'error' handlers in wsAttachReader, which
  // already delete their own entry via onClose -- true belt-and-suspenders).
  for (const [email, sockets] of wsClients) for (const socket of sockets) {
    if (socket.destroyed) wsDrop(email, socket);
  }
}
setInterval(sweepExpired, 10_000).unref();

// CADS-webconference-demo#9/#10: the real per-request identity check --
// X-Gate-Email is set by Caddy's forward_auth only after the gate's own
// /gate/check verifies a real Keycloak session (same signal /api/whoami,
// #46's /api/is-admin, and #41's approve/decline already trust
// exclusively). The bridge itself is only ever reachable via Caddy's
// reverse proxy on the internal docker network (never exposed directly),
// so a client cannot forge this header -- Caddy is the one setting it.
// Re-verifying the JWT/JWKS a second time inside the bridge would just
// duplicate work the gate already did; trusting this header IS the real
// per-request verification, not a shortcut around it.
//
// Deliberately fails OPEN (returns true -- "can't verify, don't block")
// when X-Gate-Email is absent: an ungated tunnel, or this browser's own
// free-text/no-login identity fallback (see runIdentityScreen's own
// comment in app.js), has no gate-verified identity to check against at
// all. Those deployment modes keep exactly today's trust level (whatever
// the body claims) -- this closes the impersonation gap for a REAL gated
// deployment (the actual production configuration) without silently
// breaking the free-text/testing fallback the app is also built to
// support. A tunnel operator who wants the stronger guarantee everywhere
// enables gate enforcement for that tunnel; that's an existing per-tunnel
// setting. WEBCONFERENCE_REQUIRE_LOGIN=1 is this bridge's side of it: then a
// missing header is refused, so a gate that is off or answers without a name
// cannot open everybody's account.
function gateVerifiedEmail(req) {
  const email = req.headers['x-gate-email'];
  return email ? email.trim().toLowerCase() : null;
}
function identityAllowed(req, claimedEmail) {
  const verified = gateVerifiedEmail(req);
  if (!verified) return !REQUIRE_LOGIN; // can't verify -- see comment above
  return verified === (claimedEmail || '').trim().toLowerCase();
}

// CADS-webconference-demo#172: none of /api/attest, /api/cancel,
// /api/decline, or /api/call-status checked that the gate-verified caller
// is actually a participant on the channel they're acting on or polling --
// any gate-verified caller could act on (or read the status of) ANY call
// by guessing/observing its channel id, not just one of their own. Same
// fail-open default as identityAllowed above when there's no gate-verified
// identity to check against at all (ungated deployment, or the free-text/
// no-login identity path) -- returns null in that case rather than
// restricting anything. Otherwise returns the caller's actual role on
// this call ('caller'/'callee'), or 'none' if they're neither.
function participantRole(req, call) {
  const verified = gateVerifiedEmail(req);
  if (!verified) return REQUIRE_LOGIN ? 'none' : null;
  if (verified === (call.callerEmail || '').toLowerCase()) return 'caller';
  if (verified === (call.calleeEmail || '').toLowerCase()) return 'callee';
  return 'none';
}

// ---------- Play without an account (My Daily Idea live games) ----------
// Two browsers meet in a ct-agent channel through a one-time invite token carried in a shared link (WhatsApp and the
// like). No email, no login: the token is the only thing that ties the pair together, it is burnt on first use, and
// the grants it leads to are short-lived. The edge still checks grant, membership and key possession on join, so an
// open /api/play/* does not open the channel to anyone without both. Game traffic itself goes browser to browser.
// Games use their own service account and their own operator key, never the webconference's: without PLAY_OIDC_* and
// a play operator key the whole /api/play area answers "off", so it can never fall back to the call credentials.
const PLAY_CLIENT_ID = process.env.PLAY_OIDC_CLIENT_ID;
const PLAY_CLIENT_SECRET = readSecret('PLAY_OIDC_CLIENT_SECRET');
const PLAY_OPERATOR_KEY = readSecret('PLAY_OPERATOR_KEY');
const PLAY_OPERATOR_KEY_FILE = process.env.PLAY_OPERATOR_KEY_FILE || privateKeyFile('play', PLAY_OPERATOR_KEY);
const PLAY_ON = !!(PLAY_CLIENT_ID && PLAY_CLIENT_SECRET && (PLAY_OPERATOR_KEY || PLAY_OPERATOR_KEY_FILE));
let playCachedToken = null;
async function playBearer() {
  if (playCachedToken && playCachedToken.expiresAt - 30_000 > Date.now()) return playCachedToken.value;
  const resp = await fetch(OIDC_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: PLAY_CLIENT_ID, client_secret: PLAY_CLIENT_SECRET }).toString(), signal: AbortSignal.timeout(CP_TIMEOUT_MS) });
  if (!resp.ok) { console.error(`bridge: play service-account token exchange failed: ${resp.status}`); return null; }
  const body = await resp.json();
  playCachedToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return playCachedToken.value;
}
async function playCp(method, path, body) {
  const token = await playBearer();
  if (!token) return { status: 401, text: 'no play token' };
  const resp = await fetch(`${CP_URL}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(CP_TIMEOUT_MS) });
  return { status: resp.status, text: await resp.text().catch(() => '') };
}
// Registers a game channel under the games' own account; same steps as tryRegister for calls.
async function registerPlay(call) {
  if (!call.callerAttest || !call.calleeAttest) return;
  const reg = await playCp('POST', '/me/channels', { channel: call.channel, operator_pubkey: call.operatorPub });
  if (reg.status !== 200) { call.status = { state: 'pending_core_credential' }; console.error(`bridge: play channel registration failed: ${reg.status}`); return; }
  const a = await playCp('POST', `/me/channels/${call.channel}/members`, call.callerAttest);
  const b = await playCp('POST', `/me/channels/${call.channel}/members`, call.calleeAttest);
  call.status = a.status === 200 && b.status === 200 ? { state: 'accepted_and_registered' } : { state: 'pending_core_credential' };
}
const PLAY_ORIGINS = new Set(String(process.env.PLAY_ALLOWED_ORIGINS || 'https://demos-34a13a96.bunsenbrenner.org,https://bunsenbrenner.org').split(',').map((s) => s.trim()).filter(Boolean));
const PLAY_INVITE_TTL_MS = 15 * 60_000;      // an unanswered invite lapses
const PLAY_GAME_TTL_MS = 5 * 60_000;         // the channel only carries the connection setup; it goes as soon as the peers are direct
const PLAY_GRANT_TTL_SECS = 30 * 60;
// Games share the control-plane account (100 channels) and the TURN quota with real calls: games never take more than this.
// A card table of three or four is a mesh of two-player links (3 or 6), each set up here like a duel and gone a few
// seconds after its data channel is open. A newcomer sets up its links to the others at once: up to 3 in flight.
const PLAY_MAX_GAMES = Number(process.env.PLAY_MAX_GAMES || 10);   // links setting up at the same moment
const PLAY_SETUPS_PER_MIN = Number(process.env.PLAY_SETUPS_PER_MIN || 60);   // invites and joins together; a full Doppelkopf table uses 12
const PLAY_MAX_MINTING = Number(process.env.PLAY_MAX_MINTING || 2);          // grant processes at once on the shared host
const PLAY_MAX_OPEN = 500;                   // invites held in memory at once
const HEX64 = /^[0-9a-f]{64}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const playInvites = new Map();               // token -> { a, createdAt, used, channel }
const playChannels = new Map();              // channel -> { createdAt, registered }
// The tunnel hands the bytes through unchanged, so every request reaches this bridge from the same address: a per-IP
// limit would be one shared bucket. Budgets are global instead, and every later step is bound to the secret invite token.
const playRateLimited = makeRateLimiter(PLAY_SETUPS_PER_MIN, 60_000);   // all new invites and joins together, per minute
const playPollLimited = makeRateLimiter(400, 15 * 60_000); // per invite token: a waiting inviter polls the status
let playMinting = 0;                                         // grant processes running at once (PLAY_MAX_MINTING)
// Relay only as a fallback for networks without a direct path (UDP blocked, symmetric NAT): a game needs a few kbit/s,
// the credential names the game not the player, and the budget keeps games far below the quota the calls need.
const PLAY_TURN_TTL_SECS = 15 * 60;
const playTurnLimited = makeRateLimiter(Number(process.env.PLAY_TURN_PER_HOUR || 200), 60 * 60_000);

// Over budget for the moment: the client may try again after the given seconds (table.js backs off on busy/rate).
function busy(res, status, code, secs) {
  res.setHeader('Retry-After', String(secs));
  return json(res, status, { error: code === 'rate' ? 'too many requests' : 'busy', code, retryAfter: secs });
}
function playCors(req, res) {
  const o = req.headers.origin;
  if (o && PLAY_ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
function mintPlayGrants(holderAPub, holderBPub) {
  const operatorArgs = PLAY_OPERATOR_KEY_FILE ? ['--operator-private-file', PLAY_OPERATOR_KEY_FILE] : ['--operator-private', PLAY_OPERATOR_KEY];
  return runGrantBin(holderAPub, holderBPub, operatorArgs, PLAY_GRANT_TTL_SECS);
}
async function cpDelete(path) { return (await playCp('DELETE', path)).status; }
function sweepPlay() {
  const now = Date.now();
  // CADS-webconference-demo#165: an invite's own TTL switches from the
  // generous 15-minute PLAY_INVITE_TTL_MS to the much shorter 5-minute
  // PLAY_GAME_TTL_MS the moment it has a channel (join), but this used to
  // keep measuring from the invite's original createdAt -- an invite
  // joined when it was already older than 5 minutes (still well within
  // its advertised 15-minute validity) got deleted by the very next sweep
  // tick, out from under both peers while they were still polling
  // /api/play/status to finish registration. Measure the game-phase TTL
  // from joinedAt (set in /api/play/join, below) instead.
  for (const [token, inv] of playInvites) if (now - (inv.channel ? inv.joinedAt : inv.createdAt) > (inv.channel ? PLAY_GAME_TTL_MS : PLAY_INVITE_TTL_MS)) playInvites.delete(token);
  for (const [channel, g] of playChannels) {
    if (now - g.createdAt <= PLAY_GAME_TTL_MS) continue;
    playChannels.delete(channel); pendingCalls.delete(channel);
    if (g.registered) cpDelete(`/me/channels/${channel}`).catch((e) => console.error('bridge: play channel delete failed', channel, e.message));
  }
}
setInterval(sweepPlay, 60_000).unref();

async function handlePlay(req, res, url) {
  playCors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (!PLAY_ON) return json(res, 503, { error: 'games are off', code: 'off' });
  const polling = req.method === 'GET' && url.pathname === '/api/play/status';
  if (req.method === 'POST' && !/^application\/json/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'json only' });
  const opening = req.method === 'POST' && (url.pathname === '/api/play/open' || url.pathname === '/api/play/join');
  // CADS-webconference-demo#163: this used to key playPollLimited on the raw
  // token BEFORE the TOKEN_RE check further down ever ran -- every distinct
  // string an attacker sent (never mind whether it was even shaped like a
  // real token) created its own permanent budget in that limiter's map,
  // defeating the very rate limit it's meant to enforce. Reject a
  // malformed token up front, same shape the status handler itself already
  // uses below for a genuinely unknown token.
  if (polling) {
    const pollToken = url.searchParams.get('token') || '';
    if (!TOKEN_RE.test(pollToken)) return json(res, 404, { error: 'invite gone', code: 'gone' });
    if (playPollLimited(pollToken)) return busy(res, 429, 'rate', 20);
  } else if (opening && playRateLimited('play')) {
    return busy(res, 429, 'rate', 20);
  }
  if (req.method === 'POST' && url.pathname === '/api/play/open') {
    const { holderPub, noisePub } = await readBody(req);
    if (!HEX64.test(holderPub || '') || !HEX64.test(noisePub || '')) return json(res, 400, { error: 'bad keys' });
    if (playInvites.size >= PLAY_MAX_OPEN) { sweepPlay(); if (playInvites.size >= PLAY_MAX_OPEN) return busy(res, 503, 'busy', 30); }
    const token = crypto.randomBytes(16).toString('base64url');
    playInvites.set(token, { a: { holderPub: holderPub.toLowerCase(), noisePub: noisePub.toLowerCase() }, createdAt: Date.now(), used: false, channel: null });
    return json(res, 200, { token, ttl: PLAY_INVITE_TTL_MS / 1000 });
  }
  if (req.method === 'POST' && url.pathname === '/api/play/join') {
    const { token, holderPub, noisePub } = await readBody(req);
    if (!TOKEN_RE.test(token || '') || !HEX64.test(holderPub || '') || !HEX64.test(noisePub || '')) return json(res, 400, { error: 'bad request' });
    const inv = playInvites.get(token);
    if (!inv || inv.used || Date.now() - inv.createdAt > PLAY_INVITE_TTL_MS) return json(res, 404, { error: 'invite gone', code: 'gone' });
    if (inv.a.holderPub === holderPub.toLowerCase()) return json(res, 409, { error: 'same device', code: 'self' });
    if (playChannels.size >= PLAY_MAX_GAMES || playMinting >= PLAY_MAX_MINTING) return busy(res, 503, 'busy', 3);
    inv.used = true;                                   // burnt before the slow part, so a second visitor cannot race in
    let minted;
    playMinting++;
    try { minted = await mintPlayGrants(inv.a.holderPub, holderPub.toLowerCase()); }
    catch (e) { console.error(`bridge: play grant minting failed: ${e.message}`); inv.used = false; return json(res, 500, { error: 'grant minting failed' }); }
    finally { playMinting--; }
    const call = { channel: minted.channel, operatorPub: minted.operatorPub, callerEmail: null, calleeEmail: null, grantForCaller: minted.grantA, grantForCallee: minted.grantB,
      transport: 'webrtc', kind: 'play', createdAt: Date.now(), callerAttest: null, calleeAttest: null, status: { state: 'ringing' } };
    pendingCalls.set(call.channel, call);
    playChannels.set(call.channel, { createdAt: Date.now(), registered: false, token: token, holders: { caller: inv.a.holderPub, callee: holderPub.toLowerCase() }, attested: {}, ice: {} });
    inv.channel = call.channel;
    inv.joinedAt = Date.now(); // CADS-webconference-demo#165 -- see sweepPlay's own comment
    return json(res, 200, { channel: call.channel, grant: call.grantForCallee, ws: PLAY_WS_URL, role: 'callee' });
  }
  if (req.method === 'GET' && url.pathname === '/api/play/status') {
    const token = url.searchParams.get('token') || '';
    const inv = TOKEN_RE.test(token) ? playInvites.get(token) : null;
    if (!inv) return json(res, 404, { error: 'invite gone', code: 'gone' });
    if (!inv.channel) return json(res, 200, { state: 'waiting' });
    const call = pendingCalls.get(inv.channel);
    if (!call) return json(res, 404, { error: 'game gone', code: 'gone' });
    return json(res, 200, { state: 'joined', channel: call.channel, grant: call.grantForCaller, ws: PLAY_WS_URL, role: 'caller', status: call.status });
  }
  if (req.method === 'POST' && url.pathname === '/api/play/attest') {
    const { channel, role, holderPub, noisePub, attestation, token } = await readBody(req);
    const call = pendingCalls.get(channel), g0 = playChannels.get(channel || '');
    if (!call || call.kind !== 'play' || !g0 || g0.token !== token) return json(res, 404, { error: 'no such game' });
    if (g0.holders[role] !== String(holderPub || '').toLowerCase()) return json(res, 403, { error: 'not your seat' });
    if (g0.attested[role]) return json(res, 200, { status: call.status });      // once per seat: no repeated control-plane calls
    g0.attested[role] = true;
    if (!HEX64.test(holderPub || '') || !HEX64.test(noisePub || '') || !/^[0-9a-f]{128}$/i.test(attestation || '')) return json(res, 400, { error: 'bad attestation' });
    const rec = { holder: holderPub, noise_pubkey: noisePub, noise_attestation: attestation };
    if (role === 'caller') call.callerAttest = rec; else if (role === 'callee') call.calleeAttest = rec; else return json(res, 400, { error: 'bad role' });
    await registerPlay(call).catch((e) => {
      call.status = { state: 'pending_core_credential' };
      console.error(`bridge: play channel registration failed: ${e.message}`);
    });
    const g = playChannels.get(channel); if (g && call.status.state === 'accepted_and_registered') g.registered = true;
    return json(res, 200, { status: call.status });
  }
  // STUN first; TURN only as the fallback the browser picks when no direct pair works.
  if (req.method === 'GET' && url.pathname === '/api/play/ice') {
    const channel = url.searchParams.get('channel') || '', role = url.searchParams.get('role'), g1 = playChannels.get(channel);
    if (!HEX64.test(channel) || !g1 || g1.token !== url.searchParams.get('token')) return json(res, 404, { error: 'no such game' });
    if (!g1.registered) return json(res, 409, { error: 'not registered yet', code: 'early' });   // no relay before both seats are in
    if ((role !== 'caller' && role !== 'callee') || g1.ice[role]) return json(res, 429, { error: 'already issued', code: 'rate' });
    g1.ice[role] = true;
    // Players see each other's address (terms). The relay is used only if no direct pair connects.
    const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
    if (TURN_SHARED_SECRET && !playTurnLimited('turn')) {
      const username = `${Math.floor(Date.now() / 1000) + PLAY_TURN_TTL_SECS}:play-${channel.slice(0, 16)}`;
      iceServers.push({ urls: TURN_URLS, username, credential: crypto.createHmac('sha1', TURN_SHARED_SECRET).update(username).digest('base64') });
    }
    return json(res, 200, { iceServers });
  }
  if (req.method === 'POST' && url.pathname === '/api/play/done') {
    const { channel, token } = await readBody(req);
    const g = playChannels.get(channel || '');
    if (!g || g.token !== token) return json(res, 200, { ok: true });
    playChannels.delete(channel); pendingCalls.delete(channel);
    for (const [t, inv] of playInvites) if (inv.channel === channel) playInvites.delete(t);
    if (g.registered) cpDelete(`/me/channels/${channel}`).catch((e) => console.error('bridge: play channel delete failed', channel, e.message));
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'not found' });
}

const digest = (text) => crypto.createHash('sha256').update(text).digest(); // equal lengths for timingSafeEqual
// CADS-webconference-demo#174. The header is removed at once, so nothing later can log it.
function cameThroughProxy(req) {
  const given = req.headers['x-proxy-secret'] || '';
  delete req.headers['x-proxy-secret'];
  return !PROXY_SECRET || crypto.timingSafeEqual(digest(given), digest(PROXY_SECRET));
}
// A page of another site can make the browser send the login along, but it cannot hide where it comes from. Requests
// without Origin (the app's own, plain navigation) are fine. "null" is a sandboxed or local page, so foreign as well.
function fromAnotherSite(req) {
  const { origin } = req.headers;
  if (!origin) return false;
  let host;
  try { ({ host } = new URL(origin)); } catch (_) { return true; }
  return ![req.headers.host, req.headers['x-forwarded-host']].some((h) => h?.toLowerCase() === host);
}

// For the container's health check. Caddy passes no such path on, and only this exact spelling is answered.
const MIN_FREE_BYTES = 200 * 1024 * 1024;
const STATE_DIRS = [ACCESS_REQUESTS_FILE, SYNC_STORE_FILE, MAILBOX_DIR && path.join(MAILBOX_DIR, 'x')].filter(Boolean).map((f) => path.dirname(path.resolve(f)));
function health(res) {
  let lowSpace;
  try {
    lowSpace = STATE_DIRS.some((dir) => { const s = fs.statfsSync(dir); return s.bavail * s.bsize < MIN_FREE_BYTES; });
  } catch (_) { lowSpace = true; }
  const failedWrites = writesFailing();
  const ok = !lowSpace && !failedWrites;
  return json(res, ok ? 200 : 503, { ok, lowSpace, failedWrites });
}

// For scripts/check-host.sh, which calls it with docker exec: only from inside the bridge's own container. Caddy is
// another container, passes no such path on and always adds X-Forwarded-For.
async function notice(req, res) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const what = req.url.slice('/internal/notice/'.length);
  if (!local || req.headers['x-forwarded-for'] || req.method !== 'POST' || !HOST_NOTICES.includes(what)) return json(res, 404, { error: 'not found' });
  return json(res, 200, { sent: await notifyAdmins(what) });
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/healthz') return health(res);
  if (req.url.startsWith('/internal/notice/')) return notice(req, res);
  if (!cameThroughProxy(req)) return json(res, 403, { error: 'forbidden' });
  // CADS-webconference-demo#161: this parse used to run before the try block
  // below even starts -- a request target the WHATWG URL parser rejects
  // (e.g. a scheme-relative target with an invalid host) threw here,
  // becoming an unhandled rejection in this async handler that, on this
  // Node version, terminates the whole process by default: one malformed
  // request restarted the bridge, wiping the in-memory directory, pending
  // calls, pairing offers, and rate-limit state for every connected client.
  let url;
  try {
    url = new URL(req.url, 'http://bridge');
  } catch (e) {
    return json(res, 400, { error: 'invalid request URL' });
  }
  try {
    if (url.pathname.startsWith('/api/play/')) { await handlePlay(req, res, url); return; }
    // Only the origin's Caddyfile asks this, before the login gate. Always 204: with X-Gate-Email the request may pass
    // as that account, without it the gate decides.
    if (url.pathname === '/internal/device-pass') {
      const email = devicePasses.check(req);
      res.writeHead(204, email ? { 'x-gate-email': email } : {});
      return res.end();
    }
    // Games come from other sites and have their own list (PLAY_ORIGINS); a pass is checked against the Origin in check().
    // app-login is where the login page of another site leads back to, and it only redirects: some browser may name that site.
    if (url.pathname !== '/api/device/app-login' && fromAnotherSite(req)) return json(res, 403, { error: 'not from this site' });
    // These name no account of their own, so identityAllowed does not cover them.
    if (REQUIRE_LOGIN && !gateVerifiedEmail(req) && ['/api/presence', '/api/contacts', '/api/pair/lookup', '/api/pair/poll'].includes(url.pathname)) {
      return json(res, 401, { error: 'login required' });
    }
    if (req.method === 'GET' && url.pathname === '/api/whoami') {
      // CADS-Tunnel#214: X-Gate-Email is set by the origin's Caddyfile from
      // the login gate's verified /gate/check response -- never client-set,
      // absent entirely when the tunnel isn't gated. Null here means "no
      // verified identity available", not an error.
      const email = req.headers['x-gate-email'] || null;
      return json(res, 200, { email });
    }

    // Signing in the family app. Its WebView cannot do it: Google refuses to log anybody in inside another app. So the
    // app opens app-login in the real browser with the hash of a secret it keeps (PKCE's idea), the person confirms on
    // app-login.html, and the browser passes a short-lived code back to the app, which is worthless without the secret.
    // app-login and handover are not in PASS_PATHS, so they need a login the gate has just confirmed.
    if (req.method === 'GET' && url.pathname === '/api/device/app-login') {
      const challenge = url.searchParams.get('c') || '';
      if (!CHALLENGE.test(challenge)) return json(res, 400, { error: 'bad challenge' });
      res.writeHead(302, { location: `/app-login.html?c=${challenge}`, 'cache-control': 'no-store' });
      return res.end();
    }

    if (req.method === 'POST' && url.pathname === '/api/device/handover') {
      const { challenge } = await readBody(req);
      const verified = gateVerifiedEmail(req);
      if (!devicePasses.enabled) return json(res, 503, { error: 'device passes are not configured' });
      if (!verified || !verified.includes('@')) return json(res, 401, { error: 'login required' });
      // this content type makes a browser ask first before another site may send this
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'json required' });
      if (typeof challenge !== 'string' || !CHALLENGE.test(challenge)) return json(res, 400, { error: 'bad challenge' });
      if (deviceHandoverRateLimited(verified)) return json(res, 429, { error: 'too many requests -- try again in a moment' });
      return json(res, 200, { code: devicePasses.handover(verified, challenge) });
    }

    // Outside the gate (Caddyfile): the app has no login yet, the code and its secret are the proof.
    if (req.method === 'POST' && url.pathname === '/api/device/redeem') {
      const { code, verifier } = await readBody(req);
      const cookie = devicePasses.redeem(code, verifier, req);
      if (!cookie) return json(res, 403, { error: 'this sign-in has expired -- please start again' });
      const previous = devicePasses.of(req);
      if (previous) revokeDevicePasses((p) => p.id === previous.id);
      res.setHeader('set-cookie', cookie);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/device/list') {
      const verified = gateVerifiedEmail(req);
      if (!verified) return json(res, 401, { error: 'login required' });
      return json(res, 200, { devices: devicePasses.list().filter((p) => p.email === verified || ADMIN_EMAILS.has(verified)).map((p) => ({ ...p, app: push.appOf(p.id) })) });
    }

    if (req.method === 'POST' && url.pathname === '/api/device/revoke') {
      const { id } = await readBody(req);
      const verified = gateVerifiedEmail(req);
      if (!verified) return json(res, 401, { error: 'login required' });
      const gone = revokeDevicePasses((p) => p.id === id && (p.email === verified || ADMIN_EMAILS.has(verified)), { lost: true });
      if (!gone) return json(res, 500, { error: 'locked for now, but it could not be saved -- check the bridge\'s storage' });
      return gone.length ? json(res, 200, { ok: true }) : json(res, 404, { error: 'no such device' });
    }

    if (req.method === 'POST' && url.pathname === '/api/device/sign-out') {
      await readBody(req);
      const pass = devicePasses.of(req);
      if (pass) revokeDevicePasses((p) => p.id === pass.id);
      res.setHeader('set-cookie', devicePasses.clearedCookie);
      return json(res, 200, { ok: true });
    }

    // Automatic WebRTC -> direct-channel switch (client: ice-watchdog.js).
    // Only for a signed-in account: enabled iff the gate verified an identity
    // for this request (same X-Gate-Email signal as /api/whoami). There is no
    // subscription claim to prefer paying accounts by -- the gate forwards
    // only the e-mail -- so every signed-in account gets the same for now;
    // see media-fallback.js's planTimeoutMs for where a plan signal plugs in.
    if (req.method === 'GET' && url.pathname === '/api/media-fallback') {
      return json(res, 200, mediaFallbackDecision({ verifiedEmail: gateVerifiedEmail(req), defaultTimeoutMs: ICE_FALLBACK_TIMEOUT_MS }));
    }

    // CADS-webconference-demo#18/#133: short-lived TURN credentials so the WebRTC
    // path (call-webrtc.js) can traverse symmetric NAT / locked-down corporate
    // networks, not just the common case STUN already handles. Deliberately
    // FAILS CLOSED on a missing gate-verified identity -- unlike identityAllowed's
    // fail-open default (appropriate there for the free-text/ungated fallback
    // mode), minting live relay credentials without any verified caller would
    // hand out TURN access to anyone who can reach this endpoint, gated tunnel or
    // not. A tunnel running without gate enforcement simply doesn't get TURN;
    // STUN-only / direct-channel fallback still work for it exactly as before.
    if (req.method === 'GET' && url.pathname === '/api/ice-config') {
      const email = gateVerifiedEmail(req);
      if (!email) return json(res, 401, { error: 'gate-verified identity required for TURN credentials', code: 'gate_required' });
      if (iceConfigRateLimited(email)) return json(res, 429, { error: 'too many ICE config requests -- try again in a moment' });
      if (!TURN_SHARED_SECRET) return json(res, 503, { error: 'TURN not configured on this deployment', code: 'turn_unconfigured' });
      const expiresAt = Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECS;
      // TURN sends the user name unencrypted. The same person keeps the same one, for coturn's limit per user.
      const username = `${expiresAt}:${crypto.createHmac('sha256', TURN_SHARED_SECRET).update(`turn-user:${email}`).digest('hex').slice(0, 16)}`;
      const credential = crypto.createHmac('sha1', TURN_SHARED_SECRET).update(username).digest('base64');
      return json(res, 200, {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: TURN_URLS, username, credential },
        ],
        ttl: TURN_CREDENTIAL_TTL_SECS,
      });
    }

    // CADS-webconference-demo#134 follow-up: one sample per connection setup (initial
    // or post-restart), reported by call-webrtc.js right after pc.connectionState
    // reaches 'connected'. Same fail-closed gate as /api/ice-config -- this is
    // aggregate telemetry, not per-user data, but there's no reason to accept it from
    // an unverified caller either.
    if (req.method === 'POST' && url.pathname === '/api/ice-outcome') {
      const email = gateVerifiedEmail(req);
      if (!email) return json(res, 401, { error: 'gate-verified identity required', code: 'gate_required' });
      if (iceOutcomeRateLimited(email)) return json(res, 429, { error: 'too many ICE outcome reports -- try again in a moment' });
      const { pairType, timeToConnectedMs, reconnect } = await readBody(req);
      if (!ICE_OUTCOME_PAIR_TYPES.includes(pairType)) {
        return json(res, 400, { error: `pairType must be one of ${ICE_OUTCOME_PAIR_TYPES.join('/')}` });
      }
      // Upper-bounded, not just non-negative -- this app's own ICE-restart grace window
      // (call-webrtc.js's ICE_RESTART_GRACE_MS) tops out at 20s, and the channel-fallback
      // handoff beyond that is its own transport entirely (never reports here); nothing
      // legitimate reports a multi-minute "time to connected". Caps one bad/malicious
      // sample from badly skewing the aggregate avg/max/p95 stats core's measurement uses.
      const ICE_OUTCOME_MAX_MS = 120_000;
      if (typeof timeToConnectedMs !== 'number' || !Number.isFinite(timeToConnectedMs) || timeToConnectedMs < 0 || timeToConnectedMs > ICE_OUTCOME_MAX_MS) {
        return json(res, 400, { error: `timeToConnectedMs must be a number in [0, ${ICE_OUTCOME_MAX_MS}]` });
      }
      iceOutcomeCounts[pairType] += 1;
      if (reconnect === true) iceOutcomeReconnectCounts[pairType] += 1;
      iceOutcomeLatenciesMs.push(timeToConnectedMs);
      if (iceOutcomeLatenciesMs.length > ICE_OUTCOME_LATENCY_CAP) iceOutcomeLatenciesMs.shift();
      // No IPs, no candidate strings, no per-caller identity in this log line --
      // only the coarse aggregate fields, per core's explicit data-minimization ask.
      console.log(`bridge: ice-outcome pairType=${pairType} timeToConnectedMs=${timeToConnectedMs} reconnect=${!!reconnect}`);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/ice-outcomes') {
      if (!gateVerifiedEmail(req)) return json(res, 401, { error: 'gate-verified identity required', code: 'gate_required' });
      const total = ICE_OUTCOME_PAIR_TYPES.reduce((sum, t) => sum + iceOutcomeCounts[t], 0);
      const sorted = [...iceOutcomeLatenciesMs].sort((a, b) => a - b);
      const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
      return json(res, 200, {
        total,
        counts: { ...iceOutcomeCounts },
        reconnectCounts: { ...iceOutcomeReconnectCounts },
        relayRate: total ? iceOutcomeCounts.relay / total : null,
        timeToConnectedMs: {
          samples: sorted.length,
          avg: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null,
          min: sorted.length ? sorted[0] : null,
          max: sorted.length ? sorted[sorted.length - 1] : null,
          p50: pct(0.5),
          p95: pct(0.95),
        },
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/register') {
      const { email, holderPub, noisePub, install } = await readBody(req);
      if (!email || !holderPub || !noisePub) return json(res, 400, { error: 'email, holderPub, noisePub required' });
      // CADS-webconference-demo#171: only ever truthy-checked before -- the
      // play routes already apply HEX64 to the same shaped values
      // (holderPub/noisePub). An invalid value stored here surfaces much
      // later and far less clearly, as a 500 "grant minting failed" from
      // whichever OTHER call tries to mint against it (or, worse, reaches
      // the grant binary's own argv -- see video-call-grant's own
      // from_hex32 fix alongside this one).
      if (typeof email !== 'string' || !HEX64.test(holderPub) || !HEX64.test(noisePub)) {
        return json(res, 400, { error: 'email must be a string; holderPub/noisePub must each be 64 lowercase hex characters' });
      }
      // CADS-webconference-demo#9: registering overwrites directory[email]
      // with caller-supplied public keys, unconditionally -- a gate-verified
      // caller could register as anyone else, taking over future calls to
      // that victim (see identityAllowed's own comment for the trust model).
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      directory.set(email.toLowerCase(), { holderPub, noisePub, lastSeen: Date.now() });
      if (gateVerifiedEmail(req)) {
        const pass = devicePasses.of(req);
        mailbox.sawKey(email.toLowerCase(), holderPub, noisePub, pass?.email === email.toLowerCase() ? pass.id : undefined, String(install || ''));
      }
      return json(res, 200, { ok: true });
    }

    // The family app's web client hands over where its device can be woken. Unlike /api/register these two require a
    // gate-verified identity: whoever registers a device here is told who calls that account.
    if (req.method === 'POST' && (url.pathname === '/api/push/register' || url.pathname === '/api/push/unregister')) {
      const { email, token, key, holderPub, app } = await readBody(req);
      const verified = gateVerifiedEmail(req);
      if (!verified) return json(res, 401, { error: 'login required' });
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      if (typeof token !== 'string' || !/^[\w:.-]{20,4096}$/.test(token)) return json(res, 400, { error: 'bad token' });
      if (url.pathname === '/api/push/unregister') {
        push.unregister(verified, token);
        return json(res, 200, { ok: true });
      }
      if (!push.enabled) return json(res, 503, { error: 'push is not configured' });
      if (pushRegisterRateLimited(verified)) return json(res, 429, { error: 'too many registrations -- try again in a moment' });
      if (!HEX64.test(holderPub) || typeof key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(key)) {
        return json(res, 400, { error: 'holderPub must be 64 hex characters, key 32 bytes in base64' });
      }
      const pass = devicePasses.of(req);
      push.register(verified, { token, key, holderPub, app: typeof app === 'string' ? app.slice(0, 20) : undefined, passId: pass?.email === verified ? pass.id : undefined });
      const renewed = devicePasses.renewedCookie(req);
      if (renewed) res.setHeader('set-cookie', renewed);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/report') {
      const me = gateVerifiedEmail(req);
      if (!me) return json(res, 401, { error: 'login required' });
      if (!reports.enabled) return json(res, 503, { error: 'no reports' });
      if (reportRateLimited(me)) return json(res, 429, { error: 'too many reports' });
      const pass = devicePasses.of(req);
      const wrong = reports.add(me, pass?.email === me ? pass.name : '', (await readBody(req)) || {});
      return wrong ? json(res, 400, { error: wrong }) : json(res, 200, { ok: true });
    }

    // Mailbox (mailbox.js). Always needs a verified identity: it decides whose mail this is.
    if (url.pathname.startsWith('/api/mailbox/')) {
      const me = gateVerifiedEmail(req);
      if (!me) return json(res, 401, { error: 'login required' });
      if (!mailbox.enabled) return json(res, 503, { error: 'no mailbox' });
      const what = `${req.method} ${url.pathname.slice('/api/mailbox/'.length)}`;
      const q = (name) => url.searchParams.get(name) || '';
      if (what === 'GET keys') {
        return json(res, 200, { keys: mailbox.keysOf(q('email').trim().toLowerCase()).map((k) => k.noisePub) });
      }
      if (what === 'POST start') {
        // headers for 20 people with 5 devices each do not fit into readBody's 64 KB
        const { to, parts, sealed, quiet } = JSON.parse((await readBytes(req, 512 * 1024)).toString() || '{}') || {};
        const several = Array.isArray(to);
        if (!several && typeof to !== 'string') return json(res, 400, { error: 'to required' });
        if (mailRateLimited(me)) return json(res, 429, { error: 'too many messages -- try again in a moment' });
        const address = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : null);
        const r = mailbox.start(me, { to: several ? to.map((one) => ({ ...one, email: address(one?.email) })) : address(to), parts, sealed, quiet });
        if (r.error) return json(res, r.status, { error: r.error });
        return json(res, 200, several ? r : { id: r.id });
      }
      if (what === 'POST part') {
        const bytes = await readBytes(req, PART_BYTES);
        const r = mailbox.part(me, q('id'), Number(q('n')), bytes);
        if (r.error) return json(res, r.status, { error: r.error });
        for (const one of r.stored || []) announceMail(me, one);
        return json(res, 200, { ready: r.ready });
      }
      if (what === 'GET inbox') return json(res, 200, { items: mailbox.inbox(me, q('key'), q('install'), q('skip').split(',', 20)) });
      if (what === 'GET read') {
        const bytes = mailbox.read(me, q('key'), q('id'), Number(q('n')), q('install'));
        if (!bytes) return json(res, 404, { error: 'gone' });
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'no-store' });
        return res.end(bytes);
      }
      if (what === 'POST done') {
        const { id, key, install } = await readBody(req);
        mailbox.done(me, key, id, String(install || ''));
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'not found' });
    }

    if (req.method === 'POST' && url.pathname === '/api/heartbeat') {
      const { email } = await readBody(req);
      // CADS-webconference-demo#73: no check here let a gate-verified
      // caller keep ANY registered user's presence artificially fresh
      // forever (POST {email:"victim@..."} every 15s), same class of gap
      // #9/f2d199f fixed for register/call/incoming -- this predates that
      // fix, which didn't touch this endpoint.
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const entry = directory.get((email || '').toLowerCase());
      if (!entry) return json(res, 404, { error: 'not registered' });
      entry.lastSeen = Date.now();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/presence') {
      const email = (url.searchParams.get('email') || '').toLowerCase();
      return json(res, 200, { online: isOnline(directory.get(email), email) });
    }

    // Presence lookup for the caller's OWN contact list -- CADS-webconference-demo#11:
    // this used to return the FULL directory (every email that has ever
    // registered here, anywhere), regardless of who asked -- a real PII leak
    // (email enumeration) and a presence oracle (who's online right now) for
    // anyone who could reach this endpoint at all. contacts.js's refreshContacts()
    // already only ever used this to annotate presence for myContacts.all()
    // -- it never needed anyone else's entries -- so scoping the response to
    // an explicit, caller-supplied list changes no real behavior, just closes
    // the leak. `emails` unset/empty deliberately returns nothing rather than
    // falling back to the old full-directory behavior for an unpatched caller.
    if (req.method === 'GET' && url.pathname === '/api/contacts') {
      const requested = (url.searchParams.get('emails') || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const contacts = requested
        // reachable: not here right now, but a call would ring on their phone
        .map((email) => ({ email, online: isOnline(directory.get(email), email), reachable: !!push.holderPubOf(email) }))
        .sort((a, b) => a.email.localeCompare(b.email));
      return json(res, 200, { contacts });
    }

    // Lets the frontend decide whether to show admin-only UI (the revoke
    // panel) at all -- returns only a boolean, never the admin list itself.
    // CADS-webconference-demo#46: used to trust a client-supplied ?email=
    // instead of the gate-verified X-Gate-Email header (same pattern
    // /api/whoami already gets right, above) -- the "only a boolean, so it
    // can't enumerate admins" comment was wrong: a boolean per arbitrary
    // *chosen* identity is exactly an enumeration oracle, one guess per
    // request, no auth required at all. Answers only about the CALLER now
    // (whoever the gate actually verified), never an arbitrary queried
    // identity -- absent X-Gate-Email (tunnel isn't gated, or this is the
    // free-text/no-login identity path) means no verified caller exists, so
    // isAdmin is unconditionally false rather than trusting a guess.
    if (req.method === 'GET' && url.pathname === '/api/is-admin') {
      const email = (req.headers['x-gate-email'] || '').trim().toLowerCase();
      // never through a device pass: administration needs a real login
      return json(res, 200, { isAdmin: !devicePasses.of(req) && !!email && ADMIN_EMAILS.size > 0 && ADMIN_EMAILS.has(email) });
    }

    // Add/remove an email on the tunnel's login allow-list (who's permitted
    // to pass the gate at all) -- proxies the control plane's own portal
    // form-POST routes (login_allowlist_add_route/_remove_route in
    // CADS-Tunnel's portal_api.rs), reusing the exact same session-cookie
    // credential cpFetch() already holds for channel registration.
    // CADS-webconference-demo#10: adding used to be open to ANY gate-verified
    // caller, for an ARBITRARY email -- not "add myself," an actual
    // privilege-escalation surface into the tunnel's login system (self-
    // approve any account, not just your own). Gated to ADMIN_EMAILS now,
    // the same as remove already was. msgSearchForm's "add a contact"
    // action in app.js already treats this call as best-effort (the contact
    // still gets added locally, and the invited person still gets a
    // contact-request notification, either way) -- a non-admin adding
    // someone not yet on the allow-list now needs that person to separately
    // self-request access via the #36 flow (request-access.html) for an
    // admin to approve, rather than being silently self-granted.
    if (req.method === 'POST' && url.pathname === '/api/allowlist/add') {
      if (!TUNNEL_ID) return json(res, 503, { error: 'WEBCONFERENCE_TUNNEL_ID not configured' });
      const { email } = await readBody(req);
      if (!email) return json(res, 400, { error: 'email required' });
      if (!requireAdmin(req, res)) return;
      const err = await allowlistAdd(email);
      if (err) return json(res, 502, err);
      return json(res, 200, { ok: true });
    }
    // Contact requests: "I added you" shows up in the OTHER person's
    // Requests tab so adding someone isn't silently one-sided. POST is
    // idempotent per (from,to) pair (no duplicate entries); GET returns and
    // leaves the list intact (the client itself tracks which it has already
    // shown, same as /api/incoming's own polling model) so a page reload
    // doesn't lose a still-unactioned request; DELETE clears one entry once
    // the recipient accepts or declines it.
    if (req.method === 'POST' && url.pathname === '/api/contact-requests') {
      const { fromEmail, toEmail } = await readBody(req);
      if (![fromEmail, toEmail].every((e) => typeof e === 'string' && e.trim() && e.length <= 254)) return json(res, 400, { error: 'fromEmail and toEmail required' });
      // CADS-webconference-demo#73: fromEmail was trusted outright -- a
      // gate-verified caller could POST {fromEmail:"victim@...", toEmail:
      // "anyone@..."} and the recipient would see a request that appears
      // to come FROM the victim (toEmail deliberately stays unchecked --
      // sending someone a request is the whole point). Same impersonation
      // class #9/f2d199f fixed for /api/call and /api/register.
      if (!identityAllowed(req, fromEmail)) return json(res, 403, { error: 'fromEmail does not match your verified identity', code: 'identity_mismatch' });
      const to = toEmail.trim().toLowerCase();
      const from = fromEmail.trim().toLowerCase();
      const list = contactRequests.get(to) || [];
      if (!list.some((r) => r.fromEmail.toLowerCase() === from)) {
        if (contactRequestRateLimited(from)) return json(res, 429, { error: 'too many contact requests -- try again later' });
        list.push({ fromEmail: fromEmail.trim(), createdAt: Date.now() });
        contactRequests.set(to, list);
        persistContactRequests();
        // As a message from them, which every app version understands. Not to somebody who has them already (or blocked
        // them): there would be nothing to see.
        if (gateVerifiedEmail(req) && !syncStore.isContact(to, from) && !contactPushRateLimited(`${from} ${to}`)) void push.sendAll(to, { type: 'mail', from }, MAIL_PUSH_TTL_S);
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/contact-requests') {
      const rawEmail = url.searchParams.get('email') || '';
      // CADS-webconference-demo#73: no check here made this an enumeration
      // oracle -- any gate-verified caller could read who's been sending a
      // victim contact requests (fromEmail + createdAt per entry) via
      // ?email=victim@..., the same PII-leak class as #11/#61.
      if (!identityAllowed(req, rawEmail)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const email = rawEmail.trim().toLowerCase();
      return json(res, 200, { requests: contactRequests.get(email) || [] });
    }
    if (req.method === 'POST' && url.pathname === '/api/contact-requests/clear') {
      const { email, fromEmail } = await readBody(req);
      // CADS-webconference-demo#73: checked against `email` (whose inbox
      // this clears), not `fromEmail` (which entry to remove from it) --
      // without this a gate-verified caller could wipe a victim's pending
      // inbound contact requests before they're ever seen (delivery DoS).
      // fromEmail deliberately stays unchecked, same reasoning as toEmail
      // above: it names which existing entry to drop, not who's acting.
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const to = (email || '').trim().toLowerCase();
      const list = contactRequests.get(to);
      if (list) {
        const rest = list.filter((r) => r.fromEmail.toLowerCase() !== String(fromEmail || '').trim().toLowerCase());
        if (rest.length) contactRequests.set(to, rest);
        else contactRequests.delete(to);
        if (rest.length !== list.length) persistContactRequests();
      }
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/allowlist/remove') {
      if (!TUNNEL_ID) return json(res, 503, { error: 'WEBCONFERENCE_TUNNEL_ID not configured' });
      const { email } = await readBody(req);
      if (!email) return json(res, 400, { error: 'email required' });
      // CADS-webconference-demo#9/#10/#169: same fix as /api/is-admin (#46)
      // and approve/decline (#41) -- was checking the client-supplied
      // callerEmail body field, letting any gate-admitted non-admin spoof
      // it to a real admin's address and revoke anyone's access.
      if (!requireAdmin(req, res)) return;
      // The devices first: they must not stay open because the control plane does not answer.
      const gone = String(email).trim().toLowerCase();
      const locked = revokeDevicePasses((p) => p.email === gone, { lost: true });
      const err = await allowlistRemove(email);
      if (err) return json(res, 502, err);
      if (!locked) return json(res, 500, { error: 'login removed, but locking the account\'s devices could not be saved' });
      return json(res, 200, { ok: true });
    }

    // CADS-webconference-demo#36: a brand-new self-registered user hits the
    // gate's own rejection page (control plane, a separate repo) with no
    // actionable next step -- every existing contact-add path requires
    // already being admitted. POST here is reachable WITHOUT passing the
    // gate (see Caddyfile.selfservice's @exempt matcher) so a rejected
    // registrant has somewhere to go; GET/approve/decline stay behind the
    // normal gate (part of /api/*, not exempted) and approve is admin-only,
    // matching /allowlist/remove's own gate -- same reasoning: letting any
    // already-admitted caller grant a THIRD party's access is a bigger
    // privilege than adding your own contact.
    if (req.method === 'POST' && url.pathname === '/api/access-requests') {
      // CADS-webconference-demo#41 (finding 2): the one gate-exempt,
      // fully-unauthenticated endpoint in this bridge -- rate-limited per
      // IP, email-format-checked, and capped in total, see the constants'
      // own comment above for why.
      // Only a new, valid address counts: junk must not lock out the
      // person who asks next.
      const { email } = await readBody(req);
      if (typeof email !== 'string' || email.length > 254 || !EMAIL_RE.test(email.trim())) return json(res, 400, { error: 'a valid email is required' });
      const key = email.trim().toLowerCase();
      pruneAccessRequests();
      if (!accessRequests.has(key)) {
        if (accessRequestRateLimited(clientIp(req))) return json(res, 429, { error: 'too many requests -- try again later' });
        // Full: whoever is waiting stays. This one is told, and the admin sees `full` and can clear the list.
        if (accessRequests.size >= ACCESS_REQUEST_MAX_PENDING) return json(res, 429, { error: 'too many people are waiting -- please contact the administrator directly', code: 'full' });
        accessRequests.set(key, { email: email.trim(), createdAt: Date.now() });
        persistAccessRequests();
        notifyAccessRequest();
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/access-requests') {
      // CADS-webconference-demo#61: the write side of this feature
      // (approve/decline, right below) was made admin-only in #41 -- this
      // read side wasn't, even though app.js's own UI comment already
      // called the list admin-only. Any gate-admitted non-admin could
      // fetch() this directly and enumerate pending requesters' emails
      // regardless of the UI panel being hidden for them. Same
      // X-Gate-Email / ADMIN_EMAILS check as approve/decline, so the
      // "admin-only" claim is actually true at the server, not just in
      // the client.
      if (!requireAdmin(req, res)) return;
      pruneAccessRequests();
      return json(res, 200, { requests: [...accessRequests.values()].sort((a, b) => a.createdAt - b.createdAt), full: accessRequests.size >= ACCESS_REQUEST_MAX_PENDING });
    }
    // Somebody flooded the list. People who really wait have to ask again, or are admitted by their address.
    if (req.method === 'POST' && url.pathname === '/api/access-requests/clear') {
      await readBody(req);
      if (!requireAdmin(req, res)) return;
      accessRequests.clear();
      persistAccessRequests();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/access-requests/approve') {
      if (!TUNNEL_ID) return json(res, 503, { error: 'WEBCONFERENCE_TUNNEL_ID not configured' });
      const { email } = await readBody(req);
      if (!email) return json(res, 400, { error: 'email required' });
      // CADS-webconference-demo#41 (finding 1): used to check the
      // client-supplied `callerEmail` body field -- any gate-admitted
      // NON-admin could POST callerEmail: "<a real admin's email>" and
      // approve/decline arbitrary requests, bypassing the admin-only gate
      // this feature claims to have. X-Gate-Email is the same
      // gate-verified signal /api/whoami and (#46) /api/is-admin already
      // trust -- never client-supplied, set by Caddy's forward_auth only
      // after a real verified session.
      if (!requireAdmin(req, res)) return;
      const err = await allowlistAdd(email);
      if (err) return json(res, 502, err);
      accessRequests.delete(email.trim().toLowerCase());
      persistAccessRequests();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/access-requests/decline') {
      const { email } = await readBody(req);
      if (!email) return json(res, 400, { error: 'email required' });
      // CADS-webconference-demo#41 (finding 1) -- see approve's matching comment.
      if (!requireAdmin(req, res)) return;
      accessRequests.delete(email.trim().toLowerCase());
      persistAccessRequests();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/call') {
      // CADS-webconference-demo#12 (finding 8) -- see callRateLimited's own
      // comment for why this falls back to IP. CADS-webconference-demo#163:
      // prefer the gate-verified email when one exists, same reasoning as
      // /api/ice-config's own limiter -- this bridge sits behind one tunnel
      // address, so a pure per-IP key can bucket every distinct real user
      // together into one shared budget. Falls back to IP exactly as
      // before on an ungated deployment, which has no verified identity to
      // key on at all.
      if (callRateLimited(gateVerifiedEmail(req) || clientIp(req))) return json(res, 429, { error: 'too many calls -- try again in a moment' });
      const { fromEmail, toEmail, transport, kind } = await readBody(req);
      // CADS-webconference-demo#9: fromEmail used to be trusted outright --
      // a gate-verified caller could place a call "from" any registered
      // victim and receive grantForCaller, joining as that victim. toEmail
      // deliberately ISN'T checked here -- calling someone else is the
      // whole point of this endpoint.
      if (!identityAllowed(req, fromEmail)) return json(res, 403, { error: 'fromEmail does not match your verified identity', code: 'identity_mismatch' });
      const from = (fromEmail || '').toLowerCase();
      const to = (toEmail || '').toLowerCase();
      const caller = directory.get(from);
      const callee = directory.get(to);
      if (!caller) return json(res, 400, { error: 'caller not registered' });
      // CADS-webconference-demo#157: isOnline(entry, email) can return true from
      // the WS-socket check alone even when `entry` (directory.get(to)) is
      // undefined -- a callee whose WS reconnected without re-registering in
      // the directory (e.g. after a bridge restart wiped it). Falling through
      // to `callee.holderPub` below then threw a TypeError evaluated inside
      // the mintGrants try/catch, surfacing as a generic 500 "grant minting
      // failed" instead of the honest 'offline' this caller actually needs
      // (prompting their own re-register, see the heartbeat-retry fix
      // alongside this one).
      const requestedKind = kind === 'chat-delivery' ? 'chat-delivery' : 'call';
      const online = !!callee && isOnline(callee, to);
      // Not here, but the family app on their phone can be woken for a call (never for a silent chat delivery).
      const calleeHolderPub = online ? callee.holderPub : requestedKind === 'call' && push.holderPubOf(to);
      if (!calleeHolderPub) return json(res, 200, { status: 'offline' });
      let minted;
      try {
        minted = await mintGrants(caller.holderPub, calleeHolderPub);
      } catch (e) {
        // CADS-webconference-demo#31: e.message here can be raw execFile
        // internals (stderr from the grant binary, an ENOENT-shaped path
        // error) -- logged in full server-side, generic to the client.
        console.error(`bridge: grant minting failed: ${e.message}`);
        return json(res, 500, { error: 'grant minting failed' });
      }
      // CADS-webconference-demo#158: the channel id is deterministic per
      // holder-pubkey pair (channel_id_for_link(operator, holder_a,
      // holder_b)), so a silent chat-delivery call (sent right after
      // composing a message, and by the periodic background-delivery
      // sweep) and a real call between the SAME two people land on the
      // exact same channel -- and pendingCalls.set() below used to
      // overwrite whichever entry was already there unconditionally. The
      // callee auto-accepts a chat-delivery session with no user action, so
      // a chat-delivery request arriving while a real call is still ringing
      // (or already accepted) silently replaced it -- the caller's own
      // pollCallStatus then saw 'accepted_and_registered' from the
      // chat-delivery session's own attest flow, even though the callee
      // never actually answered anything. Refuse the chat-delivery instead
      // of clobbering a live call-kind entry for this exact channel; a real
      // call is still allowed to proceed over a leftover chat-delivery
      // entry (those are ephemeral and never shown to either user, so
      // nothing is lost by superseding one).
      const existingForChannel = pendingCalls.get(minted.channel);
      const existingStillLive = existingForChannel && (
        existingForChannel.status?.state === 'accepted_and_registered'
          ? Date.now() - existingForChannel.createdAt <= ACCEPTED_CALL_STALE_MS
          : Date.now() - existingForChannel.createdAt <= CALL_TTL_MS
      );
      if (requestedKind === 'chat-delivery' && existingStillLive && existingForChannel.kind !== 'chat-delivery') {
        return json(res, 200, { status: 'busy' });
      }
      const call = {
        channel: minted.channel,
        operatorPub: minted.operatorPub,
        callerEmail: from,
        calleeEmail: to,
        calleeHolderPub,
        // The channel id is the same for every call between two people, so a push needs its own id per attempt.
        callId: crypto.randomUUID(),
        grantForCaller: minted.grantA,
        grantForCallee: minted.grantB,
        // 'webrtc' (default) or 'channel' -- caller's choice, both sides use
        // the same value so they agree on how media/chat travel (see app.js).
        transport: transport === 'channel' ? 'channel' : 'webrtc',
        // 'call' (default, rings + shows the incoming card) or
        // 'chat-delivery' (silent -- the callee auto-attests with no UI at
        // all, see showIncoming's branch in app.js). Threaded through so a
        // background message flush never surfaces a ringing card for
        // something the recipient never asked to be interrupted for.
        kind: requestedKind,
        createdAt: Date.now(),
        callerAttest: null,
        calleeAttest: null,
        status: { state: 'ringing' },
      };
      pendingCalls.set(call.channel, call);
      // A silent chat delivery must not hide a call that is ringing: everybody's queued messages arrive the moment a
      // woken phone comes online, which is exactly when that phone looks up the call it was woken for.
      const ringing = pendingCalls.get(incomingByEmail.get(to));
      if (call.kind === 'call' || ringing?.kind !== 'call' || ringing.status.state !== 'ringing') incomingByEmail.set(to, call.channel);
      // Push immediately if the callee has live WS connections -- falls back
      // to their own /api/incoming poll (still running regardless) if not.
      wsPush(to, { type: 'incoming', channel: call.channel, fromEmail: call.callerEmail, grant: call.grantForCallee, ws: WS_URL, transport: call.transport, kind: call.kind },
        { newestOnly: call.kind === 'chat-delivery' });
      if (call.kind === 'call') {
        // Also when the callee counts as online: a phone that was just locked still does for up to a minute.
        const woken = push.send(to, calleeHolderPub, { type: 'call', callId: call.callId, channel: call.channel, from }, PUSH_CALL_TTL_S,
          { wanted: () => pendingCalls.get(call.channel) === call && call.status.state === 'ringing' });
        if (!online && !(await woken)) {
          if (pendingCalls.get(call.channel) === call) pendingCalls.delete(call.channel);
          if (incomingByEmail.get(to) === call.channel && !pendingCalls.has(call.channel)) incomingByEmail.delete(to);
          return json(res, 200, { status: 'offline' });
        }
      }
      return json(res, 200, { status: 'ringing', channel: call.channel, grant: call.grantForCaller, ws: WS_URL, transport: call.transport });
    }

    if (req.method === 'POST' && url.pathname === '/api/attest') {
      // {channel, role: 'caller'|'callee', holderPub, noisePub, attestation}
      const { channel, role, holderPub, noisePub, attestation } = await readBody(req);
      const call = pendingCalls.get(channel);
      if (!call) return json(res, 404, { error: 'no such pending call' });
      // CADS-webconference-demo#172: play channels share this map but are
      // registered through their own control-plane account (registerPlay,
      // /api/play/attest) -- never let the two credential domains mix.
      if (call.kind === 'play') return json(res, 404, { error: 'no such pending call' });
      const actualRole = participantRole(req, call);
      if (actualRole && actualRole !== role) return json(res, 403, { error: 'not a participant on this call in that role' });
      // CADS-webconference-demo#171: these forwarded straight to the
      // control plane (via tryRegister/cpFetch below) with no shape check
      // at all -- the play routes already apply this same HEX64/128-hex
      // validation to the identically-shaped fields on /api/play/attest.
      if (!HEX64.test(holderPub || '') || !HEX64.test(noisePub || '') || !/^[0-9a-f]{128}$/i.test(attestation || '')) {
        return json(res, 400, { error: 'bad attestation' });
      }
      const rec = { holder: holderPub, noise_pubkey: noisePub, noise_attestation: attestation };
      if (role === 'caller') call.callerAttest = rec;
      else if (role === 'callee') call.calleeAttest = rec;
      else return json(res, 400, { error: 'role must be caller or callee' });
      await tryRegister(call);
      return json(res, 200, { status: call.status });
    }

    if (req.method === 'POST' && url.pathname === '/api/cancel') {
      // Caller-initiated hangup of a still-ringing call (gave up, closed the
      // tab, etc). Mirrors /api/decline's fix in the other direction: without
      // this, the callee's incoming-call card had no way to learn the caller
      // moved on, so it kept ringing for the full 60s CALL_TTL_MS regardless.
      // Pushes an explicit dismissal over the callee's WS (if connected) so an
      // already-displayed card disappears immediately, not just on next poll.
      const { channel } = await readBody(req);
      const call = pendingCalls.get(channel);
      if (!call) return json(res, 404, { error: 'no such pending call' });
      if (call.kind === 'play') return json(res, 404, { error: 'no such pending call' });
      // CADS-webconference-demo#172: only the caller can cancel their own
      // call -- see participantRole's own comment.
      const cancelRole = participantRole(req, call);
      if (cancelRole && cancelRole !== 'caller') return json(res, 403, { error: 'only the caller can cancel this call' });
      // #69-follow: same clobber-guard as /api/decline below -- see that
      // comment for the full race. A stale cancel arriving after the call
      // already registered must not silently revert a genuine connection.
      if (call.status?.state === 'accepted_and_registered') {
        return json(res, 200, { ok: true, ignored: true, reason: 'call already accepted' });
      }
      const unanswered = call.status?.state === 'ringing';
      call.status = { state: 'cancelled' };
      if (incomingByEmail.get(call.calleeEmail) === channel) incomingByEmail.delete(call.calleeEmail);
      wsPush(call.calleeEmail, { type: 'cancelled', channel });
      pushRingingOver(call, unanswered);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/decline') {
      // Callee-initiated hangup of a still-ringing/pending call. Without this,
      // Decline only hid the card client-side -- the bridge kept the channel
      // in incomingByEmail until its 60s TTL, so the callee's own fallback
      // poll (every 3s) kept re-fetching and re-showing the same call,
      // looping regardless of whether the caller was still calling.
      // unanswered: nobody declined, the callee's client gave up ringing or is busy with another call.
      const { channel, unanswered } = await readBody(req);
      const call = pendingCalls.get(channel);
      if (!call) return json(res, 404, { error: 'no such pending call' });
      if (call.kind === 'play') return json(res, 404, { error: 'no such pending call' });
      // CADS-webconference-demo#172: only the callee can decline their own
      // call -- see participantRole's own comment.
      const declineRole = participantRole(req, call);
      if (declineRole && declineRole !== 'callee') return json(res, 403, { error: 'only the callee can decline this call' });
      // #69-follow: call.status is a single value keyed only by channel, but
      // a callee can have more than one tab/window open under the same
      // identity, each independently running its own 45s ring-timeout /
      // busy-guard auto-decline (app.js INCOMING_CARD_TIMEOUT_MS). If one
      // tab genuinely accepts (tryRegister above sets
      // 'accepted_and_registered' once both attestations land) and a
      // *different*, backgrounded tab's stray decline arrives afterward,
      // an unconditional overwrite here would revert the status back to
      // 'declined' -- the caller's pollCallStatus (app.js) would then see
      // "declined" for a call that was genuinely answered a moment earlier.
      // Reproduced live: caller reported seeing "declined" while the callee
      // had multiple tabs open, one of which had accepted. Once a call has
      // resolved to accepted_and_registered it's terminal from this
      // endpoint's perspective: ignore the stale decline instead of
      // silently reverting a successful call.
      if (call.status?.state === 'accepted_and_registered') {
        return json(res, 200, { ok: true, ignored: true, reason: 'call already accepted' });
      }
      const missed = unanswered === true && call.status?.state === 'ringing';
      call.status = { state: 'declined' };
      pushRingingOver(call, missed);
      if (incomingByEmail.get(call.calleeEmail) === channel) incomingByEmail.delete(call.calleeEmail);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/call-status') {
      const channel = url.searchParams.get('channel');
      const call = pendingCalls.get(channel);
      if (!call) return json(res, 404, { error: 'no such pending call' });
      if (call.kind === 'play') return json(res, 404, { error: 'no such pending call' });
      // CADS-webconference-demo#172: either participant may poll status,
      // but nobody else -- see participantRole's own comment.
      if (participantRole(req, call) === 'none') return json(res, 403, { error: 'not a participant on this call' });
      return json(res, 200, { status: call.status });
    }

    if (req.method === 'GET' && url.pathname === '/api/incoming') {
      // CADS-webconference-demo#9: the single most severe vector -- this
      // returns grant: call.grantForCallee, a bearer credential that joins
      // the call as the callee, to whoever asks with ?email=<anyone>. A
      // gate-verified caller could steal any other user's incoming call
      // grant with no check that they own that email at all.
      const rawEmail = url.searchParams.get('email') || '';
      if (!identityAllowed(req, rawEmail)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const email = rawEmail.toLowerCase();
      const channel = incomingByEmail.get(email);
      if (!channel) return json(res, 200, { incoming: null });
      const call = pendingCalls.get(channel);
      if (!call) {
        incomingByEmail.delete(email);
        return json(res, 200, { incoming: null });
      }
      return json(res, 200, { incoming: { channel: call.channel, fromEmail: call.callerEmail, grant: call.grantForCallee, ws: WS_URL, transport: call.transport, kind: call.kind } });
    }

    // CADS-webconference-demo#87/#88: accepts a batch of already-encrypted
    // chatStore rows (appended, deduped by conversation+seq+from -- same
    // dedupe key ChatStore.record()'s own received:true path already
    // uses) and/or a contacts/blocked tombstone-entries delta (merged via
    // mergeEntries, same rule as the client's own merge()). Any subset of
    // {messages, contacts, blocked} may be present -- callers push what
    // changed, not the whole state, keeping each call well under the
    // existing MAX_BODY_BYTES cap (this endpoint intentionally does NOT
    // get its own larger body limit -- see readBody's own #12 comment on
    // why 64KB exists at all; a device with a large backlog just calls
    // this multiple times).
    if (req.method === 'POST' && url.pathname === '/api/sync/push') {
      const { email, messages, contacts, blocked } = await readBody(req);
      if (!email) return json(res, 400, { error: 'email required' });
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const emailKey = email.toLowerCase();
      const state = syncStore.get(emailKey);
      const revisionBefore = state.nextRevision;
      if (Array.isArray(messages)) {
        for (const row of messages) {
          if (!row || typeof row.conversation !== 'string' || typeof row.seq !== 'number' || (row.from !== 'me' && row.from !== 'peer')) continue;
          const dup = state.messages.some((m) => m.conversation === row.conversation && m.seq === row.seq && m.from === row.from);
          if (dup) continue;
          // CADS-webconference-demo#87: a chunked row carries chunkIndex/
          // chunkCount + this chunk's own ciphertextChunk slice instead of
          // a complete ciphertext -- reassembled across however many
          // /sync/push calls it takes before landing in state.messages
          // exactly like a normal (small, single-request) row does.
          //
          // CADS-webconference-demo#160: chunkCount/chunkIndex were only
          // ever checked for being *a* number, with no upper bound --
          // `new Array(row.chunkCount)` for an attacker-chosen huge or
          // non-finite chunkCount (Infinity passes `> 0` outright) throws a
          // RangeError. MAX_SYNC_CHUNK_COUNT is generous for any real
          // upload (sync.js's own SYNC_CIPHERTEXT_CHUNK_BYTES means even
          // MAX_FILE_BYTES's largest legitimate attachment needs well under
          // this many chunks).
          // CADS-webconference-demo#160 (fixed up after the bounds check
          // below was added): a row carrying EITHER chunk field at all is
          // unambiguously meant as a chunk, never a complete row -- falling
          // through to the plain `pushSyncMessageRow(state, { ...row, ... })`
          // below for one that FAILS the bounds check would store it as a
          // bogus "complete" row anyway (chunkIndex/chunkCount/
          // ciphertextChunk dangling, no real `ciphertext` field at all),
          // not drop it as intended. Reject the whole row up front instead.
          if (row.chunkIndex !== undefined || row.chunkCount !== undefined) {
            if (!(Number.isInteger(row.chunkIndex) && row.chunkIndex >= 0 && Number.isInteger(row.chunkCount) && row.chunkCount > 0 && row.chunkCount <= MAX_SYNC_CHUNK_COUNT)) {
              continue;
            }
            const chunkKey = `${emailKey}:${row.conversation}:${row.seq}:${row.from}`;
            let pending = pendingChunkedMessages.get(chunkKey);
            if (row.chunkIndex === 0) {
              // Fresh start (or a retry-from-scratch after an earlier
              // attempt failed partway) -- always (re)initializes, never
              // appends onto a stale prior attempt's parts.
              const keys = pendingChunkKeysFor(emailKey);
              if (!pending && keys.length >= MAX_PENDING_CHUNKED_UPLOADS_PER_IDENTITY) {
                pendingChunkedMessages.delete(keys[0]); // oldest-first, same FIFO shape as MAX_SYNC_MESSAGES_PER_IDENTITY above
              }
              pending = {
                parts: new Array(row.chunkCount),
                received: 0,
                startedAt: Date.now(), // CADS-webconference-demo#160 -- see pruneExpiredChunkUploads below
                meta: { conversation: row.conversation, seq: row.seq, from: row.from, ts: row.ts, kind: row.kind, iv: row.iv, fileName: row.fileName, fileMimeType: row.fileMimeType, fileSize: row.fileSize },
              };
              pendingChunkedMessages.set(chunkKey, pending);
            }
            if (!pending || row.chunkCount !== pending.parts.length || row.chunkIndex >= pending.parts.length) continue; // no chunk 0 seen yet, or an inconsistent resend -- drop, client will retry from scratch
            if (pending.parts[row.chunkIndex] === undefined) pending.received++;
            pending.parts[row.chunkIndex] = Array.isArray(row.ciphertextChunk) ? row.ciphertextChunk : [];
            if (pending.received < pending.parts.length) continue; // still waiting on more chunks
            const ciphertext = pending.parts.flat();
            pendingChunkedMessages.delete(chunkKey);
            pushSyncMessageRow(state, { ...pending.meta, ciphertext, rev: state.nextRevision++ });
            continue;
          }
          pushSyncMessageRow(state, { ...row, rev: state.nextRevision++ });
        }
        // CADS-webconference-demo#77's own precedent: oldest-revision-first
        // eviction, extended by #160 to ALSO enforce a total-byte budget
        // (row count alone doesn't bound bytes -- see MAX_SYNC_BYTES_PER_IDENTITY's
        // own comment), not just a row count.
        let overflow = state.messages.length - MAX_SYNC_MESSAGES_PER_IDENTITY;
        while (overflow > 0 || state.approxMessageBytes > MAX_SYNC_BYTES_PER_IDENTITY) {
          if (!state.messages.length) break;
          popOldestSyncMessageRow(state);
          overflow--;
        }
      }
      // Every client sends its contacts every 20 s. Only a real change is worth writing the account's file.
      if (state.nextRevision !== revisionBefore) syncStore.changed(emailKey);
      if (contacts && typeof contacts.entries === 'object' && mergeEntries(state.contacts.entries, contacts.entries)) syncStore.changed(emailKey);
      if (blocked && typeof blocked.entries === 'object' && mergeEntries(state.blocked.entries, blocked.entries)) syncStore.changed(emailKey);
      return json(res, 200, { ok: true, revision: state.nextRevision - 1 });
    }

    // Pull everything this identity's sync state has past `since` (a
    // revision number the caller remembers from its last pull/push
    // response; 0 on a device's very first sync). One counter across every
    // conversation -- see the syncStore comment for why -- so a single
    // `since` value pages through all of them together; `contacts`/
    // `blocked` are returned in full each time (their entries maps stay
    // small, no pagination needed) for the caller to merge() locally.
    if (req.method === 'GET' && url.pathname === '/api/sync/pull') {
      const email = (url.searchParams.get('email') || '').toLowerCase();
      if (!email) return json(res, 400, { error: 'email required' });
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      const asked = Number(url.searchParams.get('since') || 0);
      const state = syncStore.get(email);
      // A revision this store never gave out: it was restored from an older state, so the client starts over.
      const since = asked < state.nextRevision ? asked : 0;
      // The caller pages via the returned nextSince. A page that never arrives completely is asked for again and again,
      // so it is limited in bytes as well; one row always goes out, however large.
      const SYNC_PULL_PAGE = 200;
      const SYNC_PULL_BYTES = 2 * 1024 * 1024;
      const rows = [];
      let bytes = 0;
      for (const m of state.messages) {
        if (m.rev <= since) continue;
        if (rows.length === SYNC_PULL_PAGE || bytes >= SYNC_PULL_BYTES) break;
        bytes += JSON.stringify(m).length;
        if (rows.length && bytes > SYNC_PULL_BYTES) break;
        rows.push(m);
      }
      const nextSince = rows.length ? rows[rows.length - 1].rev : asked;
      // store: changes when rows may have been lost, see sync-store.js. The client then sends and fetches everything once.
      return json(res, 200, { messages: rows, nextSince, store: state.store, contacts: state.contacts, blocked: state.blocked });
    }

    // New device: publishes its ephemeral ECDH public key under a short
    // code it displays to the user. Gate-verified when a session exists
    // (identityAllowed), but ALSO reachable ungated -- this app supports a
    // free-text/no-login identity mode (see identityAllowed's own comment)
    // where there's no session to verify against at all, and the pairing
    // CODE is the only proof of "same person, both devices" available in
    // that mode. Overwrites any existing offer for the same code (a retry
    // after a network blip shouldn't need a fresh code).
    if (req.method === 'POST' && url.pathname === '/api/pair/offer') {
      if (pairingRateLimited(gateVerifiedEmail(req) || clientIp(req))) return json(res, 429, { error: 'too many pairing attempts, try again later' });
      prunePairingOffers();
      const { email, code, tempPubKeyJwk } = await readBody(req);
      if (!email || !EMAIL_RE.test(email.trim())) return json(res, 400, { error: 'a valid email is required' });
      if (!code || !PAIRING_CODE_RE.test(code)) return json(res, 400, { error: 'invalid pairing code' });
      if (!tempPubKeyJwk || typeof tempPubKeyJwk !== 'object') return json(res, 400, { error: 'tempPubKeyJwk required' });
      if (!identityAllowed(req, email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      // CADS-webconference-demo#173: this used to overwrite any existing
      // offer for the same code unconditionally -- the 8-char code space
      // (~37 bits, per PAIRING_CODE_RE's own comment) makes a genuine
      // collision within the 5-minute window astronomically unlikely, but
      // nothing stopped a second, different tempPubKeyJwk from landing for
      // a code already in use (a race, or a deliberate second offer) and
      // silently replacing it -- the delivering (already-paired) device
      // would then encrypt the real identity to whichever key won the
      // race, with no way to tell. Refuse a second DIFFERENT key for a
      // still-unexpired code; the SAME key resubmitting (e.g. a retried
      // request) is allowed and just refreshes offeredAt.
      const existingOffer = pairingOffers.get(code);
      if (existingOffer && (existingOffer.tempPubKeyJwk?.x !== tempPubKeyJwk.x || existingOffer.tempPubKeyJwk?.y !== tempPubKeyJwk.y)) {
        return json(res, 409, { error: 'this pairing code is already in use' });
      }
      pairingOffers.set(code, { email: email.toLowerCase(), tempPubKeyJwk, offeredAt: Date.now(), result: null });
      return json(res, 200, { ok: true });
    }

    // Existing/already-paired device: user typed in the code shown on the
    // new device. Fetches just enough to encrypt to it -- never the offer
    // holder's email is NOT what authorizes this (the code itself is the
    // only secret exchanged out-of-band); this only leaks the temp pubkey
    // for a still-pending, not-yet-delivered offer, which is public key
    // material by definition.
    if (req.method === 'GET' && url.pathname === '/api/pair/lookup') {
      // CADS-webconference-demo#135: this was the one pairing endpoint missing the
      // pairingRateLimited check /pair/offer and /pair/deliver both have -- PAIRING_CODE_RE's
      // own comment claims the 8-char (~37 bit) code space is "brute-force bounded further by
      // the rate limiter below", but a free, side-effect-free GET is exactly what an attacker
      // would use to enumerate active codes before spending their limited /deliver attempts on
      // a confirmed hit. Same limiter, same per-IP key, closing the actual guessing surface.
      if (pairingRateLimited(gateVerifiedEmail(req) || clientIp(req))) return json(res, 429, { error: 'too many pairing attempts, try again later' });
      prunePairingOffers();
      const code = (url.searchParams.get('code') || '').toUpperCase();
      const offer = pairingOffers.get(code);
      if (!offer || offer.result) return json(res, 404, { error: 'no such pending pairing code' });
      return json(res, 200, { tempPubKeyJwk: offer.tempPubKeyJwk });
    }

    // Existing/already-paired device: delivers the real identity, ECDH-
    // encrypted to the new device's temp public key from /api/pair/lookup.
    // This bridge stores oldDevicePubKeyJwk/iv/ciphertext opaquely -- it
    // has neither ECDH private key, so it can't decrypt this any more than
    // a relay hop on the ws_channel transport the account owner originally
    // asked for could have. Single delivery per code (result set once,
    // /api/pair/poll below consumes and deletes it) -- a second delivery
    // attempt for an already-fulfilled code is rejected, not overwritten.
    if (req.method === 'POST' && url.pathname === '/api/pair/deliver') {
      if (pairingRateLimited(gateVerifiedEmail(req) || clientIp(req))) return json(res, 429, { error: 'too many pairing attempts, try again later' });
      prunePairingOffers();
      const { code: rawCode, oldDevicePubKeyJwk, iv, ciphertext } = await readBody(req);
      const code = (rawCode || '').toUpperCase();
      const offer = pairingOffers.get(code);
      if (!offer) return json(res, 404, { error: 'no such pending pairing code' });
      if (offer.result) return json(res, 409, { error: 'this pairing code was already used' });
      // When gated, the delivering device's OWN verified email must match
      // the offer's claimed email -- stops a gate-verified caller from
      // delivering (encrypted, so not a confidentiality issue, but still a
      // pointless-at-best action) into a pairing session for a different
      // account than their own.
      if (!identityAllowed(req, offer.email)) return json(res, 403, { error: 'email does not match your verified identity', code: 'identity_mismatch' });
      if (!oldDevicePubKeyJwk || !iv || !ciphertext) return json(res, 400, { error: 'oldDevicePubKeyJwk, iv, ciphertext required' });
      offer.result = { oldDevicePubKeyJwk, iv, ciphertext, deliveredAt: Date.now() };
      return json(res, 200, { ok: true });
    }

    // New device: polls until the existing device has delivered. Consumes
    // (deletes) the offer once returned -- single-use, so a stolen/guessed
    // code can't be replayed after the legitimate new device already
    // claimed it.
    if (req.method === 'GET' && url.pathname === '/api/pair/poll') {
      prunePairingOffers();
      const code = (url.searchParams.get('code') || '').toUpperCase();
      const offer = pairingOffers.get(code);
      if (!offer || !offer.result) return json(res, 200, { ready: false });
      pairingOffers.delete(code);
      return json(res, 200, { ready: true, ...offer.result });
    }

    json(res, 404, { error: 'not found' });
  } catch (e) {
    // CADS-webconference-demo#31: this used to return e.message verbatim to
    // the client for ANY uncaught error, including a JSON.parse failure on
    // a malformed body (readBody) surfacing its raw parse message, and
    // (were one to ever reach here) a stack-trace-adjacent detail from
    // somewhere deeper. Malformed input is a client mistake worth a real
    // 400 with a real reason; anything else is unexpected enough that the
    // client doesn't need (and shouldn't get) the internals -- logged
    // server-side in full instead, where whoever operates this bridge can
    // actually act on it.
    if (e instanceof SyntaxError) {
      return json(res, 400, { error: 'invalid JSON body' });
    }
    if (e.message === 'request body too large') {
      return json(res, 413, { error: e.message }); // readBody's own message is already client-safe, not internal detail
    }
    console.error(`bridge: unhandled error on ${req.method} ${url.pathname}:`, e);
    json(res, 500, { error: 'internal error' });
  }
});

server.on('upgrade', (req, socket, head) => {
  // CADS-webconference-demo#161: this whole handler ran with no try/catch at
  // all -- an uncaught exception here (starting with new URL() below, for
  // the same malformed-target reason as the request handler's own fix)
  // becomes an uncaught exception in Node's 'upgrade' event, which
  // terminates the process by default, same bridge-wide impact as the
  // request-handler case.
  try {
  if (!cameThroughProxy(req) || fromAnotherSite(req)) {
    console.warn('bridge: WS upgrade rejected -- not through the proxy, or from another site');
    socket.destroy();
    return;
  }
  const url = new URL(req.url, 'http://bridge');
  const rawEmail = url.searchParams.get('email') || '';
  const email = rawEmail.toLowerCase();
  const key = req.headers['sec-websocket-key'];
  if (url.pathname !== '/api/ws' || !email || !key) {
    // CADS-webconference-demo#65: this destroy (and the identityAllowed one
    // below) used to be completely silent -- a rejected WS upgrade just
    // vanished as a raw socket close, indistinguishable from a genuine
    // network-level drop by anyone looking at server-side logs. Logging why
    // turned out to matter live: it's what let a real live-reported
    // "Connection trouble" recurrence be conclusively ruled OUT as an
    // app-level rejection (zero log lines here across the reproduction
    // window) rather than staying an open question about whether the fix
    // in bf8f424 was actually complete.
    console.warn(`bridge: WS upgrade rejected -- pathname=${url.pathname} email=${email ? who(email) : '(empty)'} hasKey=${!!key}`);
    socket.destroy();
    return;
  }
  // CADS-webconference-demo#9: without this check
  // an attacker connecting as the victim's email received the victim's own
  // incoming-call grant over this socket (wsPush in /api/call). Same
  // gate-verified-header check as every other identity-sensitive endpoint;
  // this request goes through the SAME Caddy route (gate check, then
  // reverse_proxy) as any other /api/* call before it ever reaches here, so
  // X-Gate-Email should be present under the same conditions it is
  // anywhere else.
  if (!identityAllowed(req, rawEmail)) {
    const verified = gateVerifiedEmail(req);
    console.warn(`bridge: WS upgrade rejected -- identityAllowed false for claimed=${who(email)} verified=${verified ? who(verified) : '(none)'}`);
    socket.destroy();
    return;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${wsAcceptKey(key)}\r\n\r\n`
  );
  socket.devicePassId = devicePasses.of(req)?.id;
  wsAttachReader(socket, () => wsDrop(email, socket));
  wsAdd(email, socket);
  } catch (e) {
    console.error('bridge: unhandled error on WS upgrade:', e);
    try { socket.destroy(); } catch (_) {}
  }
});

// CADS-webconference-demo#12 (finding 7): Node has no default request
// timeout as of the version this runs on -- a slowloris client (headers or
// body trickled in at ~1 byte/sec) held a connection, and readBody's own
// accumulation, open indefinitely. headersTimeout bounds how long the
// initial request line + headers can take to arrive; requestTimeout bounds
// the whole request (headers through body) -- both well above any
// legitimate real-world latency: a 512 KB mailbox part takes more than a
// minute on a weak mobile connection.
server.headersTimeout = 10_000;
server.requestTimeout = 300_000;

const [host, port] = LISTEN.split(':');
server.listen(Number(port), host, () => {
  const authMode = OIDC_CLIENT_ID && OIDC_CLIENT_SECRET
    ? 'service-account (self-refreshing)'
    : readSecret('CT_OIDC_TOKEN')
      ? 'static bearer token (will expire, no refresh)'
      : readSecret('CT_PORTAL_SESSION_COOKIE')
        ? 'portal session cookie (will expire in ~8h, no refresh; login-allowlist add/remove needs this regardless)'
        : 'NONE -- registration will fail';
  // the bound port, not the configured one: with port 0 the system picks a free one (tests)
  console.log(`webconference-demo-bridge listening on ${host}:${server.address().port} (cp=${CP_URL}, registration auth: ${authMode})`);
});
