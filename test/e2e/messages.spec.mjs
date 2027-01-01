// E2E: message numbers and the mailbox's edges, with real clients, a real bridge process and the real encryption.
//   npx playwright test messages
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from '../helpers/with-bridge.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const KID = 'kind@x.com', PAPA = 'papa@x.com';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

const stuck = new Set(); // paths whose next answer begins and never ends

// fn gets open(email, contacts, init): a new device of this account, signed in, on the start page.
async function world(browser, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-msg-'));
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: dir, CT_AGENT_CP_URL: 'http://127.0.0.1:1', CT_OIDC_TOKEN: 'x' }, async (bridge) => {
    const sites = [], contexts = [];
    const open = async (email, contacts, init = () => {}) => {
      const site = http.createServer(async (req, res) => {
        const { pathname } = new URL(req.url, 'http://x');
        if (stuck.delete(pathname)) return res.writeHead(200, { 'content-type': 'application/json' }).write('{');
        if (pathname.startsWith('/api/')) {
          const parts = [];
          for await (const c of req) parts.push(c);
          const r = await fetch(bridge + req.url, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json', 'x-gate-email': email }, body: parts.length ? Buffer.concat(parts) : undefined });
          return res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }).end(Buffer.from(await r.arrayBuffer()));
        }
        fs.readFile(path.join(ROOT, pathname === '/' ? 'index.html' : pathname), (err, data) => {
          if (err) return res.writeHead(404).end();
          res.writeHead(200, { 'content-type': MIME[path.extname(pathname) || '.html'] || 'application/octet-stream' }).end(data);
        });
      });
      await new Promise((r) => site.listen(0, '127.0.0.1', r));
      sites.push(site);
      const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
      contexts.push(context);
      const page = await context.newPage();
      await page.addInitScript(init);
      await page.goto(`http://localhost:${site.address().port}`);
      await page.getByText('Start fresh on this device').click();
      await expect(page.locator('#messenger-shell')).toBeVisible();
      await page.evaluate(({ email, contacts }) => {
        const entries = Object.fromEntries(contacts.map((c) => [c, { present: true, ts: 1 }]));
        localStorage.setItem(`ct-webconference-contacts:${email}`, JSON.stringify({ entries }));
      }, { email, contacts });
      await page.reload();
      await expect(page.locator('#messenger-shell')).toBeVisible();
      return page;
    };
    try { await fn(open); } finally {
      await Promise.all(contexts.map((c) => c.close()));
      sites.forEach((s) => { s.close(); s.closeAllConnections(); });
    }
  });
}
const me = async (page, email) => page.evaluateHandle(async (e) => { const m = await import('./identity.js'); return m.loadStoredIdentity(m.storageKeyFor(e)); }, email);
const send = async (page, from, to, text) => page.evaluate(async ([id, to, text]) => (await import('./chat-glue.js')).sendMessage(id, to, { text }), [await me(page, from), to, text]);
const pickUp = async (page, email) => page.evaluate(async (id) => (await import('./chat-glue.js')).pickUpMail(id), await me(page, email));
const history = (page, peer) => page.evaluate(async (peer) => (await (await import('./chat-glue.js')).dialerChatStore.history(peer)).map((m) => ({ text: m.text, from: m.from, seq: m.seq })), peer);
const texts = async (page, peer) => (await history(page, peer)).map((m) => m.text);

test('two devices of one account write at the same time: both messages arrive', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]);
    const phone = await open(PAPA, [KID]), computer = await open(PAPA, [KID]);
    expect(await send(phone, PAPA, KID, 'Bin im Stau')).toBe(true);
    expect(await send(computer, PAPA, KID, 'Oma holt dich ab')).toBe(true);
    await pickUp(kid, KID);
    expect((await texts(kid, PAPA)).sort()).toEqual(['Bin im Stau', 'Oma holt dich ab']);
    // and the answer sorts behind both
    await send(kid, KID, PAPA, 'Gut');
    expect((await texts(kid, PAPA)).at(-1)).toBe('Gut');
  });
});

