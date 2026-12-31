// E2E: answering on the Android family app's own call screen while the web client is still loading or signed out, and signing the app in.
// The real client and a real bridge process; the app itself (window.familyApp), the login gate, the control plane and
// the WASM key functions are stand-ins, so this needs neither ./build-wasm.sh nor the grant CLI.
//   npx playwright test family-app
import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from '../helpers/with-bridge.mjs';

test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const OMA = 'oma@x.com';
const MAMA = 'mama@x.com';
const HEX = (c, n = 64) => c.repeat(n);
const WASM_STUB = `
export default async function init() {}
const key = (c) => ({ public_hex: c.repeat(64), private_hex: c.repeat(64) });
export const generate_holder_identity = () => key('b');
export const generate_noise_identity = () => key('c');
export const holderSign = () => new Uint8Array(64);
`;

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://localhost:${server.address().port}`)));

async function withFamilyApp(page, fn, { native = true } = {}) {
  const state = { signedIn: true, answer: null, sent: [], logins: 0 };
  const controlPlane = http.createServer((req, res) => { req.resume(); res.end('{}'); });
  const cpUrl = await listen(controlPlane);
  const env = {
    CT_VIDEO_CALL_GRANT_BIN: path.join(ROOT, 'test', 'helpers', 'stub-grant-bin.js'),
    CT_AGENT_CP_URL: cpUrl, CT_OIDC_TOKEN: 'x',
    WEBCONFERENCE_DEVICE_PASSES_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pass-')), 'passes.json'),
  };
  await withBridge(env, async (bridge) => {
    const post = async (route, body, as) => (await fetch(bridge + route, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(as && { 'x-gate-email': as }) }, body: JSON.stringify(body),
    })).json();
    const site = http.createServer(async (req, res) => {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname.startsWith('/api/')) {
        if (!state.signedIn) return res.writeHead(302, { location: 'https://bunsenbrenner.org/gate/start' }).end();
        let body = '';
        for await (const c of req) body += c;
        const r = await fetch(bridge + req.url, {
          method: req.method, headers: { 'content-type': 'application/json', 'x-gate-email': OMA }, body: body || undefined,
          redirect: 'manual',
        });
        if (r.status === 302) return res.writeHead(302, { location: r.headers.get('location') }).end();
        return res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
      }
      if (pathname === '/pkg/ct_agent_wasm.js') return res.writeHead(200, { 'content-type': MIME['.js'] }).end(WASM_STUB);
      fs.readFile(path.join(ROOT, pathname === '/' ? 'index.html' : pathname), (err, data) => {
        if (err) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': MIME[path.extname(pathname) || '.html'] || 'application/octet-stream' }).end(data);
      });
    });
    const url = await listen(site);
    await page.route('https://bunsenbrenner.org/gate/start**', (route) => {
      state.logins++;
      state.signedIn = true;
      return route.fulfill({ contentType: 'text/html', body: `<script>location.href = ${JSON.stringify(url)}</script>` });
    });
    await page.exposeFunction('toNative', (text) => {
      const msg = JSON.parse(text);
      state.sent.push(msg);
      if (msg.type !== 'hello') return [];
      return [{ type: 'device', token: 'device-token-of-grandma-0001', key: 'x' }, ...(state.answer ? [{ type: 'accept', channel: state.answer }] : [])];
    });
    if (native) await page.addInitScript(() => {
      window.familyApp = {
        async postMessage(text) {
          for (const m of await window.toNative(text)) this.onmessage({ data: JSON.stringify(m) });
        },
      };
    });
    page.on('pageerror', (e) => console.log('page error:', e.message));
    try {
      await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
      await fn({
        state, url, post,
        // what a woken phone needs in the directory, normally its push registration
        ring: async () => {
          await post('/api/register', { email: OMA, holderPub: HEX('b'), noisePub: HEX('c') }, OMA);
          const { channel, status } = await post('/api/call', { fromEmail: MAMA, toEmail: OMA }, MAMA);
          expect(status).toBe('ringing');
          await post('/api/attest', { channel, role: 'caller', holderPub: HEX('a'), noisePub: HEX('a'), attestation: HEX('0', 128) }, MAMA);
          return channel;
        },
      });
    } finally {
      site.close(); site.closeAllConnections();
      controlPlane.close(); controlPlane.closeAllConnections();
    }
  });
}

