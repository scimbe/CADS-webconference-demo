// The inline WebRTC call path: RTCPeerConnection setup, active ICE-restart
// recovery, the heartbeat data channel, chat-channel wiring, the offer/
// answer/ICE signaling loop, and the WebRTC->direct-channel fallback
// handoff (attemptChannelFallback). Split out of app.js's run() as part of
// the client-code consolidation (CADS-webconference-demo#91).
//
// Not a pure verbatim move in the strictest sense: this code was inline in
// run(), not already its own function, so extracting it necessarily means
// wrapping it in a new function boundary (runWebrtcMediaCall) rather than
// just cutting an existing one. The body itself is byte-for-byte identical;
// the new function takes exactly the same 9 parameters
// (stream/noiseTransport/isCaller/chatStore/peerEmail/wsUrl/grantHex/
// holderPrivHex/noisePrivHex) that runChannelMediaCall (call-channel.js)
// already established as this pair's shared shape -- app.js's run() now
// dispatches to whichever transport function symmetrically, instead of one
// being a real function call and the other an implicit fall-through. Every
// comment is preserved verbatim; every closure variable this code used to
// capture from run()'s outer scope is now either an explicit parameter
// (the 9 above) or a local declared at the top of this function (pc,
// sessionEnded, capturedMedia, etc. -- all still function-scoped exactly as
// before, just one function down).
//
// Per Ground rule 2 (never unify the Noise_IK handshake's 3x duplication):
// this file does NOT include run()'s own initial join+handshake -- that
// stays inline in app.js's run(), deliberately duplicated against this
// same dance in call-channel.js's establishChannelSession and chat-glue.js's
// connectBackgroundChannel, exactly as before this consolidation.
//
// CADS-webconference-demo#91 (cycle 17): the raw activeWebrtcPc handle
// (CADS-webconference-demo#38, finding 7's own module-private-variable
// fix, so switchCamera never needed a page-global `window.__ctVideoCallDemo.pc`)
// is retired in favor of call-session.js's session interface --
// createWebrtcCallSession(pc, media, notifyPeerFallback) wraps `pc` behind
// replaceOutgoingVideoTrack/requestFallbackToChannel/onFallback/getStream,
// registered via setActiveSession at the exact point `activeWebrtcPc = pc;`
// used to sit, and cleared via setActiveSession(null) at every one of this
// function's own termination paths (mirroring every former
// `activeWebrtcPc = null;` site 1:1) -- confirmed via a whole-file grep
// that activeWebrtcPc had zero internal readers here, only writes, so this
// is a mechanical 1:1 replacement, not a new design. camera.js/
// video-filters.js now read the session back via getActiveSession instead
// of importing activeWebrtcPc directly.
//
// attemptChannelFallback's own inline peer-notify block
// (`if (!peerInitiated) { try { sendSignal(...) } catch {...} }`) is
// replaced by session.requestFallbackToChannel(reason, peerInitiated) --
// the notifyPeerFallback callback passed at session construction below
// contains the exact same try/catch/log body, so the one observable
// difference (this session interface's own catch is silent, by design --
// see call-session.js's header comment) never actually applies: this
// callback catches and logs internally, so the interface's own outer catch
// never has anything to swallow. Every OTHER attemptChannelFallback side
// effect (channelFallbackAttempted latch, sessionEnded, logging, UI
// updates, pc.close(), session clearing, capturedMedia cleanup,
// transport-badge/chat-transport-note text, the runChannelMediaCall call
// itself) is untouched, in the same order, byte-for-byte -- re-read
// line-by-line against the pre-cycle version to confirm nothing was
// dropped or reordered.
//
// Constructed right after `const media = await getLocalMedia();` below
// (not at the original `activeWebrtcPc = pc;` point, much later in this
// function) so a session reference exists before attemptChannelFallback
// could theoretically ever run -- pc's event handlers (oniceconnectionstatechange
// etc.) are attached even earlier than that, so `session` is still guarded
// with `session?.` at its one call site as defense in depth against that
// narrow (in practice unreachable -- real ICE state transitions can't
// resolve within the handful of synchronous statements between handler
// attachment and this construction point) window, never a hard dependency
// on the timing being exactly right.
//
// CADS-webconference-demo#176: setupControls/returnToDialerAfterHangup/
// setActiveCallBye now live in call-controls.js -- shared plumbing between
// both transports, previously imported back from app.js as a circular-
// import stopgap (app.js imports runWebrtcMediaCall from this file).
// runChannelMediaCall is imported directly from call-channel.js (not
// through app.js) for the fallback hand-off -- a real, permanent
// cross-module dependency between the two transport siblings, not a
// stopgap.

import { watchCallHealth } from './call-health.js';
import { callWentWrong } from './reports.js';
import * as wasm from './pkg/ct_agent_wasm.js';
import { TAG_FALLBACK, TAG_BYE } from './call-protocol.js';
import { writeFramed, readFramed, closeAfterFlush, withTimeout } from './call-transport-shared.js';
import { createIceWatchdog, fetchFallbackConfig } from './ice-watchdog.js';
import {
  setStatus, hideConnecting, addChatMessage, log, setIceState,
  localVideo, remoteVideo, localEmpty, remoteEmpty, btnHangup,
  connectingBanner, connectingBannerText,
} from './ui-dom.js';
import { setupChatChannel } from './chat-glue.js';
import { getLocalMedia } from './camera.js';
import { showOwnMedia } from './call-notices.js';
import { t } from './texts.js';
import { stopVideoFilterCompositor } from './video-filters.js';
import { runChannelMediaCall, establishChannelSession } from './call-channel.js';
import { createWebrtcCallSession, setActiveSession } from './call-session.js';
import { setupControls, returnToDialerAfterHangup, setActiveCallBye } from './call-controls.js';

