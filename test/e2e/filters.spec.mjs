// The video filters inside the real page: picker, calls, practice mode, guards, with the real models on a synthetic
// camera and under the real CSP. No server and no camera needed.
//   npx playwright test filters
import { test as base, expect } from '@playwright/test';
import { ORIGIN, browserArgs, serveFolder } from '../filters/run.mjs';

const test = base.extend({
  log: async ({ context }, use) => { await use(await serveFolder(context)); },
  app: async ({ log, page }, use) => {
    await page.addInitScript(setup);
    await page.goto(`${ORIGIN}/`);
    await page.evaluate(async () => { T.vf = await import('/video-filters.js'); T.cs = await import('/call-session.js'); });
    await use(page);
    expect(log.external, 'requests to other hosts').toEqual([]);
    expect(log.csp, 'CSP violations').toEqual([]);
    expect(log.console.filter((l) => l.startsWith('pageerror')), 'uncaught errors').toEqual([]);
  },
});
test.use({ locale: 'de-DE', launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: browserArgs() } });

// Runs in the page: a camera that needs no hardware, and a list of every track it ever gave out.
function setup() {
  const T = window.T = { given: [], peer: [], size: [640, 480], sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  T.cam = async () => {
    const { makePerson, drawScene } = await import('/test/filters/synth.js');
    const c = document.createElement('canvas'); [c.width, c.height] = T.size;
    const g = c.getContext('2d'); let n = 0;
    const paint = () => drawScene(g, c.width, c.height, [makePerson({ x: 0.5 + 0.04 * Math.sin(n++ / 12) }, c.width, c.height)]);
    paint();
    const track = c.captureStream(30).getVideoTracks()[0];
    const timer = setInterval(() => { if (track.readyState === 'ended') clearInterval(timer); else paint(); }, 33);
    T.given.push(track);
    return track;
  };
  navigator.mediaDevices.getUserMedia = async () => new MediaStream([await T.cam()]);
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput' }, { kind: 'videoinput' }];
  T.session = (kind = 'webrtc') => ({ kind, replaceOutgoingVideoTrack: async (t) => { T.peer.push(t); } });
  T.live = () => T.given.filter((t) => t.readyState === 'live').length;
  T.media = async () => ({ kind: 'media', stream: await navigator.mediaDevices.getUserMedia() });
  T.until = async (f, ms = 30000) => { const t = performance.now(); while (performance.now() - t < ms) { const v = await f(); if (v) return v; await T.sleep(50); } return null; };
  // The call screen with working buttons, but nobody on the other side.
  T.call = async (kind) => {
    const cc = await import('/call-controls.js'), ui = await import('/ui-dom.js'), { getLocalMedia } = await import('/camera.js');
    T.cs.setActiveSession(T.session(kind)); T.peer.length = 0;
    T.m = await getLocalMedia();
    ui.showCallScreen();
    document.getElementById('local-video').srcObject = T.m.stream;
    cc.setupControls(T.m, () => { T.cs.setActiveSession(null); });
  };
}

const stats = (page) => page.evaluate(() => T.vf.filterStats());
const running = (page, id) => expect.poll(async () => { const s = await stats(page); return s && s.detections > 5 ? s.filter : null; }, { timeout: 40000 }).toBe(id);
const option = (root, name) => root.getByRole('option', { name, exact: true });

test('nothing but the small picker loads before the picker opens, and no model before a choice', async ({ app, log }) => {
  const loaded = () => [...log.files.keys()].filter((f) => /mediapipe|\/filters\//.test(f) && !f.startsWith('/test/')).sort();
  expect(loaded()).toEqual(['/filters/kid-picker.js', '/filters/picker.css', '/filters/picker.js']);
  await app.evaluate(() => T.call());
  await app.locator('#btn-video-filters').click();
  await expect(option(app.locator('#filter-menu'), 'Hase')).toBeVisible();
  expect(loaded().filter((f) => /mediapipe|engine|vision/.test(f))).toEqual([]);
});

test('in a call: pick, switch and turn off with the picker, which stays open', async ({ app }) => {
  await app.evaluate(() => T.call());
  const button = app.locator('#btn-video-filters'), menu = app.locator('#filter-menu');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(option(menu, 'Hase')).toBeVisible();
  expect(await menu.getByRole('option').count()).toBeGreaterThanOrEqual(21);
  await option(menu, 'Hase').click();
  await expect(option(menu, 'Hase')).toHaveAttribute('aria-selected', 'true');
  await expect(menu.getByRole('status')).toHaveText('Hase wird geladen…');
  await running(app, 'bunny');
  await expect(menu.getByRole('status')).toHaveText('Hase ist an');
  await expect(button).toHaveAttribute('aria-label', 'Video filters: Bunny');
  await menu.getByRole('button', { name: 'Hintergründe' }).click();
  await expect(option(menu, 'Weltall')).toBeInViewport();
  await option(menu, 'Weltall').click();
  await expect(menu.getByRole('status')).toHaveText('Weltall ist an', { timeout: 30000 });
  await expect(menu.locator('[aria-selected=true]')).toHaveCount(1);
  await option(menu, 'Ohne').click();
  await expect(menu.getByRole('status')).toHaveText('Kein Filter');
  const r = await app.evaluate(() => ({ stats: T.vf.filterStats(), raw: T.m.stream.getVideoTracks()[0] === T.given[0], live: T.given[0].readyState, peer: T.peer.map((t) => t === T.given[0]) }));
  expect(r).toEqual({ stats: null, raw: true, live: 'live', peer: [false, true] });
  await app.locator('#remote-tile').click();
  await expect(menu).toBeHidden();
});

test('keyboard: arrows move, Enter picks, Escape closes', async ({ app }) => {
  await app.evaluate(() => T.call());
  const menu = app.locator('#filter-menu');
  await app.locator('#btn-video-filters').focus();
  await app.keyboard.press('Enter');
  await expect(option(menu, 'Ohne')).toBeFocused();
  await app.keyboard.press('ArrowRight'); await app.keyboard.press('ArrowRight');
  await expect(option(menu, 'Katze')).toBeFocused();
  expect(await menu.locator('[role=option][tabindex="0"]').count()).toBe(1);
  await app.keyboard.press('End');
  const last = menu.getByRole('option').last();
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 1 });
  await app.keyboard.press('Home'); await app.keyboard.press('ArrowRight'); await app.keyboard.press('Enter');
  await running(app, 'bunny');
  await app.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(app.locator('#btn-video-filters')).toBeFocused();
});

