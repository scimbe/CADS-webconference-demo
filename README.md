# Familienruf (CADS-webconference-demo)

Private video calls, chat, family groups and reactions for one family: a young child on a tablet, parents, and grandparents
who must find it simple. Three parts:

- **Web client**, this folder: static ES modules, no build step and no bundler. Start at `index.html` and `app.js`.
- **Bridge**, `bridge/server.js`: plain Node without dependencies. It knows who is there, makes phones ring, holds encrypted
  messages until they are fetched and syncs the devices of one person. It never sees what is said or written.
- **Android app**, `android/family` in [CADS-webconference-android](https://github.com/scimbe/CADS-webconference-android): shows
  this web client, keeps the sign-in and rings while it is closed.

It runs on one server with Docker Compose, `compose.webconference-demo.selfservice.yml`: the *origin* (Caddy: web client,
login check), the *bridge*, and the *agent*, which connects the two to the public address through a
[CADS-Tunnel](https://github.com/scimbe/CADS-Tunnel) plane. What is protected how, and what is not:
[docs/SICHERHEIT.md](docs/SICHERHEIT.md) (German). Setting up a new server: "Self-hosting" below.

## Operation

### Updating a running deployment (and rolling back)

Merging to `main` deploys nothing; an update is done by hand on the host, in this order:

1. Make a backup (`scripts/backup.sh`, below). Remember the rollback point: `git rev-parse HEAD`, and keep the running images, e.g.
   `docker tag <bridge image> webconference-bridge:previous` (`docker compose -f <file> images` lists them).
2. `git pull`, then `./build-wasm.sh` (the browser half of the wire protocol, `pkg/`).
3. **Rebuild the grant CLI.** The bridge image does not compile it: it copies the binary that is already in
   `video-call-grant/target/release/` (`additional_contexts: grant-bin`), so an `up --build` without this step
   silently keeps minting grants with the old binary. Build it with the version pinned in `video-call-grant/Cargo.toml`
   (`ct-common`, tag `v0.5.3`; `Cargo.lock` is committed):
   `cargo build --release --manifest-path video-call-grant/Cargo.toml`, or without a local toolchain
   `docker run --rm -v "$PWD/video-call-grant":/work -w /work rust:1-slim-bookworm cargo build --release`
   (bookworm like the bridge image: a binary built on a newer Debian does not start there, "GLIBC_2.38 not found").
   The bridge hands the CLI the key as a file (`--operator-private-file`); with a binary too old to know that, every call
   fails with "grant minting failed".
   v0.5.3 renamed `channel::verify` to `verify_stateless` (only used by the CLI's own tests); minting is
   byte-identical to the previous v0.4.13 build for the same keys, so grants and the edge are unaffected.
4. `docker compose -f compose.webconference-demo.selfservice.yml --env-file .env.selfservice up --build -d --no-deps
   webconference-demo-origin webconference-demo-bridge`. The client JavaScript and the Caddyfile are both part of the
   origin image, so a change of either recreates that container; a Caddyfile with a mistake already fails the build.
   The tunnel agent stays as it is, see "The tunnel agent" below. On a first installation leave out `--no-deps` and the
   names: the one-time `webconference-demo-bridge-init` service then runs first and gives the bridge's state volume to
   the unprivileged `node` user (uid 1000); it is safe to run again at any time. The bridge refuses to start, with a message naming
   the directory, if it still cannot write its state.
5. Check `docker compose ... logs webconference-demo-bridge` shows `listening`, then place a test call.

**Rollback:** `git checkout <rollback commit>`, repeat steps 2-4 from that commit (rebuild `pkg/` and the grant CLI
there, they are build outputs and not in git), or, if the images were kept, `docker tag` them back and run
`docker compose ... up -d --no-build`. An origin image from before the Caddyfile moved into it (December 2026) has none: use it only with the
compose file of its own commit, which mounts it. Nothing needs undoing in the data: the volume stays owned by uid 1000, which
the previous root-running bridge image can still write, and the state files keep their format. One exception: a bridge from
before December 2026 reads only `sync-store.json`, the synced history as it was at the update. What came later waits in
`sync-store.json.d` and is merged when the newer bridge is back.
Waiting group messages are ordinary items that an older bridge delivers as well, but it refuses new ones; they wait on the
sender's device. Contact requests (`contact-requests.json`) and `sync-store.json.d/*.unsaved` mean nothing to it.
Clients that were loaded after the update only need a page reload once the old version is back.

### The tunnel agent

A new `ct-agent` version and changed agent settings in the compose file apply only once the agent's container is recreated:
step 4 above with `webconference-demo-agent` as the only name. The site is away for some seconds; place a test call afterwards.
What the running container really has (memory limit in bytes, log limits, security options):

    docker inspect -f '{{.HostConfig.Memory}} {{json .HostConfig.LogConfig}} {{json .HostConfig.SecurityOpt}}' \
      $(docker ps -q --filter label=com.docker.compose.service=webconference-demo-agent)

`0`, an empty log `Config` and `null` mean that it still runs with settings from before the limits.

`start-webconference-on-boot.sh`, if the host runs it at boot, recreates **all** containers, the agent as well. Settings that
were never tried would then be tried by the next reboot, so recreate the agent on purpose first.

### The bridge's state

Everything is in the volume at `/srv/data`; always back up all of it. The synced history is one file per account in
`sync-store.json.d/`. The first start takes the older single `sync-store.json` over (it needs about its size in free space)
and leaves it as a copy for a rollback; delete it by hand once none is wanted. `<name>.bak` is the version before the last
change. A file that cannot be read is kept as `<name>.damaged-<time>` and the `.bak` is used, also when only the `.bak` is
left. `<account>.unsaved` exists while changes wait to be written; if it is still there at a start (a crash, or put there by `restore.sh`), that account's devices
are told to compare their whole history once. `GET /healthz`, only reachable
inside the compose network, answers 503 when something could not be saved or less than 200 MB is free.

### Backup, restore and monitoring

- `scripts/backup.sh -k <key file> <target folder>` saves the bridge's state while it runs, checks the archive and keeps
  the last 14. Without `-k` it warns: contacts, file names and times can be read in such a backup. Daily by cron, with an
  [age](https://age-encryption.org) recipient as key file: then not even this host can read the backups. The target belongs on another machine or disk.
- `scripts/restore.sh -k <key file> <backup file>` puts one back; what was there is kept next to it.
- `scripts/check-host.sh https://<hostname> <target folder>` every five minutes by cron reports when the page, the bridge
  behind it, the login gate, a container, the disk or the backup needs somebody, and when all is well again.
  `WEBCONFERENCE_ADMIN_NOTICES=1` in `.env.selfservice` also shows that on the phones of `WEBCONFERENCE_ADMIN_EMAILS`, if they use the family app and ringing while closed is set up
  (below), and tells them, at most once an hour, that somebody asks to be admitted. The app version must know the message;
  older ones ignore it. It travels through the bridge: when that or the whole host is down, nothing arrives, so keep cron
  mail, `NOTIFY_CMD` or an outside monitor.
- `docker compose ... ps` shows origin and bridge as `healthy` or `unhealthy`. Docker itself does nothing about the latter.
  `check-host.sh` restarts an unhealthy bridge that gives no answer at all, once until all is well again, and says so. A bridge
  that still answers, for example that it cannot save, is left alone: a restart would lose what is not saved.

Each script's header explains its options.

### Two settings that keep strangers out

- `WEBCONFERENCE_REQUIRE_LOGIN=1` is set in the self-service compose file: the bridge serves nobody without the identity
  the login gate confirmed, even if "Require login" was switched off in the portal by mistake.
- `WEBCONFERENCE_PROXY_SECRET` in `.env.selfservice` (optional, recommended, `openssl rand -hex 32`): Caddy sends it with
  every request to the bridge, and the bridge refuses requests without it, so no other container can claim an identity.
  After setting or changing it, run step 4 above: origin and bridge must get it together.

### Admitting people

Simplest, and without any request: an administrator signs in **in a browser** (not in the app) and adds the relative by e-mail
address in the search field. That admits them and adds them as a contact. Otherwise they ask on `/request-access.html`, which is
open to everybody on the internet: 30 new requests in ten minutes, 200 waiting. When the list is full, new requests are
refused and nobody who waits is pushed out; an administrator can empty it (`POST /api/access-requests/clear`). Requests are
dropped after 14 days.

Admitting and removing people here needs `WEBCONFERENCE_PORTAL_SESSION_COOKIE` in `.env.selfservice`: the value of the cookie
`ct_portal_session` of somebody who is signed in to the portal. It lasts about 8 hours; after changing it, recreate the bridge
(step 4 above). Without a valid one the bridge answers 502, and people are admitted and removed in the portal itself.
Removing somebody here locks their phones and tablets in any case, also when the portal refuses. Removing them in the portal
does not: lock the devices as well.

### Kids' mode and updates of the Android family app

Kids' mode (menu, "Kids' mode") is the simple view with pictures only: big photos to call, a large ringing screen, two
buttons in a call, ten filters and a mirror. It rings only for contacts and is left with the PIN. A tablet's own home page
can start calls and the mirror through the app, see `android/family/README.md` in CADS-webconference-android.

`WEBCONFERENCE_APP_RELEASE_DIR` (default `./app-release`, not in git) is served as `/app/` without login. The app's
`release.sh` fills it with the signed APK and `latest.json`; installed apps update themselves from there. The files must be
readable for everybody (`chmod -R a+rX app-release`): Caddy has no right to read others' private files.

### Ringing in the Android family app while it is closed

Optional. The app (`CADS-webconference-android`, module `android/family`) hands the bridge a Firebase device token; on a
call the bridge wakes that device through Firebase Cloud Messaging. Google relays the message but cannot read who calls:
the content is encrypted with a key generated on the device.

1. In the Firebase console, project settings, service accounts: generate a private key. The JSON file is a secret, keep
   it out of git. It must be readable by uid 1000 (the bridge runs as `node`).
2. Set `WEBCONFERENCE_FCM_SERVICE_ACCOUNT_PATH=<absolute path of that file>` in `.env.selfservice`.
3. Rebuild and recreate the bridge and the origin (the web client changed as well).

Without the file the bridge behaves as before: somebody whose app is closed is reported as offline.

**Staying signed in.** A gate login lasts 8 hours and always asks for the password again, so nobody could answer a call
the next day. After one login the app therefore holds a *device pass* (`bridge/device-passes.js`, switched on by
`WEBCONFERENCE_DEVICE_PASSES_FILE` in the self-service compose file). It opens calls and chats only; administration,
handing an account's keys to another device and managing passes still need a login. It ends after 90 days without use, on
signing out, when an admin revokes the account's access through this app, or when the device is locked under **Menu,
Phones and tablets** in a normal browser (everybody their own, admins all). After the 90 days the device no longer rings and
callers are told that nobody can be reached; messages are still announced there, and signing in again is all it needs. Neither a changed password nor an account
disabled in Keycloak or removed in the portal ends it: lock the device as well.

The app signs in through the phone's browser, because Google and others refuse logins inside an app. The Caddyfile, the
bridge and the web client belong together here: deploy them in one go, before handing out an app of version 0.3.0 or
later.

### Messages, pictures and stickers for somebody who is not there

Optional, switched on by `WEBCONFERENCE_MAILBOX_DIR` (set in the self-service compose file). Without it a message waits on
the sender's device until both are online. With it the sender's client encrypts the message, picture or video (up to
60 MB) for the recipient's devices and leaves it with the bridge (`bridge/mailbox.js`), which wakes the family app. The
bridge sees who sends whom how much and when, not what. An item is deleted once all of the recipient's devices have it,
three days after the first of them fetched it, or after 30 days. Limits: 500 MB and 500 items waiting per person, 3 GB
altogether; from one sender 260 MB and 150 items per person and 1.5 GB altogether. A little room on top is kept for texts.
Quiet items (reactions, changes of a group) are refused from half of the limits in items on, so that messages keep room; they
wait on the sender's device. A bridge from before reactions does not do that: update it together with the client.

A message to a group (up to 20 people) is uploaded and stored once; everybody has an item of their own that points to the
same file (a hard link), and the last one to fetch it frees the space.

Only somebody who has opened the client since the mailbox exists can receive this way; a new device gets what is sent
from then on.

### Error reports

Switched on by `WEBCONFERENCE_REPORTS_FILE` (set in the self-service compose file). The web client and the Android app
report crashes, pages that hung and calls that did not end properly by themselves (`reports.js`, `bridge/reports.js`):
technical details and the last log lines, never content. Addresses and keys are masked, people appear as a short hash.
Kept for 30 days, 4 MB at most. Reading them:

    docker compose -f compose.webconference-demo.selfservice.yml --env-file .env.selfservice exec webconference-demo-bridge \
      cat /srv/data/reports.jsonl

## Self-hosting: running your own instance (not on the operator's host)

**Which variant.** Only `compose.webconference-demo.selfservice.yml` with `Caddyfile.selfservice` is supported: it is what
the family product runs. `compose.webconference-demo.yml` with `Caddyfile` and `run-demo.sh` is the older demo for an
operator's own hostname. It starts, but has no sign-in for the family app, no mailbox, no error reports and no TURN relay.

The supported variant needs an account with a tunnel on a CADS-Tunnel plane and these values in `.env.selfservice` (not in
git; compose stops with the name of a missing one, except for the last four rows):

| Variable | What it is |
|---|---|
| `CT_AGENT_HOSTNAME`, `CT_AGENT_TOKEN`, `CT_AGENT_JOIN_TOKEN`, `CT_AGENT_EDGE`, `CT_AGENT_EDGE_CERT_URL`, `CT_AGENT_CP_URL` | the tunnel, from the portal's Install page |
| `WEBCONFERENCE_EDGE_WS` | `<plane host>:<channel port>`, e.g. port 4437 |
| `WEBCONFERENCE_OPERATOR_KEY` | from `ct-agent channel operator-init`; signs the call permits |
| `WEBCONFERENCE_TURN_SHARED_SECRET` | the shared secret of the plane's coturn |
| `WEBCONFERENCE_OIDC_CLIENT_ID`, `WEBCONFERENCE_OIDC_CLIENT_SECRET` | service account from the portal; without it no call can be registered |
| `WEBCONFERENCE_ADMIN_EMAILS`, `WEBCONFERENCE_TUNNEL_ID` | who may admit people, and to which tunnel |
| `WEBCONFERENCE_PORTAL_SESSION_COOKIE` | to admit and remove people from here, about 8 hours at a time, see "Admitting people" |
| `WEBCONFERENCE_PROXY_SECRET`, `WEBCONFERENCE_FCM_SERVICE_ACCOUNT_PATH`, `WEBCONFERENCE_APP_RELEASE_DIR`, `WEBCONFERENCE_ADMIN_NOTICES` | optional, see above |

Then `./build-wasm.sh`, the grant CLI (step 3 of the update above) and
`docker compose -f compose.webconference-demo.selfservice.yml --env-file .env.selfservice up --build -d`.
On a plane other than `bunsenbrenner.org` that name must also be replaced by hand in `Caddyfile.selfservice` (login gate
and TURN), and `WEBCONFERENCE_TURN_URLS` added to the bridge's environment. That has not been tried.

### The older variant

Its compose project is called `webconference-demo-old`, so that it cannot replace the containers of the supported one on the
same host.

This demo needs a **CADS-Tunnel plane you control** (an edge + control-plane you
can reach and admin) — it isn't a standalone service. If you don't already run
one, that's the actual first step, not something specific to this repo:

1. **Stand up your own CADS-Tunnel plane.** In a `CADS-Tunnel` checkout:
   `./scripts/deploy-selfhost.sh --frontdoor` (see CADS-Tunnel's
   [`docs/ops/runbook.md`](https://github.com/scimbe/CADS-Tunnel/blob/main/docs/ops/runbook.md)).
   This is generic, not tied to any specific operator's domain or account — it
   issues a real Let's Encrypt cert via **deSEC DNS-01**
   ([`docs/dns01-desec.md`](https://github.com/scimbe/CADS-Tunnel/blob/main/docs/dns01-desec.md)),
   a free DNS host anyone can sign up for with **their own domain** (or even a
   free `yourname.dedyn.io` name if you don't have one). Set `DESEC_TOKEN` and
   `PORTAL_PUBLIC_HOST` to **your own** domain, not the operator's.
   - The video-conferencing WebSocket listener (`ws_channel.rs`,
     `CT_EDGE_WS_CHANNEL_LISTEN`) is already wired into the **base**
     `compose.selfhost.yml` and comes up automatically once
     `CT_EDGE_ADMIN_TOKEN` is set — no extra step for that specifically.
   - You have two options for the video-call WebSocket traffic itself: (a) let
     this demo's own Caddy reverse-proxy it (the shape documented below), or
     (b) set `CT_EDGE_WS_CHANNEL_CERT`/`CT_EDGE_WS_CHANNEL_KEY` on your edge so
     it terminates `wss://` natively and skip proxying that path through Caddy
     at all.

2. **DNS + a cert for YOUR subdomain** (e.g. `webconference.yourdomain.tld`):
   point an `A` record at your plane's host, then get a cert the same way the
   front door got its own (deSEC DNS-01, or any ACME method you prefer) into a
   local directory with `fullchain.pem` + `privkey.pem`.

3. **Build and run this demo against your plane:**

   ```bash
   ./build-wasm.sh   # builds pkg/ from the pinned scimbe/ct-agent commit
   # the grant CLI, which the bridge image copies in
   docker run --rm -v "$PWD/video-call-grant":/work -w /work rust:1-slim-bookworm cargo build --release

   HOSTNAME_FQDN=webconference.yourdomain.tld \
   WEBCONFERENCE_OPERATOR_KEY=<from ct-agent channel operator-init> \
   WEBCONFERENCE_PROXY_SECRET=$(openssl rand -hex 32) \
   WEBCONFERENCE_CERT_DIR=/path/to/your/cert-dir \
   WEBCONFERENCE_EDGE_WS=<your-plane-host>:<CT_EDGE_WS_CHANNEL_LISTEN port, default 4437> \
   CP_URL=http://<your-plane-host>:8090 \
   EDGE=<your-plane-host>:4433 \
   ./run-demo.sh up
   ```

   `run-demo.sh` mints a join token from your own control-plane, brings up the
   Caddy origin + a Browser-Plane `ct-agent` bound to your hostname, and polls
   until the page serves over real HTTPS. If your plane's edge gates
   host-authorization, also set `CT_CP_EDGE_ADMIN_URL`/`CT_CP_EDGE_ADMIN_TOKEN`
   (see the script's own header comment for the full var list).

   **Set `WEBCONFERENCE_ADMIN_EMAILS`** (comma-separated, on the bridge service)
   **to your own email** once your instance is gated. Left unset, all admin
   endpoints (seeing and answering access requests, admitting and removing
   people) answer `503`.

4. **Verify it's real**, the same way the operator's instance was verified: mint
   two grants (`video-call-grant/`), open the page as two browser tabs, and
   confirm both reach `RTCPeerConnection` state `connected` — not just that the
   page loads. If you're on a restrictive network, also check the "Known
   limitations" section below: the automatic switch needs a signed-in account;
   otherwise enable direct-channel media manually.

## Architecture

- `index.html` / `app.js` — the page. The original call screen is configured via URL query
  params (`ws`, `grant`, `holderPriv`, `noisePriv`, `role`); contacts, chat and administration
  came on top. The header comments of the files have the details.
- `call-webrtc.js` / `call-channel.js` / `call-protocol.js` /
  `call-transport-shared.js` — the two call transports (WebRTC and the
  Agent-Fabric direct channel) and the fallback handoff between them.
- `chatStore.js` / `messenger-ui.js` / `contacts.js` / `video-filters.js` — the
  persistent encrypted messenger and on-call video filters layered on top of the
  original two-tab call demo.
- `pkg/` — `ct-agent-wasm` compiled for the browser (`wasm-bindgen --target web`),
  built by `./build-wasm.sh` from a pinned `scimbe/ct-agent` commit (see
  `Agent.Dockerfile`'s `CT_AGENT_REF` for the exact pin — `ct-agent-wasm` IS
  `ct-agent` for the browser, sharing one `ct-common` version with the native
  binary; not specific to this demo, so it stays in that repo's `wasm/` workspace
  member). This repo only ever builds against that pin, never vendors its source.
- `video-call-grant/` — `ct-video-call-grant`, the operator-side CLI that mints the
  `SignedChannelGrant`s two peers need for a manual (non-bridge-mediated) call — a
  browser peer can't mint its own grant, that needs the channel operator's private
  key. Pure local signing, no network call.
- `Caddyfile.selfservice`, `Caddy.Dockerfile`, `Agent.Dockerfile` — Caddy serves the page, asks the
  login gate and passes `/ws/channel` on to the edge and `/api/*` to the bridge; the `ct-agent` carries
  the traffic of the public address to that Caddy. TLS ends at the tunnel's entry point.
- `bridge/server.js` — a directory + presence + call-signaling service so two
  browser tabs can find each other by email and place a call without a manual
  `ct-video-call-grant` step: holds the channel operator's private key, mints
  `SignedChannelGrant`s on demand (shelling out to `video-call-grant/`), proxies
  control-plane channel registration, and backs the full messenger UI (persistent
  encrypted chat, contacts, an admin-gated login-allowlist, background message
  delivery).
- **Video filters** (`video-filters.js`, `filters/`): 46 filters in four groups —
  animals, expression-driven costumes, backgrounds, art and funny shapes
  (`test/filters/overview.png`). Face mesh, expressions and person mask come from
  MediaPipe, which runs entirely in the browser; code and models are served from
  this origin (`vendor/mediapipe/README.md`) and load only when a filter is
  chosen. Not available on the direct-channel transport (switching filters there
  would freeze the video; the picker says so). Writing a filter and testing it:
  `filters/CONTRACT.md`. Tried on synthetic faces in Chromium only so far.

## Development and tests

    ./build-wasm.sh                                                          # pkg/, needed by the browser tests
    cargo build --release --manifest-path video-call-grant/Cargo.toml        # the grant CLI, needed by them as well
    cargo test --release --manifest-path video-call-grant/Cargo.toml
    npm test                                                                 # unit tests, no installation needed
    npm ci && npx playwright install chromium && npx playwright test         # browser tests, test/e2e

The browser tests use two real browser peers and the real ct-agent-wasm; the edge is mocked in `test/e2e/harness.mjs`, and ICE
is blocked by rewriting candidates to TEST-NET-1. Some tests run only on request or need to be told where something is:

| Variable | What for |
|---|---|
| `CADDY_TEST=1` | `test/caddy-device-pass.test.mjs`, `caddy-proxy-secret` and `caddy-filters`: the Caddyfile with the real Caddy (needs Docker) |
| `GRANT_CMD=<command>` | another grant CLI than `video-call-grant/target/release/ct-video-call-grant`, for the browser tests |
| `OLD_CLIENT=<folder>` | an older client, from before groups (commit 80e4080) or before reactions (51b8745): `test/e2e/groups.spec.mjs` and `reactions.spec.mjs` try old and new together. Run it before a release, the CI does not |

`scripts/test-bridge-volume-init.sh` (needs Docker) tries the one-time ownership change of the state volume.

## Known limitations — verified, not assumed

These are current, not historical — each one was independently reproduced against
the live production site, not inferred from reading the code.

- **Automatic WebRTC→direct-channel switch — signed-in accounts only, verified
  in the E2E harness, not yet re-verified live.** A call that has no nominated
  ICE candidate pair 10 s after the other side's answer (or whose ICE reports
  `failed` earlier, or that gets no answer for 45 s) switches to the
  direct-channel transport on its own; the badge then reads
  `direct-channel (auto)` and the chat shows one line saying so. The limit comes
  from `/api/media-fallback` (`WEBCONFERENCE_ICE_FALLBACK_TIMEOUT_MS`, clamped
  3–60 s; see `ice-watchdog.js` for why 10 s). Without a gate-verified login there
  is no automatic switch. Before this, the old path waited for ICE `failed`
  (~16 s in Chrome) plus a 20 s restart grace and then lost the call to two
  races (both reproduced on the old code with the `test/e2e/` harness): the
  WebRTC signaling loop stealing the first direct-channel frames ("decrypt
  error"), and the MediaSource never opening because `remoteVideo.srcObject`
  still held the WebRTC stream.
- **Manual switch**: **"Use direct-channel media (experimental)"** in the menu,
  ticked *before* dialing, still works for anyone and skips the wait. It isn't
  persisted across sessions (read fresh from the checkbox at dial time).
- **TURN only on port 3478** ([#18](https://github.com/scimbe/CADS-webconference-demo/issues/18),
  closed). Signed-in accounts get a public STUN server and short-lived logins for
  the plane's TURN relay (`/api/ice-config`, `WEBCONFERENCE_TURN_SHARED_SECRET`);
  without a login or that secret there is only STUN, which cannot traverse
  symmetric NAT. TURN is offered on 3478 (UDP/TCP), not on 443: on a network that
  allows only TCP/443, WebRTC cannot connect at all and the direct-channel
  transport (one WSS connection to this host, port 443) is the only path.
- **Identity keys stay in browser storage until you explicitly
  remove them** ([#42](https://github.com/scimbe/CADS-webconference-demo/issues/42),
  closed). Each identity's holder/Noise private keys persist in `localStorage`,
  encrypted with a key the browser does not hand out (in the clear only where that
  is unavailable, see `identity.js`),
  across reloads and tab closes by design (that's what lets a reload keep an
  in-progress call alive), cleared only via "Forget this identity" (or "Log out,"
  which forgets it too) — independently re-verified live: the action removes
  exactly that identity's keys, not a blanket wipe of other identities/contacts in
  the same browser. Contacts, blocked list, and message *metadata* (who/when/
  direction, not body content — chatStore only encrypts bodies,
  [#22](https://github.com/scimbe/CADS-webconference-demo/issues/22)) are
  unencrypted at rest. Anyone who can use this browser profile can act as this
  identity — don't use this demo
  on a shared/kiosk machine and walk away without forgetting your identity first.
- **Bridge trust model** ([#9](https://github.com/scimbe/CADS-webconference-demo/issues/9),
  closed): every mutating bridge endpoint now checks the caller's identity against
  the gate-verified header rather than trusting a client-supplied email field.
  Real secrets (the channel operator key, OIDC client credentials) still live in
  the bridge process's environment for its entire lifetime — treat this demo as
  "a small, curated set of participants who trust each other and the operator,"
  not a hardened multi-tenant service.

## History

This began as a demo: two browser tabs joining a real CADS-Tunnel Agent-Fabric channel entirely in the browser.
`ct-agent-wasm` ([scimbe/ct-agent](https://github.com/scimbe/ct-agent)'s browser build) opens a WebSocket to the edge's
`ws_channel.rs` listener, runs a Noise_IK handshake and exchanges encrypted WebRTC signaling messages for an ordinary
`RTCPeerConnection`. Nothing in the call path is simulated; tests only replace the camera and the microphone.

It was extracted from [scimbe/CADS-Tunnel](https://github.com/scimbe/CADS-Tunnel) (`examples/video-call-demo/` and
`crates/agent-tools/src/bin/video_call_grant.rs`). The edge's channel listener and the pairing with the channel brokers
remain there; `ct-agent-wasm` moved on into ct-agent's own `wasm/` workspace member. The older deployment for an
operator's own hostname (`compose.webconference-demo.yml`, `Caddyfile`, `run-demo.sh`) is from that time.
