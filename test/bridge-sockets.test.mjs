// node --test test/*.test.mjs -- several open pages of one account (/api/ws): who is told what, and what the log says.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from './helpers/with-bridge.mjs';

const OMA = 'oma@x.com', MAMA = 'mama@x.com';
const ENV = { CT_VIDEO_CALL_GRANT_BIN: path.join(ROOT, 'test', 'helpers', 'stub-grant-bin.js') };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what) {
  for (let i = 0; i < 100; i++) if (await check()) return; else await pause(20);
  assert.fail(`did not happen within 2s: ${what}`);
}

// -> { socket, got: the messages so far, closed }
async function open(base, email, headers = {}) {
  const page = { got: [], closed: false };
  page.socket = await new Promise((resolve, reject) => http.get(`${base}/api/ws?email=${email}`, {
    headers: { 'x-gate-email': email, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==', ...headers },
  }).on('upgrade', (_, socket) => resolve(socket)).on('error', reject));
  let buf = Buffer.alloc(0);
  page.socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const at = buf[1] === 126 ? 4 : 2;
      if (buf.length < at) return;
      const end = at + (at === 4 ? buf.readUInt16BE(2) : buf[1]);
      if (buf.length < end) return;
      page.got.push(JSON.parse(buf.subarray(at, end)));
      buf = buf.subarray(end);
    }
  }).on('close', () => { page.closed = true; }).on('error', () => {});
  return page;
}
async function post(base, route, body, as, headers = {}) {
  const resp = await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-gate-email': as, ...headers }, body: JSON.stringify(body) });
  return { headers: resp.headers, body: await resp.json() };
}
const register = (base, email, letter) => post(base, '/api/register', { email, holderPub: letter.repeat(64), noisePub: letter.repeat(64) }, email);
const call = async (base, kind) => (await post(base, '/api/call', { fromEmail: MAMA, toEmail: OMA, kind }, MAMA)).body;
const online = async (base, email) => (await (await fetch(`${base}/api/presence?email=${email}`)).json()).online;
const types = (page) => page.got.map((m) => m.type);

test('a call and its end reach every page, a silent delivery only the newest; closing one leaves the other', async () => {
  const log = {};
  await withBridge(ENV, async (base) => {
    await register(base, MAMA, 'a');
    await register(base, OMA, 'b');
    const old = await open(base, OMA), fresh = await open(base, OMA);
    await call(base, 'chat-delivery');
    await until(() => fresh.got.length, 'the delivery on the newest');
    assert.equal(fresh.got.shift().kind, 'chat-delivery');
    await pause(50);
    assert.equal(old.got.length, 0);

    const { channel } = await call(base);
    await until(() => old.got.length && fresh.got.length, 'the call on both');
    await post(base, '/api/cancel', { channel }, MAMA);
    await until(() => old.got.length === 3 && fresh.got.length === 3, 'the end on both');
    for (const page of [old, fresh]) assert.deepEqual(types(page), ['incoming', 'cancelled', 'missed']);

    fresh.socket.destroy();
    await pause(100);
    await call(base);
    await until(() => old.got.length === 4, 'a call on the one that is left');
    assert.equal(old.closed, false);

    // refused connections name nobody either
    await assert.rejects(open(base, OMA, { 'x-gate-email': MAMA }));
    await assert.rejects(open(base, OMA, { 'sec-websocket-key': '' }));
  }, { log });
  assert.match(log.text, /upgrade rejected -- identityAllowed/);
  assert.match(log.text, /upgrade rejected -- pathname/);
  assert.doesNotMatch(log.text, /x\.com/);
});

test('an account is online as long as one of its pages is open, without any heartbeat', async () => {
  await withBridge(ENV, async (base) => {
    const first = await open(base, OMA), second = await open(base, OMA);
    second.socket.destroy();
    await pause(100);
    assert.equal(await online(base, OMA), true);
    first.socket.destroy();
    await until(async () => !(await online(base, OMA)), 'offline');
  });
});

test('locking a device closes its older connection too, and no other', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-sockets-'));
  await withBridge({ ...ENV, WEBCONFERENCE_DEVICE_PASSES_FILE: path.join(dir, 'passes.json') }, async (base) => {
    const verifier = 'v'.repeat(43);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const { body: { code } } = await post(base, '/api/device/handover', { challenge }, OMA);
    const cookie = (await post(base, '/api/device/redeem', { code, verifier }, OMA)).headers.get('set-cookie').split(';')[0];
    const lost = [await open(base, OMA, { cookie }), await open(base, OMA, { cookie })];
    const browser = await open(base, OMA);
    const { devices } = await (await fetch(`${base}/api/device/list`, { headers: { 'x-gate-email': OMA } })).json();
    await post(base, '/api/device/revoke', { id: devices[0].id }, OMA);
    await until(() => lost.every((p) => p.closed), 'both closed');
    assert.equal(browser.closed, false);
  });
});

test('no more than ten connections per account, the oldest goes', async () => {
  await withBridge(ENV, async (base) => {
    const pages = [];
    for (let i = 0; i < 11; i++) pages.push(await open(base, OMA));
    await until(() => pages[0].closed, 'the oldest closed');
    assert.deepEqual(pages.slice(1).filter((p) => p.closed), []);
  });
});