// CADS-webconference-demo#18/#133 follow-up: short-lived TURN credentials from
// the bridge's /api/ice-config (gate-authenticated, HMAC-signed, ~10min TTL --
// see server.js) so symmetric NAT / locked-down corporate networks get a real
// relay path, not just the STUN-only common case #18 originally shipped.
// null on any error (network, 401 on an ungated tunnel, 503 if TURN isn't
// configured on this deployment): a new call then starts with STUN_ONLY -- the
// direct-channel transport remains the reliable fallback beyond that -- and a
// running one keeps what it has.
const STUN_ONLY = [{ urls: 'stun:stun.l.google.com:19302' }];
async function fetchIceServers() {
  try {
    const r = await fetch('/api/ice-config', { credentials: 'same-origin', signal: AbortSignal.timeout(4000) });
    if (!r.ok) {
      log(`ice-config unavailable (${r.status})`);
      return null;
    }
    const { iceServers } = await r.json();
    return Array.isArray(iceServers) && iceServers.length ? iceServers : null;
  } catch (e) {
    log(`ice-config fetch failed (${e.message})`);
    return null;
  }
}
// Before an ICE restart: the TURN login from the start of the call is only good for about ten minutes.
async function refreshIceServers(pc) {
  const iceServers = await fetchIceServers();
  if (iceServers) pc.setConfiguration({ iceServers });
}

// CADS-webconference-demo#134 follow-up: one aggregate-only sample per successful
// connection setup, spec'd by core to feed CADS-Tunnel#517-V2's traffic-offload
// measurement. Reads pc.getStats() for the SELECTED candidate pair's type
// (host/srflx/relay -- relay wins if either side used it, since that's the signal
// TURN was actually needed and worked) and elapsed time since ICE started; posts
// only that coarse summary, never an IP or candidate string, to /api/ice-outcome.
// Best-effort: any failure here is logged and swallowed, never affects the call.
async function reportIceOutcome(pc, iceStartTs, reconnect) {
  try {
    const stats = await pc.getStats();
    let pair = null;
    for (const s of stats.values()) {
      if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) { pair = s; break; }
    }
    if (!pair) return; // stats not settled yet -- next 'connected' event (if any) tries again
    const localType = stats.get(pair.localCandidateId)?.candidateType;
    const remoteType = stats.get(pair.remoteCandidateId)?.candidateType;
    const pairType = localType === 'relay' || remoteType === 'relay' ? 'relay'
      : (localType === 'srflx' || localType === 'prflx' || remoteType === 'srflx' || remoteType === 'prflx') ? 'srflx'
      : 'host';
    await fetch('/api/ice-outcome', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairType, timeToConnectedMs: Date.now() - iceStartTs, reconnect }),
    });
  } catch (e) {
    log(`ice-outcome report failed (non-fatal): ${e.message}`);
  }
}

