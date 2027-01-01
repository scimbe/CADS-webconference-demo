// E2E: automatic WebRTC -> direct-channel fallback.
//   npx playwright test            (needs ./build-wasm.sh and the grant CLI, see README)
// Each test runs a REAL two-party call (two browser contexts, real ct-agent-wasm
// Noise_IK, real RTCPeerConnection) through test/e2e/harness.mjs. "Arrives" is
// checked on content, not on status: the receiver must see the sender's colour
// sequence on the remote <video>, hear the sender's tone, and show the exact
// chat text the sender typed.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness } from './harness.mjs';
import { probe } from './page-probe.mjs';

const TONE = { caller: 440, callee: 880 };
let h;
const metrics = {};

test.beforeAll(async () => { h = await startHarness(); });
test.afterAll(async () => {
  await Promise.race([h?.close(), new Promise((r) => setTimeout(r, 2000))]); // a failed test leaves its pages connected
  const out = process.env.E2E_METRICS_FILE || path.join('test-results', 'fallback-metrics.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(metrics, null, 2));
});

async function openPeer(browser, url, role, blockIce, holeMs = 0, init = null) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (process.env.E2E_VERBOSE) console.log(`[${role}] ${m.text()}`); });
  await page.addInitScript(probe, { tone: TONE[role], blockIce, holeAfterSwitchMs: holeMs });
  if (init) await page.addInitScript(init);
  await page.addInitScript(() => {
    // timestamps for the transport badge and every chat line, set up as soon as the DOM exists
    document.addEventListener('DOMContentLoaded', () => {
      const e2e = window.__e2e;
      e2e.badge = [];
      e2e.chat = [];
      const badge = document.getElementById('transport-badge');
      new MutationObserver(() => e2e.badge.push({ text: badge.textContent, t: Date.now() })).observe(badge, { childList: true, characterData: true, subtree: true });
      const log = document.getElementById('chat-log');
      new MutationObserver(() => {
        const last = log.lastElementChild;
        if (last) e2e.chat.push({ cls: last.className, text: last.textContent, t: Date.now() });
      }).observe(log, { childList: true });
    });
  });
  const t0 = Date.now();
  await page.goto(url);
  await page.evaluate(() => window.__e2e.startSampling());
  return { ctx, page, t0 };
}

async function call(browser, { blockIce, holeMs = 0, init = {} }) { // init: {caller, callee}, functions that run in the page before the app
  const links = await h.newCall();
  const [callee, caller] = await Promise.all([
    openPeer(browser, links.callee, 'callee', blockIce, holeMs, init.callee),
    openPeer(browser, links.caller, 'caller', blockIce, holeMs, init.caller),
  ]);
  return { caller, callee, t0: Math.min(caller.t0, callee.t0) };
}

const e2eOf = (p) => p.page.evaluate(() => {
  const { sent, seen, peaks, ice, conn, badge, chat, t0 } = window.__e2e;
  return { sent, seen, peaks, ice, conn, badge, chat, t0 };
});

// per colour switch the receiver saw: time since the SENDER produced that colour
function videoLatencies(sender, receiver) {
  const out = [];
  for (const s of (receiver.seen || []).slice(1)) { // [0] is whatever frame showed first, not a switch
    const src = sender.sent.filter((x) => x.idx === s.idx && x.t <= s.t).pop();
    if (src) out.push(s.t - src.t);
  }
  return out;
}
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };

const videoState = (p) => p.page.evaluate(() => {
  const v = document.getElementById('remote-video');
  const b = v.buffered;
  return { t: v.currentTime, paused: v.paused, readyState: v.readyState, w: v.videoWidth,
    buffered: Array.from({ length: b.length }, (_, i) => [+b.start(i).toFixed(2), +b.end(i).toFixed(2)]),
    frames: v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames : null, seen: (window.__e2e.seen || []).length };
});

