// Video filters: the picker menu, and the life cycle of the filter engine that replaces the outgoing camera track
// with a drawn one. The engine, the detectors and all filters live in filters/ (start with filters/CONTRACT.md). Only the
// small picker is part of the page. The list of filters loads when the picker opens, engine and models (about 15 MB) with
// the first filter that needs them.
//
// Everything runs on this device: models and code come from this app's own origin (vendor/mediapipe/README.md), and no
// picture, landmark or statistic leaves the browser.
//
// The outgoing track is swapped with RTCRtpSender.replaceTrack through getActiveSession() (call-session.js), so no
// renegotiation is needed. The direct-channel transport cannot do that: its MediaRecorder keeps the stream it was given,
// and a swap froze the picture there (live-reported). Filters are refused on it, see selectFilterStyle.

import { btnVideoFilters, filterMenu, log, addChatMessage } from './ui-dom.js';
import { getActiveSession } from './call-session.js';
import { createFilterPicker } from './filters/picker.js';
import { createKidPicker } from './filters/kid-picker.js';
import { kidMode } from './kid-store.js';
import { reportFilters } from './reports.js';

// Being offline once must not block a later retry. Browsers remember a failed import until the page is reloaded, also that
// of a file deep inside. So plain requests for the whole tree go first: they fail without that memory.
async function fetchTree(url, seen = new Set()) {
  if (seen.has(url.href)) return;
  seen.add(url.href);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url.pathname}: ${r.status}`);
  const source = await r.text();
  await Promise.all([...source.matchAll(/^import\b[^'"]*['"](\.[^'"]+)['"]/gm)].map((m) => fetchTree(new URL(m[1], url), seen)));
}
function lazy(url, load) {
  let job = null;
  const run = async () => {
    await fetchTree(new URL(url, import.meta.url));
    // Failing here, with the files just fetched, is rare but final.
    try { return await load(); } catch (e) { throw Object.assign(new Error(e.message), { reload: true }); }
  };
  return () => (job ??= run().catch((e) => { job = null; throw e; }));
}
const loadRegistry = lazy('./filters/registry.js', () => import('./filters/registry.js'));
const loadEngine = lazy('./filters/engine.js', () => import('./filters/engine.js'));

let videoFilterState = null; // {engine, sourceVideo, rawTrack, filteredTrack, style, wanted}
let starting = null;         // the first activation while it is loading: {wanted, cancelled, engine, changed}, see selectFilterStyle
let failed = null;           // {id, why: 'failed' | 'unsupported' | 'reload'}: the last choice that did not work, for the picker

const pickers = new Map();   // root element -> picker, see attachPicker
function pickerState() {
  return {
    wanted: starting ? starting.wanted : videoFilterState?.wanted ?? null,
    active: videoFilterState?.style ?? null,
    failed,
    blocked: getActiveSession()?.kind === 'channel',
  };
}
function syncPickers() {
  const state = pickerState();
  for (const p of pickers.values()) p.picker.update(state);
}

function createEngine(FilterEngine) {
  const sourceVideo = document.createElement('video');
  sourceVideo.muted = true;
  sourceVideo.playsInline = true;
  const engine = new FilterEngine({
    video: sourceVideo,
    onStatus: (what, detail) => {
      log(`video filters: ${what}${detail?.message ? ` (${detail.message})` : detail !== undefined ? ` ${detail}` : ''}`);
      if (['filter-error', 'vision-dead', 'no-webgl'].includes(what) || (what === 'vision' && /NOT found|found nobody/.test(detail.message))) {
        reportFilters(`${what}: ${detail?.message ?? ''}`);
      }
      if (what === 'filter-error') {
        failed = { id: engine.def.id, why: 'unsupported' };
        syncPickers();
      }
      if (what === 'vision-dead') addChatMessage('video filters stopped recognising faces on this device -- the video itself continues', 'system');
    },
  });
  return { engine, sourceVideo };
}

// Face filters show nothing while nobody is found, which looks like a broken filter. The log and the reports get the
// figures that tell the reasons apart, and kids' mode shows a sign (kid.css).
const FIRST_LOOK_S = 8, LOOK_EVERY_S = 60, NO_FACE_S = 4;
let watching = 0;
function watchEngine(engine) {
  let seconds = 0, alone = 0, everSeen = 0, filter = null;
  clearInterval(watching);
  watching = setInterval(() => {
    const s = engine.stats;
    if (s.filter !== filter) { filter = s.filter; seconds = alone = everSeen = 0; }
    seconds++;
    if (s.faces) everSeen++;
    alone = !engine.def?.needs?.face || s.faces ? 0 : alone + 1;
    document.documentElement.classList.toggle('no-face', alone >= NO_FACE_S);
    if (seconds !== FIRST_LOOK_S && seconds % LOOK_EVERY_S) return;
    const figures = `${s.filter}: faces now ${s.faces}, seen in ${everSeen} of ${seconds} s, detector ${JSON.stringify(s.delegate)} ${Math.round(s.detectMs ?? -1)} ms, `
      + `${s.detections} detections, draw errors ${s.drawErrors}, context lost ${s.contextLost}, detector failures ${s.visionFailures}, ${Math.round(s.fps ?? -1)} fps`;
    log(`video filters: ${figures}`);
    if (seconds === FIRST_LOOK_S && ((engine.def?.needs?.face && !everSeen) || s.drawErrors)) reportFilters(figures);
  }, 1000);
}

function discard({ engine, sourceVideo }) {
  clearInterval(watching);
  document.documentElement.classList.remove('no-face');
  engine.dispose();
  sourceVideo.pause();
  sourceVideo.srcObject = null;
}

function setSource(sourceVideo, track) {
  sourceVideo.srcObject = new MediaStream([track]);
  sourceVideo.play().catch(() => {});
}

function pushToPeer(track, what) {
  const session = getActiveSession();
  if (session) session.replaceOutgoingVideoTrack(track).catch((e) => log(`${what}: ${e.message || e}`));
}

// Swaps the drawn track into the stream.
function goLive(media, parts, style) {
  const rawTrack = media.stream.getVideoTracks()[0];
  if (parts.sourceVideo.srcObject?.getVideoTracks()[0] !== rawTrack) setSource(parts.sourceVideo, rawTrack);
  parts.engine.start();
  watchEngine(parts.engine);
  const filteredTrack = parts.engine.canvas.captureStream(30).getVideoTracks()[0];
  // "Camera off" is the track's enabled flag. It must survive the swap, and the camera itself has to keep running
  // underneath so that "camera on" works again.
  filteredTrack.enabled = rawTrack.enabled;
  rawTrack.enabled = true;
  media.stream.removeTrack(rawTrack);
  media.stream.addTrack(filteredTrack);
  videoFilterState = { ...parts, rawTrack, filteredTrack, style, wanted: style };
  pushToPeer(filteredTrack, 'filter track swap failed');
}

// Called by camera.js's switchCamera while a filter is active (CADS-webconference-demo#168): the engine owns the camera
// track then, media.stream only carries the drawn one. Returns true if it took the new track, so that the caller leaves
// media.stream alone.
function replaceFilterSource(newTrack) {
  const state = videoFilterState;
  if (!state) return false;
  const oldRawTrack = state.rawTrack;
  state.rawTrack = newTrack;
  state.engine.sourceChanged();
  setSource(state.sourceVideo, newTrack);
  if (oldRawTrack && oldRawTrack !== newTrack && oldRawTrack.readyState !== 'ended') oldRawTrack.stop();
  return true;
}

function disableVideoFilterAndRestoreCamera(media) {
  const state = videoFilterState;
  if (!state) return;
  videoFilterState = null;
  const { rawTrack, filteredTrack } = state;
  rawTrack.enabled = filteredTrack.enabled; // switched off stays switched off
  media.stream.removeTrack(filteredTrack);
  if (rawTrack.readyState !== 'ended') media.stream.addTrack(rawTrack);
  pushToPeer(rawTrack, 'filter track restore failed');
  filteredTrack.stop();
  discard(state);
}

// Called from returnToDialerAfterHangup, the one place every end of a call passes through, and when practice mode is
// left. The raw camera track is not part of media.stream while a filter is active, so nobody else would stop it: without
// this the camera light stays on after hanging up.
function stopVideoFilterCompositor() {
  if (starting) {
    // Forgotten at once: the next call or practice round must be able to start a filter while this download still ends.
    starting.cancelled = true;
    starting.engine?.dispose();
    starting = null;
  }
  failed = null;
  const state = videoFilterState;
  videoFilterState = null;
  if (state) {
    try { state.rawTrack.stop(); } catch (_) {}
    try { state.filteredTrack.stop(); } catch (_) {}
    discard(state);
    setLabel(null);
  }
  syncPickers();
}

// `name` is the English name, like the rest of the call controls.
function setLabel(name) { btnVideoFilters.setAttribute('aria-label', `Video filters: ${name ?? 'off'}`); }

function reportFailure(e, id) {
  failed = { id, why: e?.message === 'unsupported' ? 'unsupported' : e?.reload ? 'reload' : 'failed' };
  if (failed.why === 'unsupported') addChatMessage('this video filter does not work on this device', 'system');
  else {
    log(`video filters unavailable: ${e?.message || e}`);
    reportFilters(`unavailable: ${e?.message || e}`);
    addChatMessage('video filters failed to load -- continuing without them', 'system');
  }
}

// Applies an explicit style: null for none, or the id of a filter in filters/registry.js. The button always reads
// "Filters"; which one is active shows in the picker and in the button's aria-label.
async function selectFilterStyle(media, style) {
  if (media.kind !== 'media') return;
  // The picker offers nothing on this transport either; this check covers every other way in.
  if (getActiveSession()?.kind === 'channel') {
    addChatMessage('video filters aren\'t available on the direct-channel connection yet -- switching filters here would freeze the video', 'system');
    syncPickers();
    return;
  }
  failed = null;
  if (starting) {
    // Never a second engine while the first one is still loading: it would leak a render loop and the camera track. The
    // running activation turns to the latest choice at once.
    starting.wanted = style;
    starting.changed?.();
    syncPickers();
    return;
  }
  if (style === null) {
    disableVideoFilterAndRestoreCamera(media);
    setLabel(null);
    syncPickers();
    return;
  }
  if (videoFilterState) return switchFilter(videoFilterState, style);

  const job = starting = { wanted: style, cancelled: false };
  // Practice mode never has a session, so "no session" alone does not mean that a call has ended meanwhile.
  const hadSession = !!getActiveSession();
  const ended = () => job.cancelled || (hadSession && !getActiveSession());
  let parts = null;
  let current = style, name = null;
  syncPickers();
  try {
    const [{ FilterEngine }, { getFilter }] = await Promise.all([loadEngine(), loadRegistry()]);
    if (ended()) return;
    parts = createEngine(FilterEngine);
    job.engine = parts.engine;
    const track = media.stream.getVideoTracks()[0];
    if (!track) return;
    setSource(parts.sourceVideo, track); // the camera picture is ready by the time the models are
    do {
      current = job.wanted;
      if (current === null || ended()) return;
      const def = getFilter(current);
      if (!def) throw new Error(`unknown filter "${current}"`);
      name = def.name.en;
      const changed = new Promise((r) => { job.changed = r; });
      try {
        // A new choice does not wait for the download of the old one, and does not share its fate.
        await Promise.race([parts.engine.setFilter(def), changed]);
      } catch (e) {
        if (current === job.wanted) throw e;
      }
    } while (current !== job.wanted);
    // Hanging up while this was loading found nothing to stop yet -- starting now would revive the camera.
    if (ended() || getActiveSession()?.kind === 'channel' || media.stream.getVideoTracks()[0]?.readyState !== 'live') return;
    goLive(media, parts, current);
    parts = null;
  } catch (e) {
    if (!ended()) reportFailure(e, current);
  } finally {
    if (parts) discard(parts);
    if (starting === job) {
      starting = null;
      setLabel(videoFilterState ? name : null);
      syncPickers();
    }
  }
}

async function switchFilter(state, style) {
  state.wanted = style;
  syncPickers();
  try {
    const { getFilter } = await loadRegistry();
    const def = getFilter(style);
    if (!def) throw new Error(`unknown filter "${style}"`);
    if (state !== videoFilterState || state.wanted !== style) return;
    // The previous filter keeps running until the new one has its models. A later choice wins.
    if (!await state.engine.setFilter(def) || state !== videoFilterState) return;
    state.style = style;
    setLabel(def.name.en);
  } catch (e) {
    if (state !== videoFilterState || state.wanted !== style) return;
    state.wanted = state.style;
    reportFailure(e, style);
  }
  syncPickers();
}

// The registry's filters in menu order, without those this device cannot run.
async function listVideoFilters() {
  const { listFilters, CATEGORIES } = await loadRegistry();
  const can = deviceAbilities();
  const filters = listFilters().filter(({ needs = {} }) => (!needs.gl || can.gl) && (!(needs.face || needs.mask) || can.vision));
  return { categories: CATEGORIES, filters: filters.map(({ id, name, icon, category }) => ({ id, name, icon, category })) };
}

let abilities = null;
function deviceAbilities() {
  if (abilities) return abilities;
  const gl = document.createElement('canvas').getContext('webgl2');
  gl?.getExtension('WEBGL_lose_context')?.loseContext(); // browsers allow only a few contexts at a time
  // The smallest module with a SIMD instruction: the vendored detector build needs that.
  const simd = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
  const vision = typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array(simd));
  return (abilities = { gl: !!gl, vision });
}

// Shows the picker inside `root` and connects it to `media`, which may be another one than last time.
function attachPicker(root, media) {
  let entry = pickers.get(root);
  if (!entry) {
    entry = { media, picker: null };
    entry.picker = (kidMode() ? createKidPicker : createFilterPicker)(root, {
      load: listVideoFilters,
      onPick: (id) => selectFilterStyle(entry.media, id).catch((e) => log(`filter selection failed: ${e.message || e}`)),
    });
    pickers.set(root, entry);
  }
  entry.media = media;
  entry.picker.update(pickerState());
  return entry.picker;
}

function closeFilterMenu() {
  filterMenu.hidden = true;
  btnVideoFilters.setAttribute('aria-expanded', 'false');
}

function toggleFilterMenu(media) {
  if (media.kind !== 'media') return;
  if (!filterMenu.hidden) {
    closeFilterMenu();
    return;
  }
  const picker = attachPicker(filterMenu, media);
  filterMenu.hidden = false;
  btnVideoFilters.setAttribute('aria-expanded', 'true');
  filterMenu.onkeydown = (ev) => {
    if (ev.key !== 'Escape') return;
    closeFilterMenu();
    btnVideoFilters.focus();
  };
  // The hang-up button comes between this button and the picker in the page.
  btnVideoFilters.onkeydown = (ev) => {
    if (ev.key !== 'Tab' || ev.shiftKey || filterMenu.hidden) return;
    if (picker.focus()) ev.preventDefault();
  };
  const show = () => {
    if (filterMenu.hidden) return;
    filterMenu.scrollIntoView({ block: 'nearest' });
    if ([btnVideoFilters, document.body].includes(document.activeElement)) picker.focus();
  };
  show();
  picker.open().then(show);
}

// Engine statistics for tests and the technical readout; null while no filter is active.
const filterStats = () => videoFilterState?.engine.stats ?? null;

export {
  selectFilterStyle,
  toggleFilterMenu,
  closeFilterMenu,
  stopVideoFilterCompositor,
  replaceFilterSource,
  attachPicker,
  listVideoFilters,
  filterStats,
};
