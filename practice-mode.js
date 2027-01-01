// Live-requested: a local-only screen for kids to try out the video filters
// before a real call -- no dialing, no peer, no signaling of any kind.
//
// Research-confirmed before building this (see the plan this shipped from):
// a real "call yourself" loopback would need the FULL signaling pipeline
// (two separate registered sessions, a real Noise_IK handshake, grant
// minting) before the camera is ever touched -- heavyweight and fragile for
// what's meant to be a quick, always-available practice screen. Instead,
// this reuses getLocalMedia() (camera.js) and startVideoFilterCompositor/
// selectFilterStyle (video-filters.js) exactly as they already are: both
// already operate on a bare {kind, stream} media object and explicitly
// tolerate getActiveSession() === null throughout (every peer-push site is
// `if (session) ...`) -- zero changes needed to those files, zero call-
// transport code involved.
//
// Deliberately does NOT reuse the real call screen's #filter-menu popup --
// that element lives inside #call-screen and would be display:none via its
// hidden ancestor while practice mode (a different top-level screen) is
// showing (same class of bug #offline-banner had before this session's own
// robustness pass moved its listener registration out of setupControls).
// This screen has its own copy of the picker (attachPicker), always open.

import { getLocalMedia } from './camera.js';
import { attachPicker, stopVideoFilterCompositor } from './video-filters.js';
import {
  practiceScreen, practiceVideo, practiceFilterRow, practiceDoneBtn, practiceEmpty,
  showPracticeScreen,
} from './ui-dom.js';

let practiceMedia = null;
let onExit = null; // set by enterPracticeMode -- returns to whichever screen opened this one
// Real gap found live 2026-08-24: getUserMedia() (inside getLocalMedia())
// blocks on a real camera-permission prompt, which can take arbitrarily
// long -- if exitPracticeMode() fired while that await was still pending
// (the kid clicks "Done" during the prompt), practiceMedia was still null
// at that point (nothing to stop), but the LATER getLocalMedia() resolution
// still assigned the now-live camera/mic stream to practiceMedia and
// practiceVideo.srcObject even though the screen was already dismissed --
// no code path ever stopped those tracks again (orphaned live camera/mic,
// indicator light stuck on until page reload). Bumped on every enter/exit
// so a stale resolution can tell it was superseded.
let practiceGeneration = 0;

async function enterPracticeMode(exitCallback) {
  onExit = exitCallback;
  showPracticeScreen();
  practiceEmpty.hidden = true;
  practiceFilterRow.hidden = true;
  const myGeneration = ++practiceGeneration;
  const media = await getLocalMedia();
  if (myGeneration !== practiceGeneration) {
    // Superseded by an exit (or a fresh re-entry) while this was pending --
    // stop whatever we just acquired and bail out silently rather than
    // resurrecting a dismissed screen's camera/mic.
    if (media.kind === 'media') {
      for (const t of media.stream.getTracks()) t.stop();
    }
    return;
  }
  practiceMedia = media;
  if (practiceMedia.kind !== 'media') {
    // No camera/mic (denied, in use elsewhere, no hardware) -- getLocalMedia
    // already logged why; tell the kid plainly instead of showing a dead
    // black video box with filter buttons that would silently do nothing.
    practiceEmpty.hidden = false;
    return;
  }
  practiceVideo.srcObject = practiceMedia.stream;
  practiceFilterRow.hidden = false;
  attachPicker(practiceFilterRow, practiceMedia).open();
}

function exitPracticeMode() {
  practiceGeneration++;
  stopVideoFilterCompositor();
  if (practiceMedia?.stream) {
    for (const t of practiceMedia.stream.getTracks()) t.stop();
  }
  practiceMedia = null;
  practiceVideo.srcObject = null;
  practiceScreen.hidden = true;
  onExit?.();
  onExit = null;
}

practiceDoneBtn.onclick = exitPracticeMode;
// Nobody is looking any more, so camera and microphone go off. A permission prompt does not hide the page.
document.addEventListener('visibilitychange', () => { if (document.hidden && !practiceScreen.hidden) exitPracticeMode(); });
// The box takes the shape of the camera picture: hats and ears must not be cut off where they are tried out.
practiceVideo.addEventListener('resize', () => {
  const { videoWidth: w, videoHeight: h } = practiceVideo;
  if (w && h) practiceVideo.parentElement.style.setProperty('--ratio', String(w / h));
});

export { enterPracticeMode, exitPracticeMode };