for (const [width, height] of [[320, 568], [360, 640], [393, 780], [780, 360], [1280, 800]]) {
  test(`layout at ${width}x${height}: large targets, nothing over the call buttons`, async ({ app }) => {
    await app.setViewportSize({ width, height });
    await app.evaluate(() => T.call());
    const place = () => app.evaluate(() => { const r = document.getElementById('btn-hangup').getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y + scrollY)]; });
    const before = await place();
    await app.locator('#btn-video-filters').click();
    await expect(option(app.locator('#filter-menu'), 'Hase')).toBeVisible();
    expect(await place(), 'the hang-up button does not move').toEqual(before);
    const r = await app.evaluate(() => {
      const box = (e) => e.getBoundingClientRect(), menu = box(document.getElementById('filter-menu')), hang = document.getElementById('btn-hangup'), h = box(hang);
      const overlaps = [...document.querySelectorAll('.controls button.ctl'), ...(innerWidth <= 640 || innerHeight <= 500 ? [document.getElementById('local-tile')] : [])]
        .filter((b) => { const q = box(b); return q.width && q.left < menu.right && q.right > menu.left && q.top < menu.bottom && q.bottom > menu.top; }).map((b) => b.id);
      const small = [...document.querySelectorAll('#filter-menu button')].filter((b) => { const q = box(b); return !b.hidden && (q.width < 48 || q.height < 48); }).map((b) => b.textContent);
      const clipped = [...document.querySelectorAll('.filter-name')].filter((n) => n.scrollWidth > n.parentElement.clientWidth + 1).map((n) => n.textContent);
      const self = box(document.getElementById('local-tile'));
      return { overlaps, small, selfVisible: self.top >= 0 && self.bottom <= innerHeight + 1, clipped, inside: menu.left >= 0 && menu.right <= innerWidth && menu.top >= 0 && menu.bottom <= innerHeight + 1,
        hangup: document.elementFromPoint(h.x + h.width / 2, h.y + h.height / 2)?.closest('button') === hang, wide: document.documentElement.scrollWidth <= innerWidth };
    });
    expect(r).toEqual({ overlaps: [], small: [], selfVisible: true, clipped: [], inside: true, hangup: true, wide: true });
  });
}