async function expectMediaAndChat({ caller, callee }, label) {
  // video: both directions show >= 4 colour switches of the other side's palette sequence
  for (const [sender, receiver, dir] of [[caller, callee, 'caller->callee'], [callee, caller, 'callee->caller']]) {
    try {
      await expect.poll(async () => videoLatencies(await e2eOf(sender), await e2eOf(receiver)).length, { timeout: 30000 }).toBeGreaterThanOrEqual(4);
    } catch (e) {
      console.log(`video ${dir} stalled:`, JSON.stringify(await videoState(receiver)));
      throw e;
    }
  }
  // audio: the dominant remote frequency is the OTHER side's tone (bin width ~11.7 Hz at 48 kHz/4096)
  const tone = async (p) => median((await e2eOf(p)).peaks.slice(-6).map((x) => x.hz));
  await expect.poll(() => tone(callee), { timeout: 20000 }).toBeGreaterThan(TONE.caller - 25);
  expect(await tone(callee)).toBeLessThan(TONE.caller + 25);
  await expect.poll(() => tone(caller), { timeout: 20000 }).toBeGreaterThan(TONE.callee - 25);
  expect(await tone(caller)).toBeLessThan(TONE.callee + 25);
  // chat, both directions, exact text
  const chatLat = [];
  for (const [from, to, name] of [[caller, callee, 'caller'], [callee, caller, 'callee']]) {
    const text = `${label} hallo von ${name} ${Math.random().toString(36).slice(2, 8)}`;
    await expect(from.page.locator('#chat-send')).toBeEnabled({ timeout: 20000 });
    await from.page.fill('#chat-input', text);
    const sentAt = await from.page.evaluate(() => Date.now());
    await from.page.press('#chat-input', 'Enter');
    await expect(to.page.locator('.chat-msg.peer', { hasText: text })).toHaveCount(1, { timeout: 15000 });
    const got = (await e2eOf(to)).chat.find((c) => c.text.includes(text));
    chatLat.push(got.t - sentAt);
  }
  const ce = await e2eOf(caller), cl = await e2eOf(callee);
  const lat = [...videoLatencies(ce, cl), ...videoLatencies(cl, ce)];
  return {
    firstRemoteVideoMs: Math.max(cl.seen[0].t - cl.t0, ce.seen[0].t - ce.t0),
    videoLatencyMedianMs: median(lat),
    videoLatencyMaxMs: Math.max(...lat),
    videoSamples: lat.length,
    chatLatencyMs: chatLat,
    toneCallerHearsHz: await tone(caller),
    toneCalleeHearsHz: await tone(callee),
  };
}