async function runWebrtcMediaCall(stream, noiseTransport, isCaller, chatStore, peerEmail, wsUrl, grantHex, holderPrivHex, noisePrivHex) {
  setStatus('connecting-webrtc');
  // Automatic direct-channel switch (ice-watchdog.js): only for a signed-in
  // account -- /api/media-fallback answers enabled:true only when the request
  // carries a gate-verified identity (bridge/server.js). Fetched in parallel
  // with the ICE servers, so it adds no setup time.
  let safeStorage = null;
  try { safeStorage = window.localStorage; } catch (_) {}
  const [iceServers, fallbackConfig] = await Promise.all([fetchIceServers(), fetchFallbackConfig(fetch, safeStorage)]);
  log(`auto direct-channel switch: ${fallbackConfig.enabled ? `on, after ${fallbackConfig.timeoutMs / 1000}s without a nominated ICE pair` : `off (${fallbackConfig.reason})`}`);
  const pc = new RTCPeerConnection({ iceServers: iceServers || STUN_ONLY });
  let iceStartTs = Date.now();
  let iceIsReconnect = false;

  // Liveness above the relay, not through it: the Noise/ws_channel signaling
  // path only tells us the peer is gone if it manages to send a clean 'bye'
  // -- a crashed tab, killed process, or dropped network never will. Once
  // the actual end-to-end WebRTC connection is up, a heartbeat over its own
  // data channel (plus the browser's native connection-state signal) is what
  // actually reflects whether the peer is still there.
  let sessionEnded = false;
  let capturedMedia = null; // set once getLocalMedia() below resolves; used by attemptChannelFallback to release the pc-bound tracks before runChannelMediaCall grabs its own
  // CADS-webconference-demo#91 (cycle 17): this call's own call-session.js
  // session -- constructed once media is available (see below), read by
  // attemptChannelFallback below. `session?.` at that one call site guards
  // the narrow window before construction -- see this file's header comment.
  let session = null;
  function endCallDueToPeerLoss(reason) {
    if (sessionEnded) return;
    sessionEnded = true;
    callWentWrong(reason);
    setStatus('peer-hung-up');
    addChatMessage(t('The connection was lost.'), 'system');
    pc.close();
    setActiveSession(null);
    // CADS-webconference-demo#38 (finding 9): the Noise/ws_channel signaling
    // socket is a separate connection from the RTCPeerConnection itself --
    // closing pc alone left it open until returnToDialerAfterHangup's
    // reload tore down the page.
    stream.ws.close();
    returnToDialerAfterHangup();
  }

  // CADS-webconference-demo#19: a network change (WiFi -> cellular, DHCP
  // renewal, a transient packet-loss burst) drives ICE to 'disconnected'
  // then 'failed', and previously the call just ended with no recovery
  // attempt -- purely passive, waiting on the browser's own ICE engine to
  // either self-heal or eventually give up. This adds one real, active
  // recovery attempt per failure episode: the caller re-negotiates with
  // pc.createOffer({iceRestart:true}) and sends it over the SAME
  // Noise-encrypted signaling channel already in use -- the receiving
  // side needs zero new code, since the signaling loop's existing 'offer'
  // branch (below) already handles setRemoteDescription/createAnswer for
  // ANY incoming offer generically, restart or not. Only the caller
  // initiates (matching the existing isCaller-gated initial-offer flow --
  // never both sides, which would glare).
  const ICE_RESTART_GRACE_MS = 20000;
  let iceRestartAttempted = false;
  let signalLost = false;
  let disconnectedGraceTimer = null;
  function attemptIceRestart(reason) {
    if (iceRestartAttempted) {
      attemptChannelFallback(`${reason} (restart already attempted this episode)`);
      return;
    }
    if (signalLost && fallbackConfig.enabled) { // the new offer could not reach the other side
      attemptChannelFallback(`${reason} (signaling connection lost as well)`);
      return;
    }
    iceRestartAttempted = true;
    iceIsReconnect = true;
    iceStartTs = Date.now(); // fresh ICE cycle -- next 'connected' report times from here, not the original connect
    // Live-reported (especially bad on mobile): the only feedback here used
    // to be the chat message below -- invisible on mobile's full-screen
    // call view (see index.html's own media query, chat panel not shown
    // there at all) and easy to miss even on desktop. Same fix shape as
    // #102 already established for call-channel.js's own reconnect banner
    // (reused verbatim here, not duplicated logic) -- just never applied to
    // this transport's OWN recovery path, which #102's own fix didn't
    // touch. Shown for BOTH sides (outside the isCaller branch below),
    // since a callee waiting on the caller's restart offer needs the same
    // visibility as the caller actively sending one. Cleared by the
    // existing pc.onconnectionstatechange 'connected' handler's own
    // hideConnecting() call further down, unchanged.
    connectingBannerText.textContent = t('Reconnecting…');
    connectingBanner.dataset.again = '1';
    connectingBanner.hidden = false;
    if (isCaller) {
      log(`${reason} -- attempting an ICE restart`);
      addChatMessage(t('Connection lost. Trying again…'), 'system');
      refreshIceServers(pc).then(() => pc.createOffer({ iceRestart: true })).then(async (offer) => {
        await pc.setLocalDescription(offer);
        sendSignal(wasm.encodeSignalOffer(offer.sdp));
      }).catch((e) => {
        if (sessionEnded) return; // hung up or switched meanwhile
        log(`ICE restart offer failed: ${e.message}`);
        attemptChannelFallback(`${reason} (restart attempt itself failed: ${e.message})`);
      });
    } else {
      // Callee has nothing to actively send -- the caller's restart offer
      // (if it comes) arrives through the existing generic 'offer' handler.
      log(`${reason} -- waiting for the caller to attempt an ICE restart`);
    }
    // Whichever side, give the restart round-trip a real window before
    // declaring it failed for good -- ICE candidate gathering/connectivity
    // checks over a genuinely new network path can take several seconds,
    // not just the offer/answer exchange itself.
    setTimeout(() => {
      if (!sessionEnded && pc.connectionState !== 'connected') {
        attemptChannelFallback(`${reason} (no recovery within ${ICE_RESTART_GRACE_MS / 1000}s)`);
      }
    }, ICE_RESTART_GRACE_MS);
  }

  // CADS-webconference-demo#67: previously, once an ICE restart also failed
  // to recover within its grace window, the call just ended -- even though
  // the direct-channel transport (this same call's Noise_IK signaling
  // socket, `stream`/`noiseTransport`, already open and authenticated since
  // before the offer/answer exchange even started) was sitting right there
  // as exactly the fallback #18/#37 designed it to be. This is precisely
  // the STUN-only-ICE/no-TURN/cross-NAT gap those issues left open: webrtc
  // can fail to establish connectivity at all on a genuinely hard network,
  // and until now the only "fix" was retrying the same ICE path that just
  // failed. One fallback attempt per call (channelFallbackAttempted) --
  // same one-shot-then-terminal shape as every other recovery latch in this
  // file (iceRestartAttempted, channelReconnectAttempted); a SECOND failure
  // after the fallback itself is already running ends the call for real via
  // endCallDueToPeerLoss, same as before this fix existed.
  let channelFallbackAttempted = false;
  let hungUpInSwitch = false;
  // peerInitiated=true means this side is reacting to the OTHER side's own
  // TAG_FALLBACK notification (see that constant's comment). This side still
  // sends its own TAG_FALLBACK back: it marks, on the peer's stream, where our
  // last WebRTC signaling frame ends (see skipUntilPeerFallback below and in
  // call-channel.js).
  // auto: set when ice-watchdog.js triggered the switch ({cause, elapsedMs}).
  async function attemptChannelFallback(reason, peerInitiated = false, auto = null) {
    if (channelFallbackAttempted) {
      endCallDueToPeerLoss(`${reason} (channel fallback already attempted this call)`);
      return;
    }
    // Without a signed-in account there is no AUTOMATIC switch (neither the
    // early watchdog nor the late post-restart path). Following a switch the
    // PEER already made is not automatic on this side's behalf -- refusing it
    // would just leave both ends talking different protocols -- so
    // peerInitiated always proceeds.
    if (!peerInitiated && !fallbackConfig.enabled) {
      watchdog?.stop();
      addChatMessage(t('No connection. Please sign in and call again.'), 'system');
      endCallDueToPeerLoss(`${reason} (no automatic direct-channel switch: ${fallbackConfig.reason})`);
      return;
    }
    channelFallbackAttempted = true;
    watchdog?.stop();
    // Stops every other webrtc-side watchdog (heartbeat close/timeout,
    // onconnectionstatechange) from also firing once pc.close() below runs
    // -- same "already ended, no-op" guard endCallDueToPeerLoss itself
    // relies on for a local hang-up, reused here since we're leaving pc
    // behind for good, not actually ending the call.
    sessionEnded = true;
    log(`${reason} -- WebRTC never established a working connection, falling back to the direct-channel transport`);
    // One short line, both sides. The reason is in the log.
    addChatMessage(t('The call now takes another way. Picture and sound may arrive a little later.'), 'system');
    // Same visibility fix as attemptIceRestart's own comment above -- covers
    // the moment between "ICE gave up" and runChannelMediaCall's own
    // hideConnecting() call (its first few lines) confirming the channel
    // transport is back up, instead of leaving the frozen last video frame
    // on screen with only an invisible-on-mobile chat message.
    connectingBannerText.textContent = t('Trying another way…');
    connectingBanner.dataset.again = '1';
    connectingBanner.hidden = false;
    setStatus('connecting-media');
    // Tell the peer BEFORE tearing down pc, so it switches into channel
    // mode in lockstep instead of being left speaking the old wasm signal
    // protocol into a channel we're about to start reading raw TAG_* bytes
    // from (see TAG_FALLBACK's own comment for the failure this prevents).
    // CADS-webconference-demo#91 (cycle 17): delegates the peer-notify to
    // call-session.js's requestFallbackToChannel -- see this file's header
    // comment for why the notifyPeerFallback callback (passed at session
    // construction below) preserves this exact try/catch/log body, and why
    // `session?.` is defense in depth, not an expected real path.
    // Always notify, also when following the peer: our TAG_FALLBACK is the
    // marker after which the peer's channel loop stops dropping our late
    // WebRTC signaling frames (call-channel.js skipUntilPeerFallback).
    session?.requestFallbackToChannel(reason, false);
    pc.close();
    setActiveSession(null);
    // Robustness audit finding (round 2 re-read, not yet live-reproduced --
    // needs a real Hang Up click landing inside runChannelMediaCall's own
    // getLocalMedia() re-acquisition window, timing-dependent): setupControls
    // (app.js)'s own #67 comment already flags "the stale first onHangup
    // closure closing over the now-reused signaling stream out from under
    // the fallback's own call" as the risk its property-assignment fix
    // guards against -- but that fix only prevents a SECOND registration
    // from stacking on top of the first (addEventListener would have),
    // it doesn't cover the real window where only the FIRST (this
    // webrtc-transport's own) onHangup is registered at all: runChannelMediaCall
    // doesn't call setupControls() again until AFTER its own `await
    // getLocalMedia()` a good way into its body -- a real async gap (fresh
    // camera/mic re-acquisition), not instant. A Hang Up click landing in
    // that gap would still fire THIS transport's onHangup -- sending a
    // stale wasm-encoded bye over `stream` (which the peer, already told
    // via TAG_FALLBACK to expect raw tag-bytes, would just drop as a
    // malformed frame -- never learning the call ended, the exact "peer-
    // side detection takes too long" shape) and closeAfterFlush()-closing
    // the SAME WebSocket runChannelMediaCall's own setup is about to need.
    // So the button gets its own handler for the gap (setupControls replaces
    // it as part of its own unconditional per-call setup, whichever transport
    // calls it): the direct channel's bye, which the peer reads after our
    // TAG_FALLBACK; without it the peer would wait for us to reconnect. The
    // button used to be disabled instead -- for up to
    // CHANNEL_FALLBACK_TIMEOUT_MS nobody could hang up.
    btnHangup.onclick = () => {
      hungUpInSwitch = true;
      setStatus('you-hung-up');
      try { sendSignal(new Uint8Array([TAG_BYE])); } catch { /* gone already */ }
      closeAfterFlush(stream.ws);
      returnToDialerAfterHangup(400);
    };
    // Reuses the SAME stream/noiseTransport this whole call's Noise_IK
    // handshake already authenticated at the top of run() -- no re-dial,
    // no fresh grant/handshake needed, exactly the hand-off the #69/#67
    // threads worked out was safe (the channel was open for signaling the
    // whole time, just never carrying TAG_MEDIA_* traffic until now).
    //
    // CADS-webconference-demo#129 (live-reproduced under real UDP-blocked
    // netem/iptables emulation): that assumption only holds if the socket
    // is STILL open by the time this runs. ICE can grind for 20-40s+ before
    // giving up, and the signaling socket sits idle the whole time -- long
    // enough on some networks to already be closing/closed (idle timeout,
    // proxy/LB reset). Handing a dead socket to runChannelMediaCall doesn't
    // throw here (the reads/writes fail deeper inside, asynchronously) --
    // it just silently never connects, and the whole call vanishes with no
    // explanation to either user. Check first; if it's not open, re-join
    // fresh (a real rejoin + Noise handshake, same shape as the initial
    // connection) rather than handing off garbage.
    // Live-reported: "Hang Up does nothing." Root cause (2 of 2 -- see
    // onHangup's own comment for the other): btnHangup was disabled above at
    // the time, and the ONLY place it got re-enabled was setupControls(), called
    // again deep inside runChannelMediaCall once the fallback finishes
    // setting up. Nothing before this point (establishChannelSession,
    // runChannelMediaCall's own getLocalMedia() re-acquisition) had a
    // bounded timeout at THIS call site -- if any of it hung (a camera not
    // yet released by the just-abandoned pc, a network path that neither
    // succeeds nor cleanly fails), the button stayed disabled forever, which
    // to a user IS "clicking Hang Up does nothing" even though the button
    // itself was working exactly as coded. A blind re-enable-on-timeout
    // instead would race a genuinely-still-in-flight handoff (the OLD
    // transport's onHangup is unsafe to fire mid-handoff, per the comment on
    // btnHangup.onclick above) -- bounding the whole handoff attempt and
    // routing a timeout through the SAME endCallDueToPeerLoss teardown every
    // other failure here already uses is the safe fix: it closes pc,
    // disconnects, and reloads back to the dialer either way, which also
    // re-enables the button as a side effect of the reload.
    const CHANNEL_FALLBACK_TIMEOUT_MS = 45000;
    try {
      // Inside the try: from here on no watchdog is left, so an error that got out would leave this side on the banner for ever.
      //
      // Release the pc-bound camera/mic tracks -- runChannelMediaCall acquires
      // its own via a fresh getLocalMedia() call, and holding both open at
      // once would leave a dangling capture session for no reason.
      // A running filter first: it owns the real camera track, the stream only carries the drawn one. Left alone, the
      // camera, the engine and the detectors would go on unseen for the rest of the call.
      stopVideoFilterCompositor();
      capturedMedia?.stream?.getTracks().forEach((track) => track.stop()); // no stream without camera and microphone
      document.getElementById('transport-badge').textContent = auto || peerInitiated ? 'direct-channel (auto)' : 'direct-channel (fallback)';
      document.getElementById('chat-transport-note').textContent = '';
      // Robustness audit finding (round 3 spot-check) -- see setupChatChannel's
      // own comment in chat-glue.js: runChannelMediaCall below registers its
      // OWN chatStore.onMessage listener on this same chatStore instance;
      // unsubscribe this transport's listener first so a later notified
      // message doesn't double-render.
      unsubscribeChatOnMessage?.();
      await withTimeout((async () => {
        // Switched on our own: drop the peer's late signaling until its
        // TAG_FALLBACK arrives. Following the peer: its marker was already
        // read by the signaling loop. A fresh session has no stale frames.
        let skipUntilPeerFallback = !peerInitiated;
        if (stream.ws.readyState !== WebSocket.OPEN) {
          log('fallback: signaling socket already closing/closed -- re-establishing a fresh channel before handing off');
          ({ stream, noiseTransport } = await establishChannelSession(wsUrl, grantHex, holderPrivHex, noisePrivHex, isCaller, peerEmail));
          skipUntilPeerFallback = false;
        }
        // A callee whose ICE was blocked never got the chat channel, and so has not seen the history yet.
        await runChannelMediaCall(stream, noiseTransport, isCaller, chatStore, peerEmail, wsUrl, grantHex, holderPrivHex, noisePrivHex, { skipUntilPeerFallback, historyShown: !!unsubscribeChatOnMessage });
      })(), CHANNEL_FALLBACK_TIMEOUT_MS, `channel fallback timed out after ${CHANNEL_FALLBACK_TIMEOUT_MS / 1000}s`);
    } catch (e) {
      // Fail loudly (#129 fix 2) -- previously a failure here (or deeper
      // inside runChannelMediaCall) was an unhandled rejection: both users
      // just silently landed back on the contact list ~2s later with zero
      // indication anything went wrong, let alone why.
      addChatMessage(t('The call did not work. Please try again.'), 'system');
      if (hungUpInSwitch) return;
      sessionEnded = false; // set above for the switch only: the call itself ends here, not on a frozen picture
      endCallDueToPeerLoss(`channel fallback failed: ${e.message}`);
    }
  }

  // Initial-connection watchdog (ice-watchdog.js): armed once ICE starts
  // (both descriptions are there, see below), disarmed by the first nominated pair.
  // Signed-in accounts only; without one the old behaviour stays, minus the
  // automatic switch (see attemptChannelFallback's account check).
  const watchdog = fallbackConfig.enabled
    ? createIceWatchdog(pc, {
      timeoutMs: fallbackConfig.timeoutMs,
      onTrigger: ({ cause, elapsedMs, iceState }) => {
        if (sessionEnded) return;
        attemptChannelFallback(`no nominated ICE candidate pair (${cause}, ICE ${iceState}, ${elapsedMs}ms)`, false, { cause, elapsedMs });
      },
    })
    : null;

  pc.oniceconnectionstatechange = () => {
    setIceState(pc.iceConnectionState);
    watchdog?.notify();
  };
  pc.onconnectionstatechange = () => {
    log(`connection state: ${pc.connectionState}`);
    // 'closed' after our own local hang-up is the expected, already-handled
    // case (sessionEnded is already true by then, so endCallDueToPeerLoss
    // below no-ops).
    // While the watchdog still owns the INITIAL connection, it decides on
    // 'failed' (straight to the direct channel, no ICE restart first -- a
    // restart of a path that never worked once only adds ICE_RESTART_GRACE_MS).
    if (watchdog?.active && pc.connectionState === 'failed') {
      watchdog.notify();
      return;
    }
    if (pc.connectionState === 'failed') {
      if (disconnectedGraceTimer) { clearTimeout(disconnectedGraceTimer); disconnectedGraceTimer = null; }
      attemptIceRestart('ICE failed');
    } else if (pc.connectionState === 'disconnected' && !disconnectedGraceTimer) {
      // 'disconnected' is often transient -- WebRTC's own ICE engine keeps
      // retrying connectivity checks on the existing candidates without any
      // restart needed, and frequently self-heals within a few seconds. Only
      // escalate to an active restart if it's STILL disconnected (not
      // recovered, and not already escalated to 'failed' on its own, which
      // the branch above already handles on its own timeline) after a grace
      // period -- matches the issue's own "start a grace timer" suggestion.
      disconnectedGraceTimer = setTimeout(() => {
        disconnectedGraceTimer = null;
        if (pc.connectionState === 'disconnected') attemptIceRestart('ICE disconnected');
      }, ICE_RESTART_GRACE_MS / 2);
    } else if (pc.connectionState === 'connected') {
      if (disconnectedGraceTimer) { clearTimeout(disconnectedGraceTimer); disconnectedGraceTimer = null; }
      reportIceOutcome(pc, iceStartTs, iceIsReconnect);
      iceIsReconnect = false; // reported -- a LATER restart sets this again on its own attempt
      iceRestartAttempted = false; // a fresh recovery -- a LATER failure gets its own restart attempt
      // Reported live (both sides, consistently): the "Connecting to X..."
      // banner stayed up forever despite a fully working call -- audio/video
      // flowing, chat working. setIceState (fed by oniceconnectionstatechange
      // above) was the ONLY place hideConnecting() got called; a real capture
      // showed pc.connectionState reaching 'connected' while iceConnectionState
      // apparently never fired the matching 'connected'/'completed' transition
      // in that same run (browsers don't guarantee the two fire together, or
      // even both fire at all -- connectionState is the spec's own aggregate
      // signal, arguably the more authoritative one to begin with). Hooking
      // both, plus ontrack below, so any one of the three real-connectivity
      // signals that actually fires is enough to clear it.
      hideConnecting();
    }
  };
  pc.ontrack = (ev) => {
    remoteVideo.srcObject = ev.streams[0];
    remoteEmpty.style.display = 'none';
    log(`remote track received: ${ev.track.kind}`);
    hideConnecting(); // decrypted remote media arriving is itself unambiguous proof the call is live
  };

  function sendSignal(bytes) {
    // Synchronous start-to-finish (no `await` inside) so concurrent callers
    // (onicecandidate firing while the main flow awaits a peer message) can
    // never interleave two transport.encrypt() calls out of nonce order.
    writeFramed(stream, noiseTransport.encrypt(bytes));
  }

  pc.onicecandidate = (ev) => {
    if (!ev.candidate) return;
    sendSignal(wasm.encodeSignalIceCandidate(ev.candidate.candidate, ev.candidate.sdpMid || undefined, ev.candidate.sdpMLineIndex ?? undefined));
  };

  const media = await getLocalMedia();
  capturedMedia = media; // CADS-webconference-demo#67 -- so attemptChannelFallback (defined above, but only ever called once ICE has actually failed, i.e. after this line has run) can release these tracks
  // CADS-webconference-demo#91 (cycle 17): registers this call's session so
  // camera.js/video-filters.js can reach replaceOutgoingVideoTrack without
  // a raw pc handle -- see this file's header comment for why this exact
  // point (not the original, much-later `activeWebrtcPc = pc;` timing) was
  // chosen, and why that's a strictly narrower-or-equal race window, not a
  // wider one.
  session = createWebrtcCallSession(pc, media, () => {
    try {
      sendSignal(new Uint8Array([TAG_FALLBACK]));
    } catch (e) {
      log(`failed to notify peer of channel fallback: ${e.message || e}`);
    }
  });
  setActiveSession(session);

  // Heartbeat: a third, dedicated real WebRTC data channel -- deliberately
  // separate from 'chat' so heartbeat traffic never touches the visible chat
  // log. This is genuine end-to-end liveness, not routed through the
  // Noise/ws_channel relay at all: once this data channel is up, it rides
  // the same DTLS/SCTP association as the media tracks, so its loss reflects
  // the real peer connection dying (crash, killed tab, dropped network) --
  // exactly the case an explicit 'bye' signal can never cover, since sending
  // one requires the peer's JS to still be running.
  const HEARTBEAT_INTERVAL_MS = 8000;
  // Deliberately forgiving: setInterval callbacks (both the sender's and this
  // watchdog's own) can get starved well past their nominal interval under
  // heavy host CPU contention or Chrome's background-tab timer throttling
  // (down to ~1/min) -- neither means the peer is actually gone. Confirmed
  // via testing on an overloaded host: a healthy call was killed by a 16s
  // timeout with no real connection issue. ~4 missed beats at this interval
  // is still far faster than waiting for ICE/TCP-level failure detection
  // (which can take minutes), while tolerating real-world scheduling jitter.
  const HEARTBEAT_TIMEOUT_MS = 35000;
  let heartbeat = null;
  function peerHungUp() {
    if (sessionEnded) return;
    sessionEnded = true; // before pc.close(), same reasoning as the local hang-up path below
    setStatus('peer-hung-up');
    addChatMessage(t('The other person hung up.'), 'system');
    pc.close();
    setActiveSession(null);
    stream.ws.close(); // CADS-webconference-demo#38 (finding 9) -- see endCallDueToPeerLoss's matching comment
    returnToDialerAfterHangup();
  }
  function setupHeartbeatChannel(channel) {
    heartbeat = channel;
    let lastSeen = Date.now();
    channel.addEventListener('open', () => {
      lastSeen = Date.now();
      const sendTimer = setInterval(() => {
        if (channel.readyState === 'open') channel.send('ping');
      }, HEARTBEAT_INTERVAL_MS);
      // CADS-webconference-demo#79: heartbeat silence alone used to be
      // treated as proof of peer loss -- but a heartbeat channel can go
      // silent (an SCTP stream reset, #38 finding 5's own close handler
      // right below already accounts for the channel closing outright) while
      // the SAME peer connection keeps delivering real media, since
      // heartbeat rides its own separate data channel over the shared DTLS/
      // SCTP association. remoteVideo (this shared element, srcObject-fed
      // for the webrtc path at ev.streams[0] below) demonstrably advancing
      // is direct proof the connection is alive regardless of what happened
      // to the heartbeat channel specifically -- checked on every tick, not
      // just once, so the watchdog still correctly fires once media ALSO
      // actually stops.
      let lastHeartbeatCheckVideoTime = remoteVideo.currentTime;
      const watchdog = setInterval(() => {
        if (sessionEnded) {
          clearInterval(sendTimer);
          clearInterval(watchdog);
          return;
        }
        const videoTimeNow = remoteVideo.currentTime;
        const videoAdvancing = videoTimeNow > lastHeartbeatCheckVideoTime;
        lastHeartbeatCheckVideoTime = videoTimeNow;
        if (Date.now() - lastSeen > HEARTBEAT_TIMEOUT_MS) {
          if (iceRestartAttempted) return; // being repaired: that path has its own limits and ends the call itself
          if (videoAdvancing) {
            log('heartbeat silent but remote media still advancing -- not treating as peer loss');
            return;
          }
          clearInterval(sendTimer);
          clearInterval(watchdog);
          endCallDueToPeerLoss('heartbeat timeout');
        }
      }, HEARTBEAT_INTERVAL_MS);
    });
    channel.addEventListener('message', (ev) => {
      lastSeen = Date.now();
      if (ev.data === 'bye') peerHungUp();
    });
    channel.addEventListener('close', () => {
      // CADS-webconference-demo#38 (finding 5): a data channel can close on
      // its own -- e.g. a transient SCTP stream reset -- without the
      // underlying peer connection being dead. Treating ANY heartbeat-
      // channel close as fatal ended calls on a recoverable blip. Only
      // escalate immediately if the peer connection itself has ALSO
      // already failed; otherwise this is logged but not fatal on its
      // own. The HEARTBEAT_TIMEOUT_MS watchdog above (35s of heartbeat
      // silence) and pc.onconnectionstatechange's own 'failed' handling
      // (#19, with an active ICE-restart attempt) remain the real
      // peer-loss detectors -- this close event alone is no longer one.
      if (pc.connectionState === 'failed') {
        endCallDueToPeerLoss('heartbeat channel closed (peer connection also failed)');
      } else {
        log(`heartbeat channel closed (connection state: ${pc.connectionState}) -- not treating as fatal on its own`);
      }
    });
  }

  // Chat: a second, real WebRTC data channel alongside the media tracks --
  // the caller creates it, the callee receives it via ondatachannel. Set up
  // after getLocalMedia() resolves so setupChatChannel knows whether to send
  // the no-camera sentinel the moment the channel opens.
  // Robustness audit finding (round 3 spot-check, not yet live-reproduced --
  // see setupChatChannel's own comment in chat-glue.js for the full race):
  // captured here so attemptChannelFallback can unsubscribe this call's
  // chatStore.onMessage listener before handing the SAME chatStore instance
  // to call-channel.js's runChannelMediaCall, which registers its own.
  // Without this, both listeners stay registered forever, double-rendering
  // every later chat message notified via chatStore's BroadcastChannel/
  // cross-device sync merge.
  let unsubscribeChatOnMessage = null;
  let chatChannel;
  if (isCaller) {
    chatChannel = pc.createDataChannel('chat');
    unsubscribeChatOnMessage = setupChatChannel(chatChannel, media.kind === 'media', chatStore, peerEmail);
    setupHeartbeatChannel(pc.createDataChannel('heartbeat'));
  } else {
    pc.ondatachannel = (ev) => {
      if (ev.channel.label === 'chat') {
        chatChannel = ev.channel;
        unsubscribeChatOnMessage = setupChatChannel(chatChannel, media.kind === 'media', chatStore, peerEmail);
      } else if (ev.channel.label === 'heartbeat') {
        setupHeartbeatChannel(ev.channel);
      }
    };
  }

  if (media.kind === 'media') {
    for (const track of media.stream.getTracks()) pc.addTrack(track, media.stream);
    localVideo.srcObject = media.stream;
    localEmpty.style.display = 'none';
  } else {
    pc.createDataChannel('probe');
  }
  showOwnMedia(media);
  const onHangup = () => {
    setActiveCallBye(null); // #38 finding 6 -- see returnToDialerAfterHangup's matching clear
    sessionEnded = true; // before pc.close(), so the heartbeat/connection-state
    // watchdogs above see the session as already-ended and don't also fire
    // a redundant "peer connection lost" on top of our own local hang-up.
    //
    // Live-reported: clicking Hang Up on a call whose peer was already long gone did
    // NOTHING -- the call stayed stuck. Root cause: sendSignal's own encrypt() call
    // below is SYNCHRONOUS (see its own comment) -- on a transport whose underlying
    // state is already dead (exactly this scenario), it can throw before writeFramed
    // ever runs, which used to abort this whole function before pc.close()/
    // setActiveSession(null) below ever got a chance to run. Mainstream call apps
    // (Signal/WhatsApp/Telegram/BigBlueButton) all treat local call termination as an
    // unconditional client action -- the peer-bye is a best-effort courtesy, never a
    // precondition for actually ending the call on this side. try/catch here (rather
    // than reordering teardown before the notify) preserves closeAfterFlush's own
    // "let the just-queued bye leave the socket before closing" behavior on the
    // normal/success path, while guaranteeing teardown still runs on the failure path.
    try {
      sendSignal(wasm.encodeSignalBye()); // already in scope here -- no need to bounce through the (now-removed) window global
    } catch (e) {
      log(`bye notify failed (peer likely already gone): ${e.message || e}`);
    }
    // The signaling socket may be dead without anybody knowing. The media path is another way to the other side; clients
    // from before take this for a ping.
    if (heartbeat?.readyState === 'open') {
      try { heartbeat.send('bye'); } catch { /* gone already */ }
      setTimeout(() => pc.close(), 200);
    } else pc.close();
    setActiveSession(null);
    // CADS-webconference-demo (live-reported): closeAfterFlush, not a bare
    // close() -- see its own comment in call-transport-shared.js. The bye
    // just queued above needs a real chance to actually leave the socket
    // before it's torn down, especially over a slow/lossy connection.
    closeAfterFlush(stream.ws); // CADS-webconference-demo#38 (finding 9) -- see endCallDueToPeerLoss's matching comment
  };
  // #38 finding 6 -- same close logic runs on an explicit Hang Up click or a
  // pagehide (tab close/navigation) while this transport's call is live.
  setActiveCallBye(onHangup);
  setupControls(media, onHangup);
  watchCallHealth(pc, media);

  // Live-reported: "hangup still isn't reflected on the other side" -- an
  // explicit Hang Up (or an ICE-restart offer, or a TAG_FALLBACK notice)
  // sent well into an otherwise-stable call could arrive at a peer whose
  // own signaling receive loop below had already silently given up. Root
  // cause: readFramed(stream) below had no timeout override, so it
  // inherited the ambient STALL_TIMEOUT_MS (60s) default -- appropriate for
  // call-channel.js's own main receive loop (continuous TAG_MEDIA_CHUNK
  // traffic every ~200ms means it never genuinely goes 60s quiet during a
  // real call), but wrong for THIS signaling stream: once the initial ICE
  // candidate trickle finishes (seconds into the call), nothing sends
  // anything more over it until the next ICE restart, a channel fallback,
  // or hangup -- entirely normal for a call to sit signaling-silent for
  // minutes at a time. After 60s of that normal silence, the stall timeout
  // fired, and the catch below (see its own comment) wrongly treated it
  // identically to a genuine connection closure -- silently ending this
  // loop's own readFramed calls for the rest of the call. From that point
  // on, ANY later frame (a hangup bye included) would still physically
  // arrive over the WebSocket, but nothing was calling readFramed anymore
  // to ever read and dispatch it -- it just sat unprocessed in
  // WsByteStream's own buffer. The peer was left with only the much slower
  // heartbeat-channel (35s) / ICE-state-based detection paths, which
  // matches the reported 20s+-to-minutes delay closely. A genuine
  // connection closure is still detected instantly regardless of this
  // timeout's size -- WsByteStream's own 'close' listener sets `closed`
  // and wakes every waiter immediately (see _wake()'s own logic), so
  // raising this timeout only removes the FALSE stall-trigger during
  // legitimate silence, without weakening real-closure detection at all.
  // 30 minutes is far longer than any signaling gap a real call in this
  // demo should ever hit, while still existing as SOME backstop (matching
  // STALL_TIMEOUT_MS's own stated purpose: a defense against an unexpected
  // JS-level stall, not a tight bound).
  // The call can go on without the signaling socket, but nothing can be repaired over it any more.
  const NEVER_CONNECTED_MS = 30000;
  function signalingLost() {
    signalLost = true;
    log(`signaling connection lost (connection state: ${pc.connectionState})`);
    if (pc.connectionState === 'connected') return;
    if (iceRestartAttempted) { attemptChannelFallback('signaling connection lost during a reconnect'); return; }
    if (!pc.remoteDescription) { attemptChannelFallback('signaling connection lost before WebRTC could begin'); return; } // it never will
    setTimeout(() => {
      if (!sessionEnded && !channelFallbackAttempted && pc.connectionState !== 'connected') attemptChannelFallback('signaling connection lost before the call was up');
    }, NEVER_CONNECTED_MS);
  }

  const SIGNALING_STREAM_TIMEOUT_MS = 30 * 60 * 1000;
  const NO_ANSWER_MS = 45000;
  let noAnswerTimer = null;

  // Background loop: every subsequent signaling message (from here on the
  // Noise session is established, so everything is encrypted) is decrypted,
  // decoded, and dispatched to the peer connection.
  //
  // Robustness audit finding (not yet live-reproduced -- found by static
  // read, same as #89's own original TAG_FALLBACK fix): a LOCALLY-triggered
  // fallback (attemptIceRestart's own grace-period timeout, or
  // pc.onconnectionstatechange's 'failed' handling calling
  // attemptChannelFallback directly) happens OUTSIDE this loop's own control
  // flow -- unlike the PEER-initiated path just below (TAG_FALLBACK
  // detected -> attemptChannelFallback(..., true) -> return, which already
  // stops this exact loop), nothing told this loop to stop looping. It kept
  // calling readFramed(stream) on the SAME underlying WsByteStream that
  // runChannelMediaCall's own new receive loop is now ALSO reading from
  // (attemptChannelFallback deliberately keeps `stream` open for the
  // channel transport to reuse -- it never closes it) -- two concurrent
  // readers racing on one buffer, each capable of destructively consuming
  // bytes the other one needed (WsByteStream.readExact mutates
  // this.chunks/this.totalLen with no reader-identity check at all).
  // Checking sessionEnded (set synchronously, before any await, at the top
  // of attemptChannelFallback -- same flag setupHeartbeatChannel's own
  // watchdog already checks for the identical reason) at the top of every
  // iteration stops this loop from issuing any FURTHER readFramed calls
  // once a fallback has begun, from either trigger path -- narrows the
  // race to at most the one readFramed call already in flight when the
  // fallback fires, not an unbounded ongoing contention.
  (async () => {
    while (true) {
      if (sessionEnded) return;
      let cipher;
      try {
        cipher = await readFramed(stream, SIGNALING_STREAM_TIMEOUT_MS, () => channelFallbackAttempted);
      } catch {
        if (sessionEnded || channelFallbackAttempted) return; // over, or yielded to the direct-channel loop
        if (!stream.closed) continue; // just nothing to say for half an hour
        signalingLost();
        return;
      }
      // CADS-webconference-demo#20: readFramed() above is guarded, but
      // decrypt()/decode/dispatch was not -- one malformed or undecryptable
      // signaling frame (or an SDP/ICE candidate the browser itself rejects
      // via setRemoteDescription/addIceCandidate) threw out of this async
      // IIFE with nothing awaiting it, silently ending the whole signaling
      // loop with zero UI feedback -- "the call just stops working." Same
      // cleanup as an explicit 'bye', since from here on this signaling
      // channel can't be trusted to keep making sense.
      try {
        const plain = noiseTransport.decrypt(cipher);
        // Checked before wasm.decodeSignalMessage even runs -- see
        // TAG_FALLBACK's own comment. A real SDP/ICE/bye SignalMessage is
        // never a single byte, so this can't collide with a genuine one.
        if (plain.length === 1 && plain[0] === TAG_FALLBACK) {
          if (disconnectedGraceTimer) { clearTimeout(disconnectedGraceTimer); disconnectedGraceTimer = null; }
          attemptChannelFallback('peer switched to the direct-channel transport', true);
          return;
        }
        const msg = wasm.decodeSignalMessage(plain);
        if (msg.kind === 'offer') {
          if (pc.remoteDescription) await refreshIceServers(pc); // a restart, see there
          await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          watchdog?.start(); // callee: ICE starts here (no-op after the first offer)
          sendSignal(wasm.encodeSignalAnswer(answer.sdp));
        } else if (msg.kind === 'answer') {
          await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
          clearTimeout(noAnswerTimer);
          watchdog?.start(); // caller: ICE starts here (no-op after the first answer)
        } else if (msg.kind === 'ice-candidate') {
          await pc.addIceCandidate({ candidate: msg.candidate, sdpMid: msg.sdpMid, sdpMLineIndex: msg.sdpMlineIndex });
        } else if (msg.kind === 'bye') {
          peerHungUp();
          return;
        }
      } catch (e) {
        if (sessionEnded) return; // hung up or switched while a description was being set
        log(`signaling loop: bad frame, ending call: ${e.message}`);
        sessionEnded = true;
        setStatus('peer-hung-up');
        addChatMessage(t('The connection was lost.'), 'system');
        pc.close();
        setActiveSession(null);
        stream.ws.close();
        returnToDialerAfterHangup();
        return;
      }
    }
  })();

  if (isCaller) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal(wasm.encodeSignalOffer(offer.sdp));
    // The watchdog waits for the answer: the other side reads the offer only after its camera prompt, and until then
    // nothing has been tried yet that could have failed.
    if (watchdog) {
      noAnswerTimer = setTimeout(() => {
        if (!sessionEnded) attemptChannelFallback(`no answer to the offer within ${NO_ANSWER_MS / 1000}s`);
      }, NO_ANSWER_MS);
    }
  }

  setStatus('signaling-active');
}

export {
  runWebrtcMediaCall,
};