test('the back gesture closes the picker first, the call goes on', async ({ app }) => {
  // pkg/ is a build product; without it app.js, which sets up the navigation, would not start
  await app.route('**/pkg/ct_agent_wasm.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'export default async () => {};' }));
  await app.reload();
  await app.evaluate(async () => { T.vf = await import('/video-filters.js'); T.cs = await import('/call-session.js'); await T.call(); });
  const button = app.locator('#btn-video-filters'), menu = app.locator('#filter-menu');
  await button.click();
  await expect(menu).toBeVisible();
  await expect.poll(() => app.evaluate(() => !!history.state?.wcLayer)).toBe(true);
  await app.goBack();
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(app.locator('#call-screen')).toBeVisible();
});

test('English names for other languages', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'fr-FR' });
  await serveFolder(context);
  const page = await context.newPage();
  await page.addInitScript(setup);
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async () => { T.vf = await import('/video-filters.js'); T.cs = await import('/call-session.js'); await T.call(); });
  await page.locator('#btn-video-filters').click();
  await expect(option(page.locator('#filter-menu'), 'Bunny')).toBeVisible();
  await context.close();
});

test('a device without WebGL2 is only offered what it can run', async ({ app }) => {
  await app.evaluate(async () => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...a) { return kind === 'webgl2' ? null : real.call(this, kind, ...a); };
    await T.call();
  });
  await app.locator('#btn-video-filters').click();
  const menu = app.locator('#filter-menu');
  await expect(option(menu, 'Hase')).toBeVisible();
  await expect(option(menu, 'Weltall')).toHaveCount(0);
  await option(menu, 'Hase').click();
  await running(app, 'bunny');
});

test('the list or a model cannot be loaded: message, camera untouched, retry works', async ({ app, log }) => {
  await app.evaluate(() => T.call());
  const menu = app.locator('#filter-menu');
  log.block = /filters\/registry\.js/;
  await app.locator('#btn-video-filters').click();
  await expect(menu.getByRole('status')).toHaveText('Die Filter konnten nicht geladen werden.');
  log.block = null;
  await menu.getByRole('button', { name: 'Nochmal versuchen' }).click();
  await expect(option(menu, 'Hase')).toBeVisible();
  log.block = /face_landmarker\.task/;
  await option(menu, 'Hase').click();
  await expect(menu.getByRole('status')).toContainText('konnte nicht geladen werden', { timeout: 40000 });
  expect(await app.evaluate(() => T.m.stream.getVideoTracks()[0] === T.given[0] && T.given[0].readyState)).toBe('live');
  log.block = null;
  await option(menu, 'Hase').click();
  await running(app, 'bunny');
});

test('refused on the direct-channel transport', async ({ app }) => {
  await app.evaluate(() => T.call('channel'));
  await app.locator('#btn-video-filters').click();
  const menu = app.locator('#filter-menu');
  await expect(option(menu, 'Hase')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu.getByRole('status')).toContainText('Direktverbindung');
  await option(menu, 'Hase').click({ force: true });
  const r = await app.evaluate(async () => { await T.vf.selectFilterStyle(T.m, 'bunny'); return { stats: T.vf.filterStats(), same: T.m.stream.getVideoTracks()[0] === T.given[0], peer: T.peer.length }; });
  expect(r).toEqual({ stats: null, same: true, peer: 0 });
});

test('camera switch keeps the drawn track, follows the new size, and "camera off" survives', async ({ app }) => {
  const r = await app.evaluate(async () => {
    await T.call();
    const m = T.m, first = T.given[0];
    first.enabled = false; // camera switched off before the filter is chosen
    await T.vf.selectFilterStyle(m, 'bunny');
    const drawn = m.stream.getVideoTracks()[0], offKept = drawn.enabled === false;
    drawn.enabled = true;
    await T.until(() => T.vf.filterStats().faces === 1);
    T.size = [480, 640];
    document.getElementById('btn-switch-camera').click();
    const turned = !!await T.until(() => { const s = T.vf.filterStats(); return s.width === 480 && s.height === 640 && s.faces === 1; });
    const second = T.given.at(-1), same = m.stream.getVideoTracks()[0] === drawn;
    drawn.enabled = false;
    await T.vf.selectFilterStyle(m, null);
    const back = m.stream.getVideoTracks()[0];
    return { offKept, turned, same, given: T.given.length, firstEnded: first.readyState, back: back === second, stillOff: back.enabled === false,
      peer: T.peer.map((t) => (t === drawn ? 'drawn' : t === second ? 'second' : 'first')) };
  });
  expect(r).toEqual({ offKept: true, turned: true, same: true, given: 2, firstEnded: 'ended', back: true, stillOff: true, peer: ['drawn', 'second'] });
});