test('baseline: WebRTC connects, media and chat arrive (no fallback)', async ({ browser }) => {
  test.setTimeout(90000);
  h.config.fallback = { enabled: true, timeoutMs: 10000 };
  // direct host candidates allowed; STUN/TURN still unreachable, which is fine on one host
  const c = await call(browser, { blockIce: false });
  await expect.poll(async () => (await e2eOf(c.caller)).conn.some((x) => x.s === 'connected'), { timeout: 20000 }).toBe(true);
  const ce = await e2eOf(c.caller);
  const m = await expectMediaAndChat(c, 'webrtc');
  await expect(c.caller.page.locator('#transport-badge')).toHaveText('webrtc');
  await expect(c.callee.page.locator('#transport-badge')).toHaveText('webrtc');
  metrics.baselineWebrtc = { iceConnectedMs: ce.conn.find((x) => x.s === 'connected').t - c.t0, ...m };
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

for (const timeoutMs of [10000, 4000]) {
  test(`ICE blocked, signed-in account: switches to direct-channel after ${timeoutMs} ms, media and chat arrive`, async ({ browser }) => {
    test.setTimeout(120000);
    h.config.fallback = { enabled: true, timeoutMs };
    const c = await call(browser, { blockIce: true });
    await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: timeoutMs + 15000 });
    await expect(c.callee.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 10000 });
    const ce = await e2eOf(c.caller), cl = await e2eOf(c.callee);
    // never a nominated pair: ICE never reached connected/completed on either side
    for (const p of [ce, cl]) expect(p.ice.some((x) => x.s === 'connected' || x.s === 'completed')).toBe(false);
    const switchAt = Math.min(...[ce, cl].map((p) => p.badge.find((b) => b.text.includes('direct-channel')).t));
    const iceStart = Math.min(...[ce, cl].map((p) => (p.ice[0] || p.conn[0] || { t: p.t0 }).t));
    const sinceIce = switchAt - iceStart;
    // fires after the configured limit, not before, and not much later
    expect(sinceIce).toBeGreaterThanOrEqual(timeoutMs - 1000);
    expect(sinceIce).toBeLessThan(timeoutMs + 5000);
    // the switch is visible: badge + a short system line in the chat
    await expect(c.caller.page.locator('.chat-msg.system', { hasText: 'takes another way' }).first()).toBeVisible();
    const m = await expectMediaAndChat(c, `fallback${timeoutMs}`);
    metrics[`fallback${timeoutMs}`] = { switchAfterIceStartMs: sinceIce, switchAfterPageLoadMs: switchAt - c.t0, ...m };
    await c.caller.ctx.close(); await c.callee.ctx.close();
  });
}

test('the chat of a call shows its history once, also after the switch, and files by their name', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 3000 };
  const links = await h.newCall();
  const emails = { caller: 'oma@x.com', callee: 'mia@x.com' };
  const peers = await Promise.all(['callee', 'caller'].map(async (role) => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    await page.addInitScript(probe, { tone: TONE[role], blockIce: true, holeAfterSwitchMs: 0 });
    await page.goto(new URL('/play-frame.html', links[role]).href);
    await page.evaluate(async ({ me, peer, key }) => { // an earlier chat, and what a call started on this page leaves behind
      const { ChatStore } = await import('/chatStore.js');
      const store = new ChatStore({ email: me, holderPriv: key });
      await store.record({ peerEmail: peer, from: 'peer', seq: 1, received: true, text: 'von gestern' });
      await store.record({ peerEmail: peer, from: 'peer', seq: 2, received: true, kind: 'file', fileName: 'Bild.png', fileMimeType: 'image/png', fileSize: 3, fileBytes: new Uint8Array(3) });
      sessionStorage.setItem('ct-webconference-call-emails', JSON.stringify({ myEmail: me, peerEmail: peer }));
    }, { me: emails[role], peer: emails[role === 'caller' ? 'callee' : 'caller'], key: new URL(links[role]).searchParams.get('holderPriv') });
    await page.goto(links[role]);
    return { ctx, page };
  }));
  const [callee, caller] = peers;
  await onChannel({ caller, callee });
  for (const p of peers) {
    await expect(p.page.locator('#chat-send')).toBeEnabled({ timeout: 15000 });
    await p.page.waitForTimeout(500);
    const lines = await p.page.locator('#chat-log .chat-msg.peer div:first-child').allTextContents();
    expect(lines).toEqual(['von gestern', '📎 Bild.png']);
  }
  await caller.page.evaluate(async () => { // from another tab of the same person
    new BroadcastChannel('ct-webconference-chat:oma@x.com').postMessage({ peerEmail: 'mia@x.com', from: 'peer', seq: 3, ts: 1, kind: 'file', fileName: 'Zwei.png', blob: new Blob(['x']) });
  });
  await expect(caller.page.locator('#chat-log .chat-msg.peer', { hasText: '📎 Zwei.png' })).toHaveCount(1);
  for (const p of peers) await p.ctx.close();
});

