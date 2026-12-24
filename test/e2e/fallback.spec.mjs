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
  await h?.close();
  const out = process.env.E2E_METRICS_FILE || path.join('test-results', 'fallback-metrics.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(metrics, null, 2));
});

async function openPeer(browser, url, role, blockIce, holeMs = 0) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (process.env.E2E_VERBOSE) console.log(`[${role}] ${m.text()}`); });
  await page.addInitScript(probe, { tone: TONE[role], blockIce, holeAfterSwitchMs: holeMs });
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

async function call(browser, { blockIce, holeMs = 0 }) {
  const links = await h.newCall();
  const [callee, caller] = await Promise.all([
    openPeer(browser, links.callee, 'callee', blockIce, holeMs),
    openPeer(browser, links.caller, 'caller', blockIce, holeMs),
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
    await expect(c.caller.page.locator('.chat-msg.system', { hasText: /direct channel/i }).first()).toBeVisible();
    const m = await expectMediaAndChat(c, `fallback${timeoutMs}`);
    metrics[`fallback${timeoutMs}`] = { switchAfterIceStartMs: sinceIce, switchAfterPageLoadMs: switchAt - c.t0, ...m };
    await c.caller.ctx.close(); await c.callee.ctx.close();
  });
}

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
  await expect(c.caller.page.locator('.chat-msg.system', { hasText: 'needs a signed-in account' })).toBeVisible({ timeout: 70000 });
  for (const p of [c.caller, c.callee]) {
    const badges = await p.page.evaluate(() => window.__e2e.badge.map((b) => b.text)).catch(() => []);
    expect(badges.some((t) => t.includes('direct-channel'))).toBe(false);
  }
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