async function setUpDevice(page, url) {
  await page.goto(url);
  await page.getByText('Start fresh on this device').click();
  await expect(page.locator('#messenger-shell')).toBeVisible();
}
const joinedAsCallee = (page) => page.waitForURL(/grant=.*role=callee/, { timeout: 15000 });

test('answered before the page was loaded: it joins without another tap', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url, ring }) => {
    await setUpDevice(page, url);
    await page.goto('about:blank');
    state.answer = await ring();
    await page.goto(url);
    await joinedAsCallee(page);
  });
});

test('answered on a locked device: it asks for a login instead of connecting forever', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url, ring }) => {
    await setUpDevice(page, url);
    state.answer = await ring();
    state.signedIn = false;
    state.sent.length = 0;
    await page.evaluate((channel) => window.familyApp.onmessage({ data: JSON.stringify({ type: 'accept', channel }) }), state.answer);
    await expect(page.locator('#id-gate-login-btn')).toBeVisible();
    expect(state.sent.some((m) => m.type === 'call-gone')).toBe(true);
    expect(state.logins).toBe(0); // only the person starts a login, it opens another app
    await page.locator('#id-gate-login-btn').click();
    await expect.poll(() => state.logins).toBe(1); // the address the Android app recognises (Origins.isLogin)
  });
});

test('signing in: the browser shows the account and hands the app a code', async ({ page }) => {
  await withFamilyApp(page, async ({ url, post }) => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    await page.goto(`${url}/api/device/app-login?c=${challenge}`);
    await expect(page.locator('#who')).toHaveText(OMA);
    const response = page.waitForResponse('**/api/device/handover');
    await page.locator('#confirm').click();
    const { code } = await (await response).json();
    expect(await post('/api/device/redeem', { code, verifier })).toEqual({ ok: true });
    await expect(page.locator('#note')).toBeHidden();
  });
});

test('signing out in the app ends on the login page, not on the portal', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url }) => {
    await setUpDevice(page, url);
    await page.evaluate(() => document.getElementById('logout-link').click());
    await expect.poll(() => state.sent.some((m) => m.type === 'signed-out')).toBe(true);
    await page.waitForLoadState();
    expect(new URL(page.url()).origin).toBe(url);
  });
});

test('not answered: the card waits for a tap, and declining in the app closes it', async ({ page }) => {
  await withFamilyApp(page, async ({ url, ring }) => {
    await setUpDevice(page, url);
    const channel = await ring();
    await expect(page.locator('#incoming-card')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(page.url()).not.toContain('grant=');
    await page.evaluate((c) => window.familyApp.onmessage({ data: JSON.stringify({ type: 'dismiss', channel: c }) }), channel);
    await expect(page.locator('#incoming-card')).toBeHidden();
  });
});

test('the caller hung up before the page was there: the app is told', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url, ring, post }) => {
    await setUpDevice(page, url);
    await page.goto('about:blank');
    state.answer = await ring();
    await post('/api/cancel', { channel: state.answer }, MAMA);
    await page.goto(url);
    await expect.poll(() => state.sent.some((m) => m.type === 'call-gone')).toBe(true);
    expect(state.sent.some((m) => m.type === 'contacts')).toBe(true);
  });
});

// ---- Moving around like in any messenger