test('ICE blocked, long limit: ICE "failed" itself triggers the switch, without an ICE restart first', async ({ browser }) => {
  test.setTimeout(120000);
  h.config.fallback = { enabled: true, timeoutMs: 60000 };
  const c = await call(browser, { blockIce: true });
  await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 50000 });
  const ce = await e2eOf(c.caller), cl = await e2eOf(c.callee);
  // Chrome reports the failure on connectionState ('failed') while iceConnectionState reads 'disconnected'
  const failedAt = Math.min(...[ce, cl].map((p) => ([...p.ice, ...p.conn].find((x) => x.s === 'failed') || { t: Infinity }).t));
  const switchAt = Math.min(...[ce, cl].map((p) => p.badge.find((b) => b.text.includes('direct-channel')).t));
  expect(Number.isFinite(failedAt)).toBe(true);
  // right after 'failed' -- well before the 60 s limit, and no 20 s restart grace in between
  expect(switchAt - failedAt).toBeLessThan(2000);
  const m = await expectMediaAndChat(c, 'failed');
  const iceStart = Math.min(...[ce, cl].map((p) => (p.ice[0] || { t: p.t0 }).t));
  metrics.fallbackOnIceFailed = { iceFailedAfterIceStartMs: failedAt - iceStart, switchAfterIceStartMs: switchAt - iceStart, ...m };
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('ICE blocked, no account: no automatic switch, also not via the late post-restart path', async ({ browser }) => {
  test.setTimeout(120000);
  h.config.fallback = { enabled: false, timeoutMs: 4000 };
  const c = await call(browser, { blockIce: true });
  // the old path runs to its end: ICE failed (~16 s) -> restart -> failed again (~33 s) ->
  // instead of switching, the call ends with a pointer to the manual switch
  await expect(c.caller.page.locator('.chat-msg.system', { hasText: 'Please sign in' })).toBeVisible({ timeout: 70000 });
  for (const p of [c.caller, c.callee]) {
    const badges = await p.page.evaluate(() => window.__e2e.badge.map((b) => b.text)).catch(() => []);
    expect(badges.some((t) => t.includes('direct-channel'))).toBe(false);
  }
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// The switch acquires camera and microphone anew. While that takes long (or never ends), hanging up has to work.
test('hanging up in the middle of the switch to the direct channel ends the call on both sides', async ({ browser }) => {
  test.setTimeout(90000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const c = await call(browser, { blockIce: true });
  await c.caller.page.waitForFunction(() => document.getElementById('local-video').srcObject);
  await c.caller.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
  await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 20000 });
  await c.caller.page.evaluate(() => document.getElementById('btn-hangup').click());
  for (const p of [c.caller, c.callee]) await expect(p.page).not.toHaveURL(/grant=/, { timeout: 15000 });
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// call-health.js: the Android app copies these lines into the device's log.
test('a running call reports its sound figures on the console', async ({ browser }) => {
  test.setTimeout(90000);
  h.config.fallback = { enabled: true, timeoutMs: 10000 };
  const c = await call(browser, { blockIce: false });
  const lines = [];
  c.caller.page.on('console', (m) => { const at = m.text().indexOf('call-health {'); if (at >= 0) lines.push(JSON.parse(m.text().slice(at + 12))); });
  await expect.poll(() => lines.length, { timeout: 40000 }).toBeGreaterThan(1);
  const last = lines.at(-1);
  expect(last.track).toBe('live');
  for (const k of ['mic', 'sent', 'got']) expect(last[k], k).toBeGreaterThan(0);
  console.log(JSON.stringify(last));
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// A hole in the sender's video (starved/throttled sender, sparse low-light frames) used to freeze the remote video for the
// rest of the call: the audio clock ran on, no further video frame was ever decoded. Video has to resume by itself.
test('direct channel: remote video resumes after a 600 ms hole in the sender\'s video', async ({ browser }) => {
  test.setTimeout(120000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const c = await call(browser, { blockIce: true, holeMs: 600 });
  await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 20000 });
  await expect(c.callee.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 10000 });
  const holeAt = async (p) => p.page.evaluate(() => window.__e2e.holeAt || 0);
  await expect.poll(async () => Math.min(await holeAt(c.caller), await holeAt(c.callee)), { timeout: 15000 }).toBeGreaterThan(0);
  const holeEnd = Math.max(await holeAt(c.caller), await holeAt(c.callee)) + 600;
  // colour switches the receivers see AFTER the hole ended, both directions
  for (const [sender, receiver, dir] of [[c.caller, c.callee, 'caller->callee'], [c.callee, c.caller, 'callee->caller']]) {
    try {
      await expect.poll(async () => (await e2eOf(receiver)).seen.filter((s) => s.t > holeEnd + 1000).length, { timeout: 20000 }).toBeGreaterThanOrEqual(4);
    } catch (e) {
      console.log(`video ${dir} frozen after the hole:`, JSON.stringify(await videoState(receiver)));
      throw e;
    }
  }
  await expectMediaAndChat(c, 'hole');
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// ---- Broken calls: whatever happens, nobody is left on a dead screen

const leaves = (p, ms) => expect(p.page).not.toHaveURL(/grant=/, { timeout: ms });

test('broken: the other side is gone and the switch fails: the call ends by itself', async ({ browser }) => {
  test.setTimeout(110000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const c = await call(browser, { blockIce: true });
  await c.caller.page.waitForFunction(() => document.getElementById('local-video').srcObject);
  await c.callee.ctx.close();
  await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 20000 });
  await leaves(c.caller, 60000);
  await c.caller.ctx.close();
});

test('broken: hanging up works before the other side is there', async ({ browser }) => {
  const links = await h.newCall();
  const p = await openPeer(browser, links.caller, 'caller', false);
  await expect(p.page.locator('#call-screen')).toBeVisible();
  await p.page.evaluate(() => document.getElementById('btn-hangup').click());
  await leaves(p, 4000);
  await p.ctx.close();
});

test('broken: a used-up grant leads back to the start page, not to a call address without a call', async ({ browser }) => {
  const links = await h.newCall();
  const url = new URL(links.caller);
  url.searchParams.set('grant', url.searchParams.get('grant').replace(/^..../, (x) => (x === 'ffff' ? '0000' : 'ffff')));
  const p = await openPeer(browser, url.href, 'caller', false);
  await leaves(p, 20000);
  await p.ctx.close();
});

test('broken: without the signaling socket the call goes on, and hanging up still reaches the other side', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 10000 };
  const links = await h.newCall();
  const peers = await Promise.all(['callee', 'caller'].map(async (role) => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    await page.addInitScript(probe, { tone: TONE[role], blockIce: false, holeAfterSwitchMs: 0 });
    await page.addInitScript(() => {
      window.sockets = [];
      window.WebSocket = class extends WebSocket { constructor(...a) { super(...a); window.sockets.push(this); } };
    });
    await page.goto(links[role]);
    return { ctx, page };
  }));
  const [callee, caller] = peers;
  for (const p of peers) await p.page.waitForFunction(() => document.getElementById('remote-video').currentTime > 1, null, { timeout: 20000 });
  await caller.page.waitForTimeout(500);
  await caller.page.evaluate(() => window.sockets.forEach((s) => s.close()));
  await caller.page.waitForTimeout(3000);
  for (const p of peers) expect(p.page.url()).toContain('grant=');
  await caller.page.evaluate(() => document.getElementById('btn-hangup').click());
  await Promise.all(peers.map((p) => leaves(p, 5000)));
  for (const p of peers) await p.ctx.close();
});

test('broken: whoever is muted stays muted after the switch to the direct channel', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const c = await call(browser, { blockIce: true });
  await c.caller.page.waitForFunction(() => document.getElementById('local-video').srcObject);
  const first = await c.caller.page.evaluate(() => { document.getElementById('btn-mic').click(); return document.getElementById('local-video').srcObject.id; });
  await c.caller.page.waitForFunction((id) => document.getElementById('status').dataset.status === 'in-call' && document.getElementById('local-video').srcObject.id !== id, first, { timeout: 30000 });
  expect(await c.caller.page.evaluate(() => [document.getElementById('btn-mic').dataset.off, document.getElementById('local-video').srcObject.getAudioTracks()[0].enabled])).toEqual(['1', false]);
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// Runs in the page: every WebSocket is kept in window.sockets, and window.silence() makes them swallow everything, as a
// network does that has forgotten the connection.
const watchSockets = () => {
  window.sockets = [];
  window.WebSocket = class extends WebSocket {
    constructor(...a) { super(...a); window.sockets.push(this); }
    addEventListener(type, fn, o) { super.addEventListener(type, type === 'message' ? (ev) => { if (!this.dead) fn(ev); } : fn, o); }
    send(data) { if (!this.dead) super.send(data); }
    close(...a) { if (!this.dead) super.close(...a); }
  };
  window.silence = () => window.sockets.forEach((s) => { s.dead = true; });
};
const onChannel = async (c, ms = 20000) => { for (const p of [c.caller, c.callee]) await expect(p.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: ms }); };
const stillSees = async (p, since, ms) => {
  try {
    await expect.poll(async () => (await e2eOf(p)).seen.filter((s) => s.t > since).length, { timeout: ms }).toBeGreaterThanOrEqual(4);
  } catch (e) { console.log('no picture:', JSON.stringify(await videoState(p))); throw e; }
};

test('broken: camera and microphone forbidden: the switch still works, and both sides are told', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 3000 };
  const c = await call(browser, { blockIce: true, init: { caller: () => {
    window.sent = [];
    window.familyApp = { postMessage: (m) => window.sent.push(JSON.parse(m)) };
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  } } });
  await onChannel(c);
  for (const p of [c.caller, c.callee]) await expect(p.page.locator('#status')).toHaveText('in-call', { timeout: 10000 });
  await expect(c.callee.page.locator('#remote-empty')).toHaveText('Camera and microphone are off on the other side.');
  const notice = c.caller.page.getByRole('alert').filter({ hasText: 'not allowed' });
  await expect(notice).toHaveCount(1);
  await notice.getByRole('button', { name: 'Allow' }).click();
  expect(await c.caller.page.evaluate(() => window.sent.some((m) => m.type === 'open-settings' && m.what === 'app'))).toBe(true);
  await stillSees(c.caller, Date.now(), 15000);
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

// The callee reads the offer only after its camera prompt.
test('a slow camera prompt does not use up the time of WebRTC', async ({ browser }) => {
  test.setTimeout(80000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const slow = () => { const get = navigator.mediaDevices.getUserMedia; let first = true; navigator.mediaDevices.getUserMedia = async () => { if (first) { first = false; await new Promise((r) => setTimeout(r, 12000)); } return get(); }; };
  const c = await call(browser, { blockIce: true, init: { callee: slow } });
  await c.caller.page.waitForTimeout(9000);
  await expect(c.caller.page.locator('#transport-badge')).toHaveText('webrtc');
  await onChannel(c);
  await expectMediaAndChat(c, 'slow');
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('an answer long after the switch does not reach the player', async ({ browser }) => {
  test.setTimeout(80000);
  h.config.fallback = { enabled: true, timeoutMs: 4000 };
  const slow = () => { const get = navigator.mediaDevices.getUserMedia; let first = true; navigator.mediaDevices.getUserMedia = async () => { if (first) { first = false; await new Promise((r) => setTimeout(r, 12000)); } return get(); }; };
  const hasty = () => { const later = window.setTimeout; window.setTimeout = (fn, ms, ...a) => later(fn, ms === 45000 ? 2000 : ms, ...a); };
  const c = await call(browser, { blockIce: true, init: { callee: slow, caller: hasty } });
  await expect(c.caller.page.locator('#transport-badge')).toContainText('direct-channel', { timeout: 6000 });
  await onChannel(c);
  await expectMediaAndChat(c, 'late');
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

for (const [what, spoil] of [
  ['a damaged chunk', () => { const add = SourceBuffer.prototype.appendBuffer; let n = 0; SourceBuffer.prototype.appendBuffer = function (b) { return add.call(this, ++n === 15 ? b.slice(0, b.length >> 1) : b); }; }],
  ['a full buffer', () => { const add = SourceBuffer.prototype.appendBuffer; let n = 0; SourceBuffer.prototype.appendBuffer = function (b) { if (++n === 15) throw new DOMException('full', 'QuotaExceededError'); return add.call(this, b); }; }],
]) {
  test(`direct channel: the picture comes back after ${what}`, async ({ browser }) => {
    test.setTimeout(80000);
    h.config.fallback = { enabled: true, timeoutMs: 3000 };
    const c = await call(browser, { blockIce: true, init: { callee: spoil } });
    await onChannel(c);
    await expect.poll(() => c.callee.page.evaluate(() => document.getElementById('log').textContent.includes('going on with the next cluster')), { timeout: 15000 }).toBe(true);
    await stillSees(c.callee, Date.now(), 20000);
    await expectMediaAndChat(c, 'resync');
    await c.caller.ctx.close(); await c.callee.ctx.close();
  });
}

test('direct channel: no switching of the camera, which would end picture and sound', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 3000 };
  const c = await call(browser, { blockIce: true, init: { caller: () => {
    navigator.mediaDevices.enumerateDevices = async () => [1, 2].map((n) => ({ kind: 'videoinput', deviceId: String(n) }));
  } } });
  await expect(c.caller.page.locator('#btn-switch-camera')).toBeVisible();
  await onChannel(c);
  await expect(c.caller.page.locator('#status')).toHaveText('in-call', { timeout: 10000 });
  await expect(c.caller.page.locator('#btn-switch-camera')).toBeHidden();
  await c.caller.page.evaluate(() => document.getElementById('btn-switch-camera').click());
  await stillSees(c.callee, Date.now() + 1000, 15000);
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('direct channel: a connection that dies without a word is replaced', async ({ browser }) => {
  test.setTimeout(95000);
  h.config.fallback = { enabled: true, timeoutMs: 3000 };
  const c = await call(browser, { blockIce: true, init: { caller: watchSockets } });
  await onChannel(c);
  await stillSees(c.callee, 0, 15000);
  await c.caller.page.evaluate(() => window.silence());
  await expect.poll(() => c.caller.page.evaluate(() => window.sockets.length), { timeout: 50000 }).toBeGreaterThan(1);
  const again = Date.now();
  for (const p of [c.caller, c.callee]) await stillSees(p, again + 1000, 30000);
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('the edge closes the first joins of a second call without a word', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 3000 };
  const c = await call(browser, { blockIce: true, init: { caller: () => {
    let n = 0;
    window.WebSocket = class extends WebSocket { constructor(...a) { super(...a); this.bad = ++n <= 4; } send(d) { if (this.bad) this.close(); else super.send(d); } };
  } } });
  await onChannel(c, 30000);
  await stillSees(c.callee, 0, 15000);
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('an ICE restart uses fresh TURN logins on both sides', async ({ browser }) => {
  test.setTimeout(60000);
  h.config.fallback = { enabled: true, timeoutMs: 60000 };
  const c = await call(browser, { blockIce: true });
  const { iceServers } = h.config;
  const login = (p) => p.page.evaluate(() => window.__e2e.pc.getConfiguration().iceServers.find((s) => s.username)?.username);
  for (const p of [c.caller, c.callee]) await expect.poll(() => p.page.evaluate(() => !!window.__e2e.pc?.remoteDescription), { timeout: 15000 }).toBe(true);
  h.config.iceServers = iceServers.map((s) => (s.username ? { ...s, username: 'fresh' } : s));
  try {
    // the watchdog leaves restarts to the established call, so make this one look like it
    await c.caller.page.evaluate(async () => {
      const { pc } = window.__e2e;
      let ice = 'connected', all = 'connected';
      Object.defineProperty(pc, 'iceConnectionState', { configurable: true, get: () => ice });
      Object.defineProperty(pc, 'connectionState', { configurable: true, get: () => all });
      pc.dispatchEvent(new Event('iceconnectionstatechange'));
      all = 'failed';
      pc.dispatchEvent(new Event('connectionstatechange'));
    });
    for (const p of [c.caller, c.callee]) await expect.poll(() => login(p), { timeout: 10000 }).toBe('fresh');
  } finally { h.config.iceServers = iceServers; }
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

test('a connected WebRTC call survives an ICE restart', async ({ browser }) => {
  const c = await call(browser, { blockIce: false });
  const connected = async (p) => (await e2eOf(p)).conn.filter((x) => x.s === 'connected').length;
  await expect.poll(() => connected(c.caller), { timeout: 20000 }).toBeGreaterThan(0);
  const before = await c.caller.page.evaluate(() => window.__e2e.pc.localDescription.sdp.match(/a=ice-ufrag:(\S+)/)[1]);
  await c.caller.page.evaluate(() => { // only looks failed, the restart is real
    const { pc } = window.__e2e;
    Object.defineProperty(pc, 'connectionState', { configurable: true, get: () => 'failed' });
    pc.dispatchEvent(new Event('connectionstatechange'));
    delete pc.connectionState;
  });
  await expect.poll(() => c.caller.page.evaluate((old) => {
    const { pc } = window.__e2e;
    return pc.signalingState === 'stable' && pc.connectionState === 'connected' && !pc.currentLocalDescription.sdp.includes(`a=ice-ufrag:${old}`);
  }, before), { timeout: 15000 }).toBe(true);
  await expectMediaAndChat(c, 'restart');
  await expect(c.caller.page.locator('#transport-badge')).toHaveText('webrtc');
  await c.caller.ctx.close(); await c.callee.ctx.close();
});

for (const blockIce of [false, true]) {
  test(`the calling screen stays until the other side can be seen and heard${blockIce ? ', also by the direct channel' : ''}`, async ({ browser }) => {
    test.setTimeout(120000);
    const withNames = () => {
      sessionStorage.setItem('ct-webconference-call-emails', JSON.stringify({ myEmail: 'ich@example.org', peerEmail: 'oma@example.org' }));
      window.steps = [];
      new MutationObserver(() => {
        const stage = document.getElementById('kid-stage'), video = document.getElementById('remote-video');
        const step = stage?.querySelector('.call-step')?.dataset.step;
        if (step && window.steps.at(-1) !== step) window.steps.push(step);
        if (stage && !stage.hidden) window.shown = true;
        else if (window.shown && !window.atTheEnd) window.atTheEnd = { width: video.videoWidth, ready: video.readyState };
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'data-step'] });
    };
    const c = await call(browser, { blockIce, init: { caller: withNames, callee: withNames } });
    for (const p of [c.caller, c.callee]) {
      await expect.poll(() => p.page.evaluate(() => window.atTheEnd), { timeout: 60000 }).toBeTruthy();
      const { steps, atTheEnd } = await p.page.evaluate(() => ({ steps: window.steps, atTheEnd: window.atTheEnd }));
      console.log(JSON.stringify(steps));
      expect(atTheEnd.width).toBeGreaterThan(0);
      expect(atTheEnd.ready).toBeGreaterThanOrEqual(2);
      await expect(p.page.locator('#call-screen')).toBeVisible();
    }
    for (const p of [c.caller, c.callee]) await p.ctx.close();
  });
}
