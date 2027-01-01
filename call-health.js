// Why does the other side hear nothing, why is there no filter? Every few seconds one line of figures about the running
// call, in the technical readout and, in the Android app, in the device's log. No names, no content.
import { log } from './ui-dom.js';
import { filterStats } from './video-filters.js';

const EVERY_MS = 10000;
const FIRST_MS = 3000; // many calls of a child are over after a few seconds
const short = (v) => (typeof v === 'number' ? Number(v.toPrecision(3)) : v ?? null);

function watchCallHealth(pc, media) {
  if (media.kind !== 'media') return;
  let before = {};
  const look = async () => {
    if (pc.connectionState === 'closed') { clearInterval(timer); return; }
    const now = {}, out = {};
    try {
      for (const s of (await pc.getStats()).values()) {
        const audio = s.kind === 'audio';
        if (s.type === 'media-source' && audio) { now.mic = s.totalAudioEnergy; out.micLevel = short(s.audioLevel); out.echoLoss = short(s.echoReturnLossEnhancement); }
        if (s.type === 'outbound-rtp' && audio) now.sent = s.bytesSent;
        if (s.type === 'inbound-rtp' && audio) { now.heard = s.totalAudioEnergy; now.got = s.bytesReceived; now.lost = s.packetsLost; now.filled = s.concealedSamples; }
        if (s.type === 'remote-inbound-rtp' && audio) out.lostThere = short(s.fractionLost); // what the other side misses of us
      }
    } catch (_) { return; }
    for (const k of Object.keys(now)) out[k] = short((now[k] ?? 0) - (before[k] ?? 0)); // since the last line
    before = now;
    const mic = media.stream.getAudioTracks()[0], set = mic?.getSettings() ?? {};
    out.track = mic ? `${mic.readyState}${mic.enabled ? '' : ' off'}${mic.muted ? ' muted' : ''}` : 'none';
    out.processing = [set.echoCancellation, set.noiseSuppression, set.autoGainControl].map((v) => (v === false ? 0 : v ?? '?')).join('/');
    const f = filterStats();
    if (f) out.filter = [f.filter, `${short(f.fps)} fps`, `level ${f.level}`, `detect ${short(f.detectMs)} ms`, `${f.faces} faces`, Object.values(f.delegate ?? {}).join('+')].join(', ');
    log(`call-health ${JSON.stringify(out)}`);
  };
  setTimeout(look, FIRST_MS);
  const timer = setInterval(look, EVERY_MS);
}

export { watchCallHealth };