test('hanging up while a filter loads starts nothing, hanging up while it runs stops everything', async ({ app }) => {
  const r = await app.evaluate(async () => {
    const real = window.setTimeout; // the hang-up reloads the page after 1.2 s, too early for this test
    window.setTimeout = (f, ms, ...a) => (ms === 1200 ? 0 : real(f, ms, ...a));
    await T.call();
    const p = T.vf.selectFilterStyle(T.m, 'bunny');
    await T.sleep(30); document.getElementById('btn-hangup').click(); await p;
    const early = { stats: T.vf.filterStats(), pushed: T.peer.length, live: T.live() };
    await T.call();
    await T.vf.selectFilterStyle(T.m, 'bunny'); await T.until(() => T.vf.filterStats()?.detections > 5);
    const drawn = T.m.stream.getVideoTracks()[0];
    document.getElementById('btn-hangup').click();
    return { early, late: { stats: T.vf.filterStats(), live: T.live(), drawn: drawn.readyState } };
  });
  expect(r).toEqual({ early: { stats: null, pushed: 0, live: 0 }, late: { stats: null, live: 0, drawn: 'ended' } });
  await expect.poll(() => app.workers().length).toBe(0);
});

test('quick picks start one engine with the last choice; "none" while loading starts nothing', async ({ app }) => {
  const r = await app.evaluate(async () => {
    const m = await T.media();
    await Promise.all(['bunny', 'pup', 'ladybug'].map((id) => T.vf.selectFilterStyle(m, id)));
    const s1 = T.vf.filterStats().filter, n = m.stream.getVideoTracks().length;
    T.vf.stopVideoFilterCompositor();
    const m2 = await T.media(), raw = T.given.at(-1), q = T.vf.selectFilterStyle(m2, 'bunny');
    T.vf.selectFilterStyle(m2, null); await q;
    const out = { s1, n, off: T.vf.filterStats(), same: m2.stream.getVideoTracks()[0] === raw && raw.readyState };
    raw.stop();
    return { ...out, live: T.live() };
  });
  expect(r).toEqual({ s1: 'ladybug', n: 1, off: null, same: 'live', live: 0 });
});

test('practice mode: enter, pick, leave with all tracks stopped, also while loading', async ({ app }) => {
  await app.evaluate(async () => { (await import('/ui-dom.js')).showSimpleScreen(); T.pm = await import('/practice-mode.js'); await T.pm.enterPracticeMode(() => { T.left = true; }); });
  const row = app.locator('#practice-filter-row');
  await option(row, 'Prinzessin').click();
  await expect(row.getByRole('status')).toHaveText('Prinzessin wird geladen…');
  await app.locator('#practice-done-btn').click(); // in the middle of the download
  expect(await app.evaluate(() => ({ left: T.left, live: T.live() }))).toEqual({ left: true, live: 0 });

  // straight back in: the new round must not wait for, or be swallowed by, the abandoned one
  await app.evaluate(() => T.pm.enterPracticeMode(() => {}));
  await expect(row.getByRole('status')).toHaveText('Kein Filter');
  await option(row, 'Prinzessin').click();
  await running(app, 'princess');
  await expect.poll(() => app.evaluate(() => { const v = document.getElementById('practice-video'); return v.videoWidth > 0 && v.currentTime > 0; })).toBe(true);
  await app.locator('#practice-done-btn').click();
  expect(await app.evaluate(() => ({ live: T.live(), stats: T.vf.filterStats(), src: document.getElementById('practice-video').srcObject }))).toEqual({ live: 0, stats: null, src: null });
  await expect.poll(() => app.workers().length).toBe(0);
});