test('a huge message number does not silence whoever gets it, and an already silenced client recovers', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
    const raw = async (seq, text) => papa.evaluate(async ([id, to, seq, text]) => (await import('./mailbox.js')).sendMail(id, to, { seq, text }), [await me(papa, PAPA), KID, seq, text]);
    await raw(Number.MAX_SAFE_INTEGER, 'too large');
    await raw(2 ** 52, 'far ahead');
    await pickUp(kid, KID);
    expect(await texts(kid, PAPA)).toEqual(['far ahead']);
    expect(await kid.evaluate(() => document.getElementById('log').textContent)).toContain('mailbox: dropped an item');
    await kid.reload();
    await expect(kid.locator('#messenger-shell')).toBeVisible();
    await send(kid, KID, PAPA, 'hallo');
    await pickUp(papa, PAPA);
    expect(await texts(papa, KID)).toEqual(['hallo']);

    // what clients from before the limit have stored
    const stand = (await history(papa, KID))[0].seq;
    await papa.evaluate((e) => localStorage.setItem(`ct-webconference-lamport:${e}`, String(2 ** 53)), PAPA);
    await papa.reload();
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    await send(papa, PAPA, KID, 'wieder da');
    const mine = (await history(papa, KID)).at(-1);
    expect(mine.text).toBe('wieder da');
    expect(mine.seq).toBeGreaterThan(stand);
    expect(mine.seq).toBeLessThan(2 ** 40);
    await pickUp(kid, KID);
    expect(await texts(kid, PAPA)).toContain('wieder da');
  });
});

test('a part that timed out on a slow line is sent again', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
    let refused = 0;
    await papa.route('**/api/mailbox/part**', (r) => (refused++ ? r.continue() : r.fulfill({ status: 408, body: '' })));
    expect(await send(papa, PAPA, KID, 'langsam')).toBe(true);
    expect(refused).toBe(2);
    await pickUp(kid, KID);
    expect(await texts(kid, PAPA)).toEqual(['langsam']);
  });
});

// The time limits of requests follow the page's clock from here on.
async function withClock(page) {
  await page.addInitScript(() => {
    AbortSignal.timeout = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('too slow', 'TimeoutError')), ms); return c.signal; };
  });
  await page.clock.install();
  await page.reload();
  await expect(page.locator('#messenger-shell')).toBeVisible();
}
const hangOnce = (page, url) => new Promise((asked) => page.route(url, () => asked(), { times: 1 }));

for (const [what, half] of [['no answer', false], ['half an answer', true]]) {
  test(`the mailbox gives ${what}: the message comes all the same, without a reload`, async ({ browser }) => {
    await world(browser, async (open) => {
      const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
      await withClock(kid);
      await kid.waitForLoadState('networkidle');
      const asked = half ? kid.waitForResponse('**/api/mailbox/inbox**') : hangOnce(kid, '**/api/mailbox/inbox**');
      if (half) stuck.add('/api/mailbox/inbox');
      await send(papa, PAPA, KID, 'hallo');
      const look = () => kid.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await look();
      await asked;
      expect(await texts(kid, PAPA)).toEqual([]);
      await kid.clock.fastForward(46_000);
      await expect.poll(async () => { await kid.clock.fastForward(2000); await look(); return texts(kid, PAPA); }).toEqual(['hallo']);
    });
  });
}

test('a question for the keys that is never answered does not hold up the next message', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
    await withClock(papa);
    const asked = hangOnce(papa, '**/api/mailbox/keys**');
    const first = send(papa, PAPA, KID, 'eins');
    await asked;
    const second = send(papa, PAPA, KID, 'zwei');
    await papa.clock.fastForward(46_000);
    await expect.poll(async () => { await papa.clock.fastForward(2000); await pickUp(kid, KID); return texts(kid, PAPA); }).toEqual(['eins', 'zwei']);
    await Promise.all([first, second]);
  });
});