const row = (page, email) => page.locator(`#contacts-list li[data-email="${email}"]`);
const shell = (page) => page.locator('#messenger-shell');
async function addContact(page, email) {
  await page.fill('#msg-search', email);
  await page.press('#msg-search', 'Enter');
  await expect(shell(page)).toHaveAttribute('data-conversation-open', '1');
}
async function hold(page, locator, ms = 700) {
  const box = await locator.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touchPoints = [{ x: box.x + 60, y: box.y + box.height / 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function swipe(page, from, to) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: 500 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to, y: 505 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 393, height: 780 }, hasTouch: true, isMobile: true, actionTimeout: 5000 });

  for (const native of [true, false]) {
    test(`back closes one thing after the other (${native ? 'app' : 'browser'})`, async ({ page }) => {
      await withFamilyApp(page, async ({ url, state }) => {
        await setUpDevice(page, url);
        const layers = () => state.sent.filter((m) => m.type === 'layers').at(-1)?.open ?? false;
        const back = async () => {
          if (!native) return page.goBack({ waitUntil: 'commit' });
          await expect.poll(layers).toBe(true); // otherwise the app would go to the background
          return page.evaluate(() => window.familyApp.onmessage({ data: '{"type":"back"}' }));
        };
        await addContact(page, MAMA);
        await back();
        await expect(shell(page)).toHaveAttribute('data-conversation-open', '0');

        await page.click('#msg-menu-toggle');
        await expect(page.locator('#msg-menu')).toBeVisible();
        await back();
        await expect(page.locator('#msg-menu')).toBeHidden();

        await swipe(page, 300, 60);
        await expect(page.locator('#requests-list')).toBeVisible();
        await back();
        await expect(page.locator('#contacts-list')).toBeVisible();

        // a dialog on top of an open chat: first the dialog, then the chat
        await row(page, MAMA).click();
        await page.click('#conv-title');
        await page.getByRole('button', { name: 'Remove contact' }).click();
        await expect(page.locator('#confirm-overlay')).toBeVisible();
        await back();
        await expect(page.locator('#confirm-overlay')).toBeHidden();
        await expect(shell(page)).toHaveAttribute('data-conversation-open', '1');
        await back();
        await expect(shell(page)).toHaveAttribute('data-conversation-open', '0');
        await expect(row(page, MAMA)).toBeVisible();

        if (native) await expect.poll(layers).toBe(false);
        else {
          expect(new URL(page.url()).origin).toBe(new URL(url).origin);
          expect(await page.evaluate(() => history.state)).toBeNull(); // the next gesture leaves the page
        }
      }, { native });
    });
  }

  test('closing with the arrow leaves no dead back gesture behind, also after a reload', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await addContact(page, MAMA);
      await page.click('#msg-back-btn');
      await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
      await row(page, MAMA).click();
      await expect.poll(() => page.evaluate(() => !!history.state)).toBe(true);
      await page.reload();
      await expect(shell(page)).toBeVisible();
      await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
      await row(page, MAMA).click();
      await page.goBack({ waitUntil: 'commit' });
      await expect(shell(page)).toHaveAttribute('data-conversation-open', '0');
    }, { native: false });
  });

  test('holding a contact offers its actions and does not open the chat', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await addContact(page, MAMA);
      await page.click('#msg-back-btn');
      await hold(page, row(page, MAMA));
      await expect(page.locator('#action-sheet')).toBeVisible();
      await expect(shell(page)).toHaveAttribute('data-conversation-open', '0');
      page.once('dialog', (d) => d.accept('Mama'));
      await page.getByRole('button', { name: 'Rename' }).click();
      await expect(row(page, MAMA).locator('.msg-row-name')).toHaveText('Mama');

      await hold(page, row(page, MAMA), 100); // a tap opens it
      await expect(shell(page)).toHaveAttribute('data-conversation-open', '1');
      await page.click('#conv-title');
      await page.getByRole('button', { name: 'Block' }).click();
      await page.click('#confirm-overlay-ok');
      await expect(row(page, MAMA)).toHaveCount(0);
      await expect(shell(page)).toHaveAttribute('data-conversation-open', '0');
    });
  });

  test('the list has the latest chat on top and can be searched', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      for (const email of [MAMA, 'papa@x.com']) { await addContact(page, email); await page.click('#msg-back-btn'); }
      await row(page, 'papa@x.com').click();
      await page.fill('#msg-compose-input', 'Hallo');
      await page.press('#msg-compose-input', 'Enter');
      await expect(page.locator('#conv-messages .chat-msg')).toContainText('Hallo');
      await expect(page.locator('.msg-day')).toHaveText('Today');
      await page.click('#msg-back-btn');
      await expect(page.locator('#contacts-list li[data-email]').first()).toHaveAttribute('data-email', 'papa@x.com');
      await page.fill('#msg-search', 'mam');
      await expect(row(page, 'papa@x.com')).toBeHidden();
      await expect(row(page, MAMA)).toBeVisible();
    });
  });
});