test('without frame callbacks (hidden page) the picture keeps moving, and it recovers', async ({ app }) => {
  const r = await app.evaluate(async () => {
    const m = await T.media();
    await T.vf.selectFilterStyle(m, 'bunny');
    await T.sleep(500);
    const real = HTMLVideoElement.prototype.requestVideoFrameCallback;
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 0;
    await T.sleep(300);
    const a = T.vf.filterStats(); await T.sleep(2000); const b = T.vf.filterStats();
    HTMLVideoElement.prototype.requestVideoFrameCallback = real;
    document.dispatchEvent(new Event('visibilitychange'));
    await T.sleep(300);
    const c = T.vf.filterStats(); await T.sleep(1500); const d = T.vf.filterStats();
    T.vf.stopVideoFilterCompositor();
    return { hidden: b.frames - a.frames, watchdog: b.watchdog - a.watchdog, after: (d.frames - c.frames) / 1.5 };
  });
  expect(r.hidden).toBeGreaterThanOrEqual(4);
  expect(r.watchdog).toBeGreaterThanOrEqual(4);
  expect(r.after).toBeGreaterThan(browserArgs().includes('--use-angle=metal') ? 15 : 2);
});

test('100 switches through all filters: GPU objects do not grow, one track, nothing left over', async ({ app }) => {
  test.setTimeout(180000);
  const r = await app.evaluate(async () => {
    const ids = (await T.vf.listVideoFilters()).filters.map((f) => f.id), m = await T.media();
    const { FilterEngine } = await import('/filters/engine.js'), { getFilter } = await import('/filters/registry.js');
    await T.vf.selectFilterStyle(m, ids[0]);
    for (let i = 0; i < 100; i++) { await T.vf.selectFilterStyle(m, ids[i % ids.length]); await T.sleep(i % 5 ? 0 : 60); }
    await T.sleep(300);
    const s = T.vf.filterStats(), tracks = m.stream.getVideoTracks().length;
    T.vf.stopVideoFilterCompositor();
    // The same on one engine with drawn frames, where every object can be counted.
    const { makePerson, drawScene, makeMask } = await import('/test/filters/synth.js');
    const vision = { has: () => true, load: async () => {}, close() {}, delegate: {}, worker: null };
    const e = new FilterEngine({ manual: true, vision }), c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const people = [makePerson({ jaw: 1, brow: 1 }, 320, 240)], seen = { faces: [people[0].face], mask: makeMask(320, 240, people) };
    drawScene(c.getContext('2d'), 320, 240, people);
    let t = 1000;
    const cycle = async (i) => { await e.setFilter(getFilter(ids[i % ids.length])); for (let k = 0; k < 6; k++) e.renderManual(c, 320, 240, seen, t += 33); };
    for (let i = 0; i < ids.length; i++) await cycle(i);
    await e.setFilter(null); const before = { ...e.gfx.live };
    for (let i = 0; i < 100; i++) await cycle(i);
    await e.setFilter(null); const after = { ...e.gfx.live }, glError = e.gfx.gl.getError(), drawErrors = e.count.drawErrors;
    e.dispose();
    return { errors: s.drawErrors + drawErrors, active: s.active, tracks, before, after, glError, live: T.live() };
  });
  expect(r).toMatchObject({ errors: 0, active: true, tracks: 1, glError: 0, live: 0 });
  expect(r.after).toEqual(r.before);
  await expect.poll(() => app.workers().length).toBe(0);
});

test('works on the page thread where workers are missing', async ({ app }) => {
  await app.evaluate(async () => { window.Worker = undefined; T.m = await T.media(); await T.vf.selectFilterStyle(T.m, 'bunny'); });
  await running(app, 'bunny');
  expect(await stats(app)).toMatchObject({ worker: false, faces: 1 });
});

test('a dead worker is replaced on the CPU, the video goes on meanwhile', async ({ app }) => {
  const r = await app.evaluate(async () => {
    const { FilterEngine } = await import('/filters/engine.js'), { getFilter } = await import('/filters/registry.js');
    const v = document.createElement('video'); v.muted = true; v.srcObject = new MediaStream([await T.cam()]); await v.play();
    const e = new FilterEngine({ video: v });
    await e.setFilter(getFilter('bunny')); e.start();
    await T.until(() => e.stats.detections > 5);
    e.vision.worker.onmessage = null; e.vision.worker.terminate(); // the worker dies without a word, e.g. out of memory
    const f0 = e.stats.frames; await T.sleep(3000); const during = e.stats.frames - f0;
    const d0 = e.stats.detections, again = !!await T.until(() => e.stats.detections > d0 + 5), s = e.stats;
    e.dispose();
    return { during, again, delegate: s.delegate.face, faces: s.faces };
  });
  expect(r.during).toBeGreaterThan(20);
  expect(r).toMatchObject({ again: true, delegate: 'CPU', faces: 1 });
});