test('a film whose line hangs goes on where it stopped', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
    await withClock(papa);
    const parts = [];
    let hanging = 0;
    await papa.route('**/api/mailbox/part**', (r) => {
      const n = Number(new URL(r.request().url()).searchParams.get('n'));
      if (n === 2 && hanging < 4) { hanging++; return undefined; }
      parts.push(n);
      return r.continue();
    });
    let done = null;
    papa.evaluate(async ([id, to]) => (await import('./chat-glue.js')).sendMessage(id, to, { blob: new Blob([new Uint8Array(3 * 512 * 1024)], { type: 'video/mp4' }), name: 'Film.mp4' }), [await me(papa, PAPA), KID])
      .then((r) => { done = r; }, () => {});
    for (let i = 1; i <= 4; i++) {
      await expect.poll(async () => { if (hanging < i) await papa.clock.fastForward(2000); return hanging; }).toBe(i);
      await papa.clock.fastForward(301_000);
    }
    await expect.poll(() => done).toBe(false);
    await expect.poll(async () => { await papa.clock.fastForward(11_000); return parts; }).toEqual([0, 1, 2]);
    await expect.poll(async () => { await pickUp(kid, KID); return (await history(kid, PAPA)).length; }).toBe(1);
  });
});

test('half an answer from the bridge becomes an error, not a hang and not an empty answer', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, []);
    await withClock(papa);
    stuck.add('/api/presence');
    const begun = papa.waitForResponse('**/api/presence**');
    const answer = papa.evaluate(async () => (await import('./contacts.js')).api('/presence?email=x@x.com'));
    await begun;
    await papa.clock.fastForward(46_000);
    expect((await answer).error).toContain('network error');
    // an old WebView without AbortSignal.timeout
    const old = await papa.evaluate(async () => { AbortSignal.timeout = undefined; return (await import('./contacts.js')).api('/presence?email=x@x.com'); });
    expect(old).toEqual({ online: false });
  });
});

test('what arrives while a chat is being opened stands below its history, also if that cannot be read', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]), papa = await open(PAPA, [KID]);
    for (const text of ['alt 1', 'alt 2']) await send(papa, PAPA, KID, text);
    await pickUp(kid, KID);
    const shown = () => kid.locator('#conv-messages .chat-msg .text').allTextContents();
    const openSlowly = (fails) => kid.evaluate(async ([peer, fails]) => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const { openConversation } = await import('./messenger-ui.js');
      const read = store.history.bind(store);
      store.history = async (p) => {
        if (p !== peer) return read(p);
        delete store.history;
        const rows = await read(p);
        await new Promise((r) => { window.goOn = r; });
        if (fails) throw new Error('disk');
        return rows;
      };
      window.opened = openConversation(peer);
      while (!window.goOn) await new Promise((r) => setTimeout(r, 10));
    }, [PAPA, fails]);
    const finish = () => kid.evaluate(async () => { window.goOn(); window.goOn = null; await window.opened; });

    await openSlowly(false);
    await send(papa, PAPA, KID, 'neu');
    await pickUp(kid, KID);
    expect(await send(kid, KID, PAPA, 'meins')).toBe(true);
    await finish();
    expect(await shown()).toEqual(['alt 1', 'alt 2', 'neu', 'meins']);
    await expect(kid.locator('.chat-msg.me.pending')).toHaveCount(0); // it was delivered meanwhile

    await openSlowly(true);
    await send(papa, PAPA, KID, 'noch eins');
    await pickUp(kid, KID);
    await finish();
    expect(await shown()).toEqual(['noch eins']);
  });
});

test('in the app a picture of somebody unknown stays out of the gallery, and the person shows up under the requests', async ({ browser }) => {
  await world(browser, async (open) => {
    const oma = await open(KID, [], () => {
      window.sent = [];
      window.familyApp = { postMessage: (t) => {
        const m = JSON.parse(t);
        window.sent.push(m);
        if (m.type === 'hello') setTimeout(() => window.familyApp.onmessage({ data: JSON.stringify({ type: 'app', version: '0.6.4', save: true }) }));
      } };
    });
    const stranger = await open(PAPA, [KID]);
    await stranger.evaluate(async ([id, to]) => (await import('./chat-glue.js')).sendMessage(id, to, { blob: new Blob([new Uint8Array(50)], { type: 'image/png' }), name: 'x.png' }), [await me(stranger, PAPA), KID]);
    await pickUp(oma, KID);
    expect(await history(oma, PAPA)).toHaveLength(1);
    await expect(oma.locator('#requests-list li', { hasText: PAPA })).toHaveCount(1);
    await oma.waitForTimeout(500);
    expect(await oma.evaluate(() => window.sent.filter((m) => m.type === 'save').length)).toBe(0);
  });
});