test('a slow second model: the running filter keeps its detector, nothing is loaded twice', async ({ app, log }) => {
  await app.evaluate(async () => { T.m = await T.media(); await T.vf.selectFilterStyle(T.m, 'space'); await T.until(() => T.vf.filterStats().detections > 10); });
  log.slow = { path: /face_landmarker/, ms: 8000 }; // longer than the time limit of one detection
  const r = await app.evaluate(async () => {
    const t0 = performance.now(), job = T.vf.selectFilterStyle(T.m, 'bunny');
    await T.sleep(1500); const a = T.vf.filterStats(); await T.sleep(5500); const b = T.vf.filterStats();
    await job; const took = performance.now() - t0;
    await T.until(() => T.vf.filterStats().faces === 1);
    const c = T.vf.filterStats(); T.vf.stopVideoFilterCompositor();
    return { during: b.detections - a.detections, was: b.filter, now: c.filter, worker: c.worker, failures: c.visionFailures, faces: c.faces, took };
  });
  expect(r).toMatchObject({ was: 'space', now: 'bunny', worker: true, failures: 0, faces: 1 });
  expect(r.during).toBeGreaterThan(20);
  expect(r.took).toBeLessThan(12000);
  expect(log.requests.filter((f) => /face_landmarker/.test(f)).length).toBe(1);
});

test('the second model fails: the running filter goes on as before', async ({ app, log }) => {
  await app.evaluate(async () => { T.m = await T.media(); await T.vf.selectFilterStyle(T.m, 'bunny'); await T.until(() => T.vf.filterStats().faces === 1); });
  log.block = /selfie_segmenter/;
  const r = await app.evaluate(async () => {
    await T.vf.selectFilterStyle(T.m, 'space');
    const a = T.vf.filterStats(); await T.sleep(1500); const b = T.vf.filterStats();
    return { filter: b.filter, faces: b.faces, worker: b.worker, delegate: b.delegate.face === a.delegate.face, more: b.detections - a.detections };
  });
  expect(r).toMatchObject({ filter: 'bunny', faces: 1, worker: true, delegate: true });
  expect(r.more).toBeGreaterThan(10);
  log.block = null;
  await app.evaluate(() => T.vf.selectFilterStyle(T.m, 'space'));
  await running(app, 'space');
});

test('one file deep inside fails once: the retry works without a page reload', async ({ app, log }) => {
  const list = () => app.evaluate(() => T.vf.listVideoFilters().then((l) => l.filters.length > 20, () => 'failed'));
  log.block = /filters\/tiere\/animals\.js/;
  expect(await list()).toBe('failed');
  log.block = null;
  expect(await list()).toBe(true);
  log.block = /filters\/gfx\.js/;
  const on = () => app.evaluate(async () => { T.m ??= await T.media(); await T.vf.selectFilterStyle(T.m, 'comic'); return T.vf.filterStats()?.filter ?? null; });
  expect(await on()).toBe(null);
  log.block = null;
  expect(await on()).toBe('comic');
});

test('a new choice neither waits for the first download nor shares its failure', async ({ app, log }) => {
  log.slow = { path: /face_landmarker/, ms: 9000 };
  const swap = () => app.evaluate(async () => {
    const m = await T.media(), t0 = performance.now(), first = T.vf.selectFilterStyle(m, 'bunny');
    await T.sleep(700); T.vf.selectFilterStyle(m, 'comic'); await first;
    const r = { filter: T.vf.filterStats()?.filter ?? null, ms: performance.now() - t0 };
    await T.sleep(500); r.still = T.vf.filterStats()?.filter ?? null;
    T.vf.stopVideoFilterCompositor();
    return r;
  });
  const slow = await swap();
  expect(slow).toMatchObject({ filter: 'comic', still: 'comic' });
  expect(slow.ms).toBeLessThan(5000);
  log.slow = { path: /face_landmarker/, ms: 1500 }; log.block = /face_landmarker/;
  expect(await swap()).toMatchObject({ filter: 'comic', still: 'comic' });
});

// An engine of its own on the synthetic camera, for faults that the page cannot cause.
const engineTest = (app, body) => app.evaluate(async (src) => {
  const { FilterEngine } = await import('/filters/engine.js'), { getFilter } = await import('/filters/registry.js');
  const v = document.createElement('video'); v.muted = true; v.srcObject = new MediaStream([await T.cam()]); await v.play();
  const seen = [], e = new FilterEngine({ video: v, onStatus: (s) => seen.push(s) });
  T.e = e; T.seen = seen; T.pick = (id) => e.setFilter(getFilter(id)); T.crash = () => e.vision.worker.onerror({ message: 'test' });
  await T.pick(src); e.start();
  await T.until(() => e.stats.faces === 1 && e.stats.detections > 5);
}, body);

test('a failed restart of the detector is not final', async ({ app, log }) => {
  await engineTest(app, 'bunny');
  log.block = /vision_wasm|face_landmarker|vision-core/;
  await app.evaluate(async () => { T.crash(); await T.until(() => T.seen.includes('vision-dead')); });
  log.block = null;
  const r = await app.evaluate(async () => {
    const dead = T.seen.includes('vision-dead');
    await T.pick('fox'); const n = T.e.stats.detections, back = !!await T.until(() => T.e.stats.faces === 1 && T.e.stats.detections > n + 5, 15000); T.e.dispose();
    return { dead, back };
  });
  expect(r).toEqual({ dead: true, back: true });
});

test('switching off while the detector restarts reports nothing', async ({ app, log }) => {
  await engineTest(app, 'bunny');
  log.slow = { path: /vision_wasm/, ms: 1000 };
  const seen = await app.evaluate(async () => { T.crash(); await T.until(() => T.seen.includes('vision-restart')); T.e.dispose(); await T.sleep(2500); return T.seen; });
  expect(seen).toContain('vision-restart');
  expect(seen).not.toContain('vision-dead');
});

test('a choice made while the WebGL context is lost is drawn when it is back', async ({ app }) => {
  await app.evaluate(async () => { T.m = await T.media(); });
  await engineTest(app, 'fox');
  const r = await app.evaluate(async () => {
    const x = T.e.gfx.gl.getExtension('WEBGL_lose_context'); x.loseContext(); await T.until(() => T.e.stats.contextLost);
    const kept = await T.pick('space'), without = T.e.stats.active;
    x.restoreContext(); const back = !!await T.until(() => T.e.stats.active, 5000), s = T.e.stats; T.e.dispose();
    return { kept, without, back, filter: s.filter };
  });
  expect(r).toEqual({ kept: true, without: false, back: true, filter: 'space' });
});

test('the GPU process crashes: faces are found again without a new choice', async ({ app, browser }) => {
  // Camera pictures from ordinary memory, so that the crash cannot damage the input.
  await app.evaluate(async () => {
    const { makePerson, drawScene } = await import('/test/filters/synth.js'), cpu = { willReadFrequently: true };
    const s = document.createElement('canvas'); s.width = 640; s.height = 480; const g = s.getContext('2d', cpu), shots = [];
    for (let i = 0; i < 12; i++) { drawScene(g, 640, 480, [makePerson({ x: 0.5 + 0.04 * Math.sin(i / 2) }, 640, 480)]); shots.push(g.getImageData(0, 0, 640, 480)); }
    T.cam = async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d', cpu); let n = 0; const p = () => x.putImageData(shots[n++ % 12], 0, 0); p(); setInterval(p, 33); const t = c.captureStream(30).getVideoTracks()[0]; T.given.push(t); return t; };
  });
  await engineTest(app, 'bunny');
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.crashGpuProcess').catch(() => {});
  const r = await app.evaluate(async () => {
    const lost = !!await T.until(() => T.e.stats.contextLost, 8000); await T.sleep(500);
    const back = !!await T.until(() => T.e.stats.faces === 1 && T.e.stats.active, 25000), s = T.e.stats; T.e.dispose();
    return { lost, back, worker: s.worker };
  });
  test.skip(!r.lost, 'no GPU process to crash here');
  expect(r).toEqual({ lost: true, back: true, worker: true });
});

test('two heads close together: the order is recognised, paint of the rear one stays off the front one', async ({ app }) => {
  const r = await app.evaluate(async () => {
    const { FilterEngine } = await import('/filters/engine.js'), { getFilter } = await import('/filters/registry.js'), { makePerson, drawScene } = await import('/test/filters/synth.js');
    const vision = { has: () => true, load: async () => {}, close() {}, delegate: {}, worker: null }, out = [];
    const big = { x: 0.6, size: 0.36, y: 0.45 }, small = { x: 0.4, size: 0.28, y: 0.55 };
    for (const looks of [[0, 1], [1, 0], [0, 0]]) for (const poses of [[{ ...big, look: looks[0] }, { ...small, look: looks[1] }], [{ ...small, y: 0.42, look: looks[0] }, { ...big, y: 0.52, look: looks[1] }]]) for (const swap of [false, true]) {
      const e = new FilterEngine({ manual: true, vision }), c = document.createElement('canvas'); c.width = 640; c.height = 480;
      const people = poses.map((p) => makePerson(p, 640, 480)); // drawn in this order, the second is in front
      drawScene(c.getContext('2d'), 640, 480, people);
      await e.setFilter(getFilter('fox'));
      const faces = people.map((p) => p.face); if (swap) faces.reverse();
      for (let i = 0; i < 20; i++) e.renderManual(c, 640, 480, { faces }, 1000 + i * 33);
      const front = e.frame.face, want = people[1].px[12];
      out.push({ right: Math.abs(front.points[12] - want) < 5, order: e.frame.faces.at(-1) === front });
      if (looks[0] === 0 && looks[1] === 1 && poses[0].size > 0.3) { // the child's hair where it covers the parent's cheek
        const p = people[1].project(0.5, -0.2, 0.1), at = (k) => [...k.getContext('2d').getImageData(Math.round(p[0]), Math.round(p[1]), 1, 1).data].slice(0, 3);
        const a = at(c), b = at(e.canvas); out.at(-1).paint = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      }
      e.dispose();
    }
    return out;
  });
  expect(r.filter((x) => !x.right || !x.order)).toEqual([]);
  expect(Math.max(...r.filter((x) => 'paint' in x).map((x) => x.paint))).toBeLessThan(12);
});

test('practice mode shows the whole portrait picture, and sideways picture and picker side by side', async ({ app }) => {
  await app.setViewportSize({ width: 360, height: 640 });
  await app.evaluate(async () => { T.size = [480, 640]; (await import('/ui-dom.js')).showSimpleScreen(); const pm = await import('/practice-mode.js'); await pm.enterPracticeMode(() => {}); });
  await expect(option(app.locator('#practice-filter-row'), 'Hase')).toBeVisible();
  const look = () => app.evaluate(() => { const v = document.getElementById('practice-video').getBoundingClientRect(), p = document.getElementById('practice-filter-row').getBoundingClientRect(); return { ratio: +(v.width / v.height).toFixed(2), low: Math.max(v.bottom, p.bottom) <= innerHeight, apart: v.bottom <= p.top || v.right <= p.left, side: v.right <= p.left }; });
  await expect.poll(look).toEqual({ ratio: 0.75, low: true, apart: true, side: false });
  await app.setViewportSize({ width: 780, height: 360 });
  await expect.poll(look).toEqual({ ratio: 0.75, low: true, apart: true, side: true });
});

test('Tab goes from the Filters button into the open picker', async ({ app }) => {
  await app.setViewportSize({ width: 393, height: 780 });
  await app.evaluate(() => T.call());
  await app.locator('#btn-video-filters').click();
  await expect(option(app.locator('#filter-menu'), 'Ohne')).toBeVisible();
  await app.locator('#btn-video-filters').focus();
  await app.keyboard.press('Tab');
  await expect(option(app.locator('#filter-menu'), 'Ohne')).toBeFocused();
  expect(await app.evaluate(() => getComputedStyle(document.querySelector('footer.support')).visibility)).toBe('hidden');
});

test('a face filter that finds nobody says so, and the log has the figures', async ({ app }) => {
  await app.evaluate(async () => { (await import('/ui-dom.js')).showSimpleScreen(); const pm = await import('/practice-mode.js'); await pm.enterPracticeMode(() => {}); });
  await option(app.locator('#practice-filter-row'), 'Hase').click();
  await expect(app.locator('#log')).toContainText(/video filters: bunny: faces now \d.*draw errors 0/, { timeout: 25000 });
  const line = await app.locator('#log').evaluate((l) => l.textContent.match(/faces now (\d)/)[1]);
  expect(await app.evaluate(() => document.documentElement.classList.contains('no-face'))).toBe(line === '0');
  await expect(app.locator('#log')).toContainText('graphics: ');
});
