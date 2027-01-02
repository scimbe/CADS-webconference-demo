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

test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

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
  await withBridge(env, async (first) => {
    let bridge = first;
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
        }).catch((e) => { if (state.over) return null; throw e; }); // the page still asks while the bridge is being stopped
        if (!r) return res.destroy();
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
        // A bridge that has just started knows nobody.
        restarted: (then) => withBridge(env, async (second) => {
          bridge = second;
          try { await then(); } finally { bridge = first; }
        }),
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
      state.over = true;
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
    await page.click('#confirm-overlay-ok');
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

// ---- Missed calls, updates, reports

const message = (page, m) => page.evaluate((x) => window.familyApp.onmessage({ data: JSON.stringify(x) }), m);

test('a missed call is marked until somebody opens the chat, also if the app tells it again', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url, ring, post }) => {
    await setUpDevice(page, url);
    await addContact(page, MAMA);
    await page.evaluate(() => document.getElementById('msg-back-btn').click());
    const channel = await ring();
    await expect(page.locator('#incoming-card')).toBeVisible();
    await post('/api/cancel', { channel }, MAMA);
    await expect(page.locator('#incoming-card')).toBeHidden();
    // this stand-in has no socket: the app passes the news on
    const at = Date.now();
    await message(page, { type: 'missed', calls: [{ from: MAMA, at }, { from: 'fremd@x.com', at }] });
    await expect(row(page, MAMA).locator('.msg-row-missed')).toContainText('Missed call');
    await page.reload();
    await expect(row(page, MAMA).locator('.msg-row-missed')).toBeVisible();
    await row(page, MAMA).click();
    await expect.poll(() => state.sent.some((m) => m.type === 'missed-seen' && m.from === MAMA)).toBe(true);
    await message(page, { type: 'missed', calls: [{ from: MAMA, at }] });
    await expect(row(page, MAMA).locator('.msg-row-missed')).toHaveCount(0);

    const calls = page.waitForRequest('**/api/call');
    await message(page, { type: 'open', what: 'callback', from: MAMA });
    expect((await calls).postDataJSON().toEmail).toBe(MAMA);
  });
});

test('the menu shows the version and looks for an update', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url }) => {
    await setUpDevice(page, url);
    await message(page, { type: 'app', version: '0.6.3', save: true, notify: true });
    await page.click('#msg-menu-toggle');
    await expect(page.locator('#app-version')).toHaveText('Familienruf 0.6.3');
    await expect(page.locator('#app-muted')).toBeHidden();
    await page.click('#app-update-btn');
    await expect.poll(() => state.sent.some((m) => m.type === 'check-update')).toBe(true);
    await message(page, { type: 'update', state: 'current' });
    await expect(page.locator('#app-update-state')).toContainText('up to date');
    await expect(page.locator('#app-version')).toBeInViewport();
    if (process.env.MENU_SHOT) { await page.setViewportSize({ width: 393, height: 780 }); await page.screenshot({ path: process.env.MENU_SHOT }); }
  });
});

test('an older app, which does not say its version, gets a download link for the browser', async ({ page }) => {
  await withFamilyApp(page, async ({ url }) => {
    await page.route('**/app/latest.json', (r) => r.fulfill({ json: { versionCode: 11, versionName: '0.6.3', file: 'Familienruf-0.6.3.apk' } }));
    await setUpDevice(page, url);
    await page.click('#msg-menu-toggle');
    await expect(page.locator('#app-download')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#app-download')).toHaveAttribute('href', /^http:\/\/.*\/app\/Familienruf-0\.6\.3\.apk$/);
    await expect(page.locator('#app-update-btn')).toBeHidden();
    await expect(page.locator('#app-version')).toContainText('older version');
  });
});

test('an app too old to say its version: one tap above the contacts or the tiles leads to the new one', async ({ page }) => {
  await withFamilyApp(page, async ({ url }) => {
    await page.route('**/app/latest.json', (r) => r.fulfill({ json: { versionCode: 11, versionName: '0.6.3', file: 'Familienruf-0.6.3.apk' } }));
    await page.addInitScript(() => document.addEventListener('click', (ev) => { // where the tap leads, without going there
      const link = ev.target.closest('a[href$=".apk"]');
      if (link) { ev.preventDefault(); window.wanted = link.href; }
    }));
    await setUpDevice(page, url);
    const banner = (place) => page.locator(`${place} .silent-banner`, { hasText: 'out of date' });
    const leads = async (place) => {
      await banner(place).click({ timeout: 10000 });
      expect(await page.evaluate(() => { const to = window.wanted; window.wanted = null; return to; })).toMatch(/^http:\/\/.*\/app\/Familienruf-0\.6\.3\.apk$/);
    };
    await leads('.msg-list-pane');
    await store(page, simpleView);
    await page.reload();
    await leads('#simple-screen');
    await page.evaluate(() => document.documentElement.classList.add('kid'));
    await expect(banner('#simple-screen')).toBeHidden();
    await page.evaluate(() => document.documentElement.classList.remove('kid'));
    await expect(banner('#simple-screen')).toBeVisible();
    await message(page, { type: 'app', version: '0.8.0', notify: true }); // it only was slow
    await expect(banner('#simple-screen')).toBeHidden();

    await page.reload();
    await expect(mamaTile(page)).toBeVisible();
    await message(page, { type: 'app', version: '0.8.0', notify: true });
    await page.waitForTimeout(5000);
    await expect(banner('')).toHaveCount(0);
  });
});

test('a call that was cut off is reported at the next start, without names', async ({ page }) => {
  await withFamilyApp(page, async ({ url }) => {
    await setUpDevice(page, url);
    const reports = [];
    await page.route('**/api/report', (r) => { reports.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
    await page.evaluate(() => {
      const seen = Date.now() - 60000;
      localStorage.setItem('ct-webconference-open-call', JSON.stringify({ at: seen - 90000, seen, lines: ['ice failed'] }));
    });
    await page.reload();
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ kind: 'call-cut-off', lines: ['ice failed'] });
    expect(reports[0].detail).toContain('90 s');
    await page.evaluate(() => setTimeout(() => { throw new Error('kaputt bei mama@x.com'); }));
    await expect.poll(() => reports.length).toBe(2);
    expect(reports[1].kind).toBe('page-error');
    expect(JSON.stringify(reports[1])).not.toContain('mama@');
    expect(await page.evaluate(() => localStorage.getItem('ct-webconference-reports'))).toBe('[]');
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

  test('a grown-up chooses in the menu whose messages come up large for the child, and the app hears it', async ({ page }) => {
    await withFamilyApp(page, async ({ url, state }) => {
      await setUpDevice(page, url);
      await addContact(page, MAMA);
      await page.click('#msg-back-btn');
      const card = () => state.sent.filter((m) => m.type === 'contacts').at(-1).contacts.find((c) => c.email === MAMA).card;
      const choose = async (name) => { await hold(page, row(page, MAMA)); await page.getByRole('button', { name }).click(); };
      await choose('Show in the simple view');
      await choose('show new messages large, once');
      await expect.poll(card).toBe(true);
      await choose('no longer show messages large');
      await expect.poll(card).toBe(undefined);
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

test('a new version of the website: the button loads it, and an unused app does so by itself', async ({ page }) => {
  let version = 'a'.repeat(32);
  await page.route('**/web-version.txt', (r) => r.fulfill({ body: version }));
  await page.clock.install();
  await withFamilyApp(page, async ({ state, url }) => {
    await setUpDevice(page, url);
    const asked = () => page.waitForResponse('**/web-version.txt');
    let first = asked();
    await page.reload();
    await first;
    const mark = () => page.evaluate(() => { window.sameLoad = true; });
    const same = () => page.evaluate(() => window.sameLoad === true);
    const look = (hidden) => page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await expect(page.locator('#msg-search')).toBeVisible();
    await mark();

    // the button: nothing new, so the app is asked; something new, so the page is loaded
    await page.locator('#msg-menu-toggle').click();
    await page.evaluate(() => { document.getElementById('app-section').hidden = false; });
    await page.locator('#app-update-btn').click();
    await expect.poll(() => state.sent.some((m) => m.type === 'check-update')).toBe(true);
    expect(await same()).toBe(true);
    // the vibration test: only with an app that can, and it says what is in the way
    await expect(page.locator('#buzz-test')).toBeHidden();
    await message(page, { type: 'app', version: '0.9.1', buzz: true });
    await page.locator('#buzz-test button').click();
    await expect.poll(() => state.sent.some((m) => m.type === 'test-buzz')).toBe(true);
    await message(page, { type: 'buzz', why: 'silent' });
    await expect(page.locator('#buzz-state')).toContainText('set to silent');
    version = 'b'.repeat(32);
    await page.locator('#app-update-btn').click();
    await expect.poll(same).toBe(false);

    // after that the app is asked too, and the way through the browser is there if Android's question does not come
    await expect(page.locator('#msg-search')).toBeVisible();
    await page.route('**/app/latest.json', (r) => r.fulfill({ json: { versionCode: 18, versionName: '0.9.2', file: 'Familienruf-0.9.2.apk' } }));
    const looked = () => state.sent.filter((m) => m.type === 'check-update').length;
    expect(looked()).toBe(1);
    await message(page, { type: 'app', version: '0.9.1' });
    await expect.poll(looked).toBe(2);
    await message(page, { type: 'app', version: '0.9.1' });
    await page.locator('#msg-menu-toggle').click();
    await expect(page.locator('#app-download')).toBeHidden();
    await message(page, { type: 'update', state: 'refused' });
    await expect(page.locator('#app-update-state')).toContainText('did not install');
    await expect(page.locator('#app-download')).toHaveAttribute('href', /^http:\/\/.*\/app\/Familienruf-0\.9\.2\.apk$/);
    await expect(page.locator('#app-download')).toBeVisible();
    expect(looked()).toBe(2);
    await page.evaluate(() => { document.getElementById('msg-menu').hidden = true; });

    // a short absence changes nothing, a long one does
    await page.waitForLoadState('networkidle');
    await mark();
    version = 'c'.repeat(32);
    await look(true); await page.clock.fastForward(60_000); await look(false); await page.clock.fastForward(3000);
    expect(await same()).toBe(true);
    await look(true); await page.clock.fastForward(6 * 60_000);
    const answer = asked(); await look(false); await answer;
    await expect.poll(async () => { await page.clock.fastForward(500).catch(() => {}); return same().catch(() => false); }).toBe(false);

    // but never while something is half written
    await expect(page.locator('#msg-search')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await mark();
    version = 'd'.repeat(32);
    await page.locator('#msg-search').fill('om');
    await look(true); await page.clock.fastForward(21 * 60_000); await look(false); await page.clock.fastForward(5000);
    expect(await same()).toBe(true);
  });
});

// ---- A page nobody sees

const look = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const pushWorks = (page, works = true) => page.route('**/api/push/register', (r) => r.fulfill(works ? { json: { ok: true } } : { status: 503, json: { error: 'push is not configured' } }));
// The paths asked for while `ms` go by on the page's clock.
async function asked(page, ms) {
  const paths = [];
  const note = (r) => { const { pathname } = new URL(r.url()); if (pathname.startsWith('/api/')) paths.push(pathname); };
  page.on('request', note);
  await page.clock.runFor(ms);
  page.off('request', note);
  return paths;
}

for (const [who, options, works, rests] of [['in the app', {}, true, true], ['in the app without push', {}, false, false], ['in a browser', { native: false }, true, false]]) {
  test(`hidden for a minute ${who}: ${rests ? 'it stops asking until it is seen again' : 'it goes on asking'}`, async ({ page }) => {
    await pushWorks(page, works);
    await page.clock.install();
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await asked(page, 5000);
      await look(page, true);
      expect((await asked(page, 55_000)).length).toBeGreaterThan(30); // a short look at something else changes nothing
      await asked(page, 10_000);
      const hidden = await asked(page, 180_000);
      if (!rests) { expect(hidden.length).toBeGreaterThan(100); return; }
      expect(hidden).toEqual([]);
      const now = [];
      const note = (r) => now.push(new URL(r.url()).pathname);
      page.on('request', note);
      await look(page, false); // sooner than any timer
      const once = ['/api/incoming', '/api/heartbeat', '/api/contact-requests'];
      await expect.poll(() => once.filter((path) => now.includes(path)), { intervals: [20] }).toEqual(once);
      page.off('request', note);
      for (const path of once) expect(now.filter((p) => p === path)).toHaveLength(1);
      const incoming = (await asked(page, 30_000)).filter((p) => p === '/api/incoming').length;
      expect(incoming).toBeGreaterThan(7);
      expect(incoming).toBeLessThan(12); // one timer, not two
    }, options);
  });
}

test('answered in the app while the page rests: it connects, also if the first question fails', async ({ page }) => {
  await pushWorks(page);
  await page.clock.install();
  await withFamilyApp(page, async ({ url, ring }) => {
    await setUpDevice(page, url);
    await look(page, true);
    await asked(page, 70_000);
    expect(await asked(page, 30_000)).toEqual([]);
    const channel = await ring();
    let failed = 0;
    await page.route('**/api/incoming*', (r) => (failed++ ? r.fallback() : r.abort()));
    await message(page, { type: 'accept', channel });
    await expect.poll(() => failed).toBe(1);
    const joined = joinedAsCallee(page);
    await page.clock.runFor(4000).catch(() => {}); // the page may already be on its way into the call
    await page.clock.resume().catch(() => {});
    await joined;
    expect(failed).toBeGreaterThan(1);
  });
});

test('the registration for pushes is tried again until it works, but not after a no or after signing out', async ({ page }) => {
  await page.clock.install();
  await withFamilyApp(page, async ({ url }) => {
    const tried = [];
    let answers = [503, 200];
    await page.route('**/api/push/register', (r) => {
      tried.push(r.request().postDataJSON().token);
      const status = answers.shift() ?? 200;
      return r.fulfill({ status, json: status === 200 ? { ok: true } : { error: 'no' } });
    });
    await page.route('**/api/device/sign-out', (r) => r.fulfill({ json: { ok: true } }));
    const works = () => page.evaluate(async () => (await import('/native-app.js')).wakesByPush());
    const device = async (token, ...next) => {
      tried.length = 0;
      answers = next;
      await message(page, { type: 'device', token, key: 'x' });
      await expect.poll(() => tried.length).toBe(1);
    };
    await setUpDevice(page, url);
    await expect.poll(() => tried.length).toBe(1);
    expect(await works()).toBe(false);
    await page.clock.runFor(16_000);
    await expect.poll(works).toBe(true);
    await page.clock.runFor(400_000);
    expect(tried).toHaveLength(2);

    await device('device-token-of-grandma-0001', 503, 200); // the same one again: it still works meanwhile
    expect(await works()).toBe(true);
    await page.clock.runFor(16_000);
    await expect.poll(() => tried.length).toBe(2);

    await device('token-2', 503); // a newer one takes the place of the waiting one
    expect(await works()).toBe(false);
    await device('token-3', 200);
    await expect.poll(works).toBe(true);
    await page.clock.runFor(400_000);
    expect(tried).toEqual(['token-3']);

    await device('token-4', 403);
    await page.clock.runFor(400_000);
    expect(tried).toHaveLength(1);
    expect(await works()).toBe(false);

    await device('token-5', 503);
    await page.evaluate(async (e) => { const n = await import('/native-app.js'), { api } = await import('/contacts.js'); await n.signOutFamilyApp(e, api); }, OMA);
    await page.clock.runFor(400_000);
    expect(tried).toEqual(['token-5']);
  });
});

test('going away and coming back, also while a new connection is due, leaves one socket', async ({ page }) => {
  await page.clock.install();
  await withFamilyApp(page, async ({ url }) => {
    const open = new Set();
    let refuse = false;
    await page.routeWebSocket(/\/api\/ws/, (ws) => {
      if (refuse) { ws.close(); return; }
      open.add(ws);
      ws.onClose(() => { open.delete(ws); ws.close(); });
    });
    await setUpDevice(page, url);
    await expect.poll(() => open.size).toBe(1);
    const attempts = () => page.evaluate(() => (document.getElementById('log').textContent.match(/presence socket closed/g) || []).length);
    for (let i = 0; i < 3; i++) {
      refuse = true;
      const before = await attempts();
      for (const ws of open) ws.close();
      open.clear();
      await expect.poll(attempts).toBeGreaterThan(before); // the next try is waiting
      refuse = false;
      await look(page, true);
      await look(page, false);
      await expect.poll(() => open.size).toBe(1);
      await page.clock.runFor(5000);
      await page.waitForTimeout(200);
      expect(open.size).toBe(1);
    }
  });
});

// The question that would sign this page in again hangs, as if the call had overtaken it.
const noHeartbeat = (page) => page.route('**/api/heartbeat', () => {});
const statuses = (page, path) => {
  const seen = [];
  page.on('response', (r) => { if (new URL(r.url()).pathname === path) seen.push(r.status()); });
  return seen;
};

test('the bridge restarted while the page rested: calling back rings at once', async ({ page }) => {
  await pushWorks(page);
  await page.clock.install();
  await withFamilyApp(page, async ({ url, post, restarted }) => {
    await setUpDevice(page, url);
    await addContact(page, MAMA);
    await look(page, true);
    await asked(page, 70_000);
    await restarted(async () => {
      await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
      await noHeartbeat(page);
      const calls = statuses(page, '/api/call');
      await look(page, false);
      await message(page, { type: 'open', what: 'callback', from: MAMA });
      await expect(page.locator('#btn-cancel-call')).not.toHaveAttribute('hidden', '');
      expect(calls).toEqual([400, 200]);
    });
  });
});

// ---- Kids' mode on the tablet

test.describe('kids\' mode', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, actionTimeout: 5000 });
  const PHOTO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#e4a72e"/><circle cx="4.5" cy="4.5" r="2.5" fill="#fff"/></svg>');
  const CODE = 'c0de'.repeat(8);
  const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `kid-${name}.png`) });
  const toPage = (page, message) => page.evaluate((m) => window.familyApp.onmessage({ data: JSON.stringify(m) }), message);
  const last = (state, type) => state.sent.filter((m) => m.type === type).at(-1);
  const stage = (page) => page.locator('#kid-stage');
  const ring = (page) => page.locator('#kid-ring');

  // A tablet that is set up: mama is pinned, has a name, a photo and a start code. The camera is a drawing.
  async function withTablet(page, fn) {
    await page.addInitScript(() => {
      window.tracks = [];
      window.asked = [];
      navigator.mediaDevices.getUserMedia = async (want) => {
        window.asked.push(want);
        const c = document.createElement('canvas'); c.width = 640; c.height = 480;
        const g = c.getContext('2d');
        const paint = () => { g.fillStyle = '#7ab'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#fff'; g.fillRect(40 + Math.random(), 40, 160, 120); };
        paint(); setInterval(paint, 50);
        const track = c.captureStream(20).getVideoTracks()[0];
        window.tracks.push(track);
        return new MediaStream([track]);
      };
    });
    await withFamilyApp(page, async (app) => {
      await setUpDevice(page, app.url);
      await page.evaluate(({ OMA, MAMA, PHOTO, CODE }) => {
        const set = (kind, v) => localStorage.setItem(`ct-webconference-${kind}:${OMA}`, typeof v === 'string' ? v : JSON.stringify(v));
        const only = { entries: { [MAMA]: { present: true, ts: 1 } } };
        set('contacts', only); set('simple-pins', only); set('names', { [MAMA]: 'Mama' }); set('photos', { [MAMA]: PHOTO }); set('start-codes', { [MAMA]: CODE });
        set('simple-mode', '1');
        localStorage.setItem('ct-webconference-kid', '1');
      }, { OMA, MAMA, PHOTO, CODE });
      await page.reload();
      await expect(page.locator('#simple-screen')).toBeVisible();
      await expect(page.locator('.simple-tile[aria-label="Call Mama"]')).toBeVisible();
      await fn(app);
    });
  }
  const liveTracks = (page) => page.evaluate(() => window.tracks.filter((t) => t.readyState === 'live').length);

  test('the app learns the rules: only contacts ring, with photo', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await expect.poll(() => last(state, 'contacts')?.kid).toBe(true);
      const { contacts, onlyContacts } = last(state, 'contacts');
      expect(onlyContacts).toBe(true);
      expect(contacts).toEqual([{ email: MAMA, name: 'Mama', photo: PHOTO }]);
      await shot(page, 'kacheln');
    });
  });

  test('the list of people has a way back, if the app knows it', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      const home = page.locator('#kid-home-btn');
      await expect(home).toBeHidden();
      await toPage(page, { type: 'can-go-home' });
      await shot(page, 'kacheln-zurueck');
      await home.click();
      await expect.poll(() => last(state, 'kid-leave')?.home).toBe(true);
      await page.evaluate(() => document.documentElement.classList.remove('kid'));
      await expect(home).toBeHidden();
    });
  });

  test('a call from the home page that nobody can take goes back there', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await page.route('**/api/call', (r) => r.fulfill({ json: { status: 'offline' } }));
      await toPage(page, { type: 'open', what: 'call', contact: CODE });
      await expect(stage(page)).toHaveAttribute('aria-label', 'Mama cannot talk right now');
      await shot(page, 'niemand');
      expect(state.sent.some((m) => m.type === 'opened')).toBe(true);
      expect(state.sent.some((m) => m.type === 'kid-state' && m.state === 'calling')).toBe(true);
      await stage(page).getByRole('button', { name: 'Back' }).click();
      expect(last(state, 'kid-leave').result).toBe('unanswered');
      await expect(stage(page)).toBeHidden();
    });
  });

  test('hanging up while it rings cancels the call; the back gesture does the same', async ({ page }) => {
    await withTablet(page, async ({ state, post }) => {
      for (const byGesture of [false, true]) {
        await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
        await toPage(page, { type: 'open', what: 'call', contact: CODE });
        await expect(stage(page)).toHaveAttribute('aria-label', 'Calling Mama');
        await expect(page.locator('#btn-cancel-call')).not.toHaveAttribute('hidden', '');
        await shot(page, 'ruft-an');
        const cancelled = page.waitForRequest('**/api/cancel');
        if (byGesture) await toPage(page, { type: 'back' });
        else await stage(page).getByRole('button', { name: 'Hang up' }).click();
        await cancelled;
        await expect(stage(page)).toBeHidden();
        expect(last(state, 'kid-leave').result).toBeUndefined();
        await page.waitForTimeout(1200); // the finished poll must not bring a "nobody there" screen
        await expect(stage(page)).toBeHidden();
      }
    });
  });

  test('the bridge restarted: the picture still calls, and hanging up before that calls nobody', async ({ page }) => {
    await withTablet(page, async ({ post, restarted }) => {
      await noHeartbeat(page);
      const calls = statuses(page, '/api/call');
      for (const hangUp of [true, false]) {
        await restarted(async () => {
          await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
          let goOn;
          const asking = new Promise((seen) => page.route('**/api/register', async (r) => {
            seen();
            await new Promise((go) => { goOn = go; });
            await r.fallback();
          }, { times: 1 }));
          calls.length = 0;
          await toPage(page, { type: 'open', what: 'call', contact: CODE });
          await asking;
          if (hangUp) await stage(page).getByRole('button', { name: 'Hang up' }).click();
          const registered = page.waitForResponse('**/api/register');
          goOn();
          await registered;
          if (hangUp) {
            await page.waitForTimeout(500);
            await expect(stage(page)).toBeHidden();
            expect(calls).toEqual([400]);
          } else {
            await expect(page.locator('#btn-cancel-call')).not.toHaveAttribute('hidden', '');
            await expect(stage(page)).toHaveAttribute('aria-label', 'Calling Mama');
            expect(calls).toEqual([400, 200]);
          }
        });
      }
    });
  });

  test('who called in vain has a mark on the picture; calling back removes it', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await toPage(page, { type: 'missed', calls: [{ from: MAMA, at: Date.now() }] });
      const tile = page.locator('.simple-tile[aria-label="Call Mama, has called"]');
      await expect(tile.locator('.simple-tile-missed')).toHaveText('📞');
      await shot(page, 'verpasst');
      await page.route('**/api/call', (r) => r.fulfill({ json: { status: 'offline' } }));
      await tile.click();
      await expect.poll(() => state.sent.some((m) => m.type === 'missed-seen')).toBe(true);
      await expect(page.locator('.simple-tile-missed')).toHaveCount(0);
    });
  });

  test('a wrong code calls nobody', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      const calls = [];
      page.on('request', (r) => { if (r.url().endsWith('/api/call')) calls.push(r.url()); });
      for (const contact of ['x', '', null, MAMA, '__proto__']) await toPage(page, { type: 'open', what: 'call', contact });
      await expect.poll(() => state.sent.filter((m) => m.type === 'kid-leave').length).toBe(5);
      expect(calls).toEqual([]);
      await expect(stage(page)).toBeHidden();
    });
  });

  test('outside kids\' mode the home page can start nothing', async ({ page }) => {
    await withFamilyApp(page, async ({ state, url }) => {
      await setUpDevice(page, url);
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => state.sent.some((m) => m.type === 'opened')).toBe(true);
      await expect(stage(page)).toBeHidden();
    });
  });

  test('mirror: camera without microphone, off when left or in the background', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect(page.locator('.kid-glass video')).toBeVisible();
      await expect.poll(() => liveTracks(page)).toBe(1);
      expect(await page.evaluate(() => window.asked[0].audio)).toBe(false);
      expect(await page.locator('.kid-glass video').evaluate((v) => getComputedStyle(v).transform)).toBe('matrix(-1, 0, 0, 1, 0, 0)');
      await expect(stage(page).locator('.kid-filter')).toHaveCount(10);
      await shot(page, 'spiegel');
      await stage(page).getByRole('button', { name: 'Back' }).click();
      await expect.poll(() => liveTracks(page)).toBe(0);
      expect(last(state, 'kid-leave')).toBeTruthy();

      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      await toPage(page, { type: 'background' });
      await expect.poll(() => liveTracks(page)).toBe(0);
      await expect(stage(page)).toBeHidden();
      expect(last(state, 'kid-state').state).toBe('idle');
    });
  });

  test('a forgotten mirror closes after ten minutes, a touch gives it ten more', async ({ page }) => {
    await page.clock.install();
    await withTablet(page, async ({ state }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      state.sent.length = 0;
      await page.clock.fastForward(9 * 60_000);
      await page.locator('.kid-glass video').dispatchEvent('pointerdown');
      await page.clock.fastForward(9 * 60_000);
      expect(await liveTracks(page)).toBe(1);
      await page.clock.fastForward(61_000);
      await expect(stage(page)).toBeHidden();
      await expect.poll(() => liveTracks(page)).toBe(0);
      await expect.poll(() => state.sent.some((m) => m.type === 'kid-leave')).toBe(true);
    });
  });

  test('a forgotten mirror stays while somebody calls', async ({ page }) => {
    await page.clock.install();
    await withTablet(page, async ({ state, ring: callOma }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      await page.clock.fastForward(10 * 60_000 - 5000);
      await callOma();
      await expect(ring(page)).toBeVisible();
      state.sent.length = 0;
      await page.clock.runFor(6000);
      await expect(ring(page)).toBeVisible();
      expect(state.sent.some((m) => m.type === 'kid-leave')).toBe(false);
    });
  });

  test('a call during the mirror: picture and two buttons, answering frees the camera', async ({ page }) => {
    await withTablet(page, async ({ ring: callOma }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      await callOma();
      await expect(ring(page)).toHaveAttribute('aria-label', 'Mama is calling');
      await shot(page, 'klingelt');
      const joined = joinedAsCallee(page);
      const freed = page.evaluate(() => { document.querySelector('#kid-ring .green').click(); return window.tracks.filter((t) => t.readyState === 'live').length; });
      expect(await freed).toBe(0);
      await joined;
    });
  });

  test('declining a call returns to the mirror', async ({ page }) => {
    await withTablet(page, async ({ ring: callOma }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      await callOma();
      await ring(page).getByRole('button', { name: 'Decline' }).click();
      await expect(ring(page)).toBeHidden();
      await expect(page.locator('.kid-glass video')).toBeVisible();
    });
  });

  test('a stranger answered once does not become a contact of the child; a grown-up can make one', async ({ page }) => {
    const STRANGER = 'fremd@x.com';
    await withTablet(page, async ({ state }) => {
      const known = () => page.evaluate(async (e) => { const { myContacts, mayCall } = await import('/contacts.js'); return [myContacts.has(e), mayCall(e)]; }, STRANGER);
      await page.evaluate(async ([OMA, e]) => (await import('/contacts.js')).startCallFromIdentity({ email: OMA }, { role: 'callee', channel: 'x', grant: 'x', ws: 'x', peerEmail: e }), [OMA, STRANGER]);
      await page.waitForURL(/grant=x/);
      state.sent.length = 0;
      await page.goto(new URL('/', page.url()).href);
      await expect(mamaTile(page)).toBeVisible();
      expect(await known()).toEqual([false, false]);
      await expect.poll(() => last(state, 'contacts')?.contacts.map((c) => c.email)).toEqual([MAMA]);
      await page.evaluate(async (e) => (await import('/contacts.js')).myContacts.add(e), STRANGER);
      expect((await known())[0]).toBe(true);
    });
  });

  test('no login, no bridge or no keys: one picture, and the pages behind it only for a grown-up', async ({ page }) => {
    await withTablet(page, async ({ state, url }) => {
      const screen = page.locator('.kid-stuck'), tool = page.getByRole('button', { name: 'For grown-ups' });
      // what a finger could reach outside the child's screen
      const reachable = () => page.evaluate(() => [...document.querySelectorAll('button,a[href],input')].filter((e) => {
        const r = e.getBoundingClientRect();
        const x = r.width && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return x && e.contains(x) && !e.closest('.kid-stuck');
      }).map((e) => e.id || e.textContent));
      const setPin = () => page.evaluate(async (e) => (await import('/kid-store.js')).setPin(e, '2580'), OMA);
      await setPin();

      await page.route('**/api/whoami*', (r) => r.abort());
      await page.reload();
      await expect(screen).toBeVisible({ timeout: 20000 });
      expect(await reachable()).toEqual([]);
      await shot(page, 'geht-nicht');
      page.once('dialog', (d) => d.accept('1111'));
      await tool.click();
      await expect(page.locator('#confirm-overlay')).toContainText('Wrong PIN');
      await page.click('#confirm-overlay-ok');
      await expect(screen).toBeVisible();
      page.once('dialog', (d) => d.accept('2580'));
      await tool.click();
      await expect(screen).toBeHidden();
      await expect(page.locator('#id-verify-error')).toBeVisible();
      await page.unroute('**/api/whoami*');

      // the keys are gone: no question "start fresh?" for a child
      const key = `ct-webconference-identity:${OMA}`;
      const keys = await page.evaluate((k) => localStorage.getItem(k), key);
      expect(keys).toBeTruthy();
      await page.evaluate((k) => localStorage.removeItem(k), key);
      await page.reload();
      await expect(screen).toBeVisible();
      await page.waitForTimeout(500);
      expect(await reachable()).toEqual([]);
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
      page.once('dialog', (d) => d.accept('2580'));
      await tool.click();
      await expect(page.locator('#confirm-overlay-ok')).toHaveText('Start fresh on this device');
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, keys]);

      // locked by a grown-up elsewhere: the PIN is gone with the login, so the tool has to be held
      state.signedIn = false;
      await page.reload();
      await expect(screen).toBeVisible();
      await tool.click();
      await expect(screen).toBeVisible();
      await tool.hover();
      await page.mouse.down();
      await expect(screen).toBeHidden({ timeout: 6000 });
      await page.mouse.up();
      await expect(page.locator('#id-gate-login-btn')).toBeVisible();
      // signed in again: a new PIN is asked for once, here with a slip at the first try
      const answers = ['1111', '2222', '4711', '4711', '2580', '4711'];
      const answer = (d) => d.accept(answers.shift());
      page.on('dialog', answer);
      await page.locator('#id-gate-login-btn').click();
      await page.waitForURL(`${url}/`);
      await expect(mamaTile(page)).toBeVisible();
      await page.click('#confirm-overlay-ok');
      await expect.poll(() => answers.length).toBe(2);
      await page.reload();
      await expect(mamaTile(page)).toBeVisible();
      await page.click('#simple-exit-btn'); // the old one no longer opens
      await expect(page.locator('#confirm-overlay')).toContainText('Wrong PIN');
      await page.click('#confirm-overlay-ok');
      await page.click('#simple-exit-btn');
      await expect(page.locator('#messenger-shell')).toBeVisible();
      expect(answers).toEqual([]);
      page.off('dialog', answer);
    });
  });

  test('strangers do not ring', async ({ page }) => {
    await withTablet(page, async ({ ring: callOma }) => {
      await page.evaluate((OMA) => localStorage.setItem(`ct-webconference-contacts:${OMA}`, '{"entries":{}}'), OMA);
      await callOma();
      await page.waitForTimeout(4000);
      await expect(ring(page)).toBeHidden();
      await expect(page.locator('#incoming-card')).toBeHidden();
    });
  });

  test('the call screen: only hang up and filters, both large', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await page.evaluate(async ({ OMA, MAMA }) => {
        const ui = await import('/ui-dom.js'), cc = await import('/call-controls.js'), cs = await import('/call-session.js'), kid = await import('/kid.js');
        const { getLocalMedia } = await import('/camera.js');
        cs.setActiveSession({ kind: 'webrtc', replaceOutgoingVideoTrack: async () => {} });
        ui.showCallScreen(); ui.showConnecting(MAMA);
        document.getElementById('simple-screen').hidden = true;
        kid.kidCallScreen(MAMA, OMA);
        const m = await getLocalMedia();
        document.getElementById('local-video').srcObject = m.stream;
        cc.setupControls(m, () => cs.setActiveSession(null));
      }, { OMA, MAMA });
      await expect(stage(page)).toBeVisible();
      await page.evaluate(async () => (await import('/ui-dom.js')).hideConnecting());
      await page.waitForTimeout(800);
      await expect(stage(page)).toBeVisible(); // connected, but nothing to see or hear yet
      await expect(stage(page).locator('.call-step span:last-child')).toBeHidden(); // nothing to read for a child
      await page.evaluate(() => {
        const there = new AudioContext().createMediaStreamDestination().stream;
        const video = document.getElementById('remote-video');
        video.srcObject = new MediaStream([...there.getTracks(), window.tracks[0].clone()]);
        video.muted = true;
        video.play();
      });
      await expect(stage(page)).toBeHidden();
      await expect(page.locator('#call-screen button.ctl:visible')).toHaveCount(2);
      await expect(page.locator('#transport-badge')).toBeHidden();
      for (const id of ['#btn-hangup', '#btn-video-filters']) expect((await page.locator(id).boundingBox()).width).toBeGreaterThan(110);
      await page.click('#btn-video-filters');
      await expect(page.locator('#filter-menu .kid-filter:visible')).toHaveCount(10);
      await shot(page, 'gespraech');
      const menu = await page.locator('#filter-menu').boundingBox(), up = await page.locator('#btn-hangup').boundingBox();
      expect(menu.y + menu.height).toBeLessThanOrEqual(up.y);
      await page.click('#btn-hangup');
      expect(last(state, 'kid-leave')).toBeTruthy();
      await expect.poll(() => liveTracks(page)).toBe(0);
    });
  });
});

test('a forgotten preview closes after ten minutes, a touch gives it ten more, a recording goes on', async ({ page }) => {
  await page.addInitScript(() => {
    window.tracks = [];
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (want) => { const s = await real(want); window.tracks.push(...s.getTracks()); return s; };
  });
  await page.clock.install();
  await withFamilyApp(page, async ({ url }) => {
    await setUpDevice(page, url);
    const camera = page.locator('#chat-camera');
    const live = () => page.evaluate(() => window.tracks.filter((t) => t.readyState === 'live').length);
    const open = async () => {
      await page.evaluate(async () => (await import('/chat-camera.js')).openChatCamera(() => {}));
      await expect(camera.getByRole('button', { name: 'Take a photo' })).toBeEnabled();
    };
    await open();
    await page.clock.fastForward(9 * 60_000);
    await camera.dispatchEvent('pointerdown');
    await page.clock.fastForward(9 * 60_000);
    expect(await live()).toBe(1);
    await page.clock.fastForward(61_000);
    await expect(camera).toBeHidden();
    expect(await live()).toBe(0);

    await open();
    await page.clock.fastForward(9.5 * 60_000);
    await camera.getByRole('button', { name: 'Record a video' }).click();
    await expect(camera.locator('.chat-camera-time')).toBeVisible();
    await page.clock.fastForward(11 * 60_000);
    await expect(camera.getByRole('button', { name: 'Stop recording' })).toBeVisible();
    expect(await live()).toBe(2);
  });
});

test('in the simple view a call can be seen and answered', async ({ page }) => {
  await withFamilyApp(page, async ({ url, ring }) => {
    await setUpDevice(page, url);
    await page.evaluate((OMA) => localStorage.setItem(`ct-webconference-simple-mode:${OMA}`, '1'), OMA);
    await page.reload();
    await expect(page.locator('#simple-screen')).toBeVisible();
    await ring();
    await expect(page.locator('#incoming-who')).toContainText(MAMA); // no name known
    await page.locator('#btn-accept').click();
    await joinedAsCallee(page);
  });
});

// ---- The view for grandparents

const store = (page, values) => page.evaluate(({ OMA, values }) => {
  for (const [kind, v] of Object.entries(values)) localStorage.setItem(`ct-webconference-${kind}:${OMA}`, typeof v === 'string' ? v : JSON.stringify(v));
}, { OMA, values });
const present = (yes = true) => ({ entries: { [MAMA]: { present: yes, ts: 1 } } });
const simpleView = { contacts: present(), 'simple-pins': present(), names: { [MAMA]: 'Mama' }, 'simple-mode': '1' };
const mamaTile = (page) => page.locator('.simple-tile[aria-label="Call Mama"]');

test.describe('simple view', () => {
  test.use({ viewport: { width: 393, height: 780 }, hasTouch: true, actionTimeout: 5000 });

  test('a call shows whom it rings, can be cancelled and made again at once, and says when nobody is there', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.reload();
      const stage = page.locator('#kid-stage');
      for (let i = 0; i < 2; i++) { // without a pause: the second tap is a call too
        const call = page.waitForResponse('**/api/call');
        await mamaTile(page).click();
        await expect(stage).toHaveAttribute('aria-label', 'Calling Mama');
        await expect(stage.locator('h1')).toBeVisible();
        await call;
        await expect(page.locator('#btn-cancel-call')).not.toHaveAttribute('hidden', '');
        const cancelled = page.waitForRequest('**/api/cancel');
        await stage.getByRole('button', { name: 'Hang up' }).click();
        await cancelled;
        await expect(stage).toBeHidden();
      }
      await page.route('**/api/call', (r) => r.fulfill({ json: { status: 'offline' } }));
      await mamaTile(page).click();
      await expect(stage).toHaveAttribute('aria-label', 'Mama cannot talk right now');
      await stage.getByRole('button', { name: 'Back' }).click();
      await expect(mamaTile(page)).toBeVisible();
    });
  });

  test('the ringing card has the name and two big buttons, the app still finds the address', async ({ page }) => {
    await withFamilyApp(page, async ({ url, ring }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.reload();
      await expect(mamaTile(page)).toBeVisible();
      await ring();
      await expect(page.locator('#incoming-who')).toContainText('Mama');
      expect(await page.locator('#incoming-from').evaluate((e) => e.textContent)).toBe(MAMA);
      const card = page.getByRole('dialog', { name: 'Mama' });
      await expect(card).toBeFocused(); // read out, and a stray Enter answers nothing
      await page.keyboard.press('Enter');
      await expect(card).toBeVisible();
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'oma-klingelt.png') });
      const yes = await page.locator('#btn-accept').boundingBox(), no = await page.locator('#btn-decline').boundingBox();
      for (const b of [yes, no]) { expect(b.height).toBeGreaterThanOrEqual(72); expect(b.width).toBeCloseTo(yes.width, 0); }
      expect(Math.abs(no.x - yes.x) - yes.width).toBeGreaterThanOrEqual(20);
    });
  });

  test('somebody blocked or removed on another device has no picture to tap, and a call adds nobody blocked', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await store(page, { ...simpleView, blocked: present() });
      await page.reload();
      await expect(page.locator('#simple-tiles-empty')).toBeVisible();
      await expect(mamaTile(page)).toHaveCount(0);
      await store(page, { blocked: present(false), contacts: present(false) });
      await page.waitForTimeout(6000); // the next look at the contacts
      await expect(mamaTile(page)).toHaveCount(0);
      await store(page, { contacts: present() });
      await expect(mamaTile(page)).toBeVisible({ timeout: 10000 });
      await store(page, { contacts: present(false), blocked: present() });
      await page.evaluate(async ([OMA, MAMA]) => (await import('/contacts.js')).startCallFromIdentity({ email: OMA }, { role: 'caller', channel: 'x', grant: 'x', ws: 'x', peerEmail: MAMA }), [OMA, MAMA]);
      await page.waitForURL(/grant=x/);
      expect(await page.evaluate((OMA) => localStorage.getItem(`ct-webconference-contacts:${OMA}`), OMA)).toBe(JSON.stringify(present(false)));
    });
  });

  test('no internet is said above the pictures, and goes away by itself', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.reload();
      await expect(mamaTile(page)).toBeVisible();
      const banner = page.locator('#simple-no-internet');
      await expect(banner).toBeHidden();
      await page.context().setOffline(true);
      await expect(banner).toHaveText('📡 No internet. Please check the Wi-Fi.', { timeout: 30000 });
      await mamaTile(page).click();
      await expect(page.locator('#simple-screen')).toContainText('No internet');
      await expect(page.getByText("Couldn't reach Mama.")).toHaveCount(0);
      await page.evaluate(() => document.documentElement.classList.add('kid'));
      expect(await banner.evaluate((e) => getComputedStyle(e, '::after').content)).toContain('📡');
      await page.context().setOffline(false);
      await expect(banner).toBeHidden({ timeout: 70000 });
    });
  });

  test('nothing beside the pictures leads away, the legal links stay', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await expect(page.locator('.support-links')).toHaveCSS('display', /flex|block|grid/);
      await store(page, simpleView);
      await page.reload();
      await expect(mamaTile(page)).toBeVisible();
      for (const gone of ['.support-note', '.support-links']) await expect(page.locator(gone)).toBeHidden();
      await expect(page.getByText('Legal Notice')).toBeVisible();
    });
  });

  test('the settings stay out of reach while the bridge does not answer', async ({ page }) => {
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.route('**/api/register', () => {});
      await page.reload();
      await expect(page.locator('#simple-screen')).toBeVisible();
      await expect(page.locator('#messenger-shell')).toBeHidden();
      await expect(mamaTile(page)).toBeVisible({ timeout: 9000 });
    });
  });

  test('trying out the filters: camera and microphone go off when the page is hidden, also during the question for them', async ({ page }) => {
    await page.addInitScript(() => {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.tracks = [];
      navigator.mediaDevices.getUserMedia = async (want) => {
        window.asking = true;
        if (window.slowly) await new Promise((r) => { window.allow = r; });
        const stream = await real(want);
        window.tracks.push(...stream.getTracks());
        return stream;
      };
    });
    await withFamilyApp(page, async ({ url }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.reload();
      const states = () => page.evaluate(() => [...new Set(window.tracks.map((t) => t.readyState))]);
      const practice = page.locator('#practice-screen');
      await page.click('#simple-practice-btn');
      await expect(page.locator('#practice-filter-row')).toBeVisible();
      expect(await states()).toEqual(['live']);
      await look(page, true);
      expect(await states()).toEqual(['ended']);
      await look(page, false);
      await expect(practice).toBeHidden();
      await expect(mamaTile(page)).toBeVisible();

      await page.evaluate(() => { window.slowly = true; window.tracks = []; });
      await page.click('#simple-practice-btn');
      await page.waitForFunction(() => window.allow);
      await look(page, true);
      await page.evaluate(() => window.allow());
      await expect.poll(states).toEqual(['ended']);
      await look(page, false);
      await expect(practice).toBeHidden();
      await expect(mamaTile(page)).toBeVisible();
    });
  });

  test('notifications off: a banner leads to the setting, in words if the app cannot open it', async ({ page }) => {
    await withFamilyApp(page, async ({ state, url }) => {
      await setUpDevice(page, url);
      await store(page, simpleView);
      await page.reload();
      await expect(mamaTile(page)).toBeVisible();
      const banner = page.locator('#simple-screen .silent-banner');
      await message(page, { type: 'app', version: '0.6.5', notify: false });
      await banner.click();
      expect(state.sent).toContainEqual({ type: 'open-settings', what: 'notifications' });
      await expect(page.locator('#confirm-overlay-body')).toContainText('Notifications');
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'oma-stumm.png') });
      await page.click('#confirm-overlay-ok');
      await message(page, { type: 'app', version: '0.7.0', notify: false, settings: true });
      await banner.click();
      await expect(page.locator('#confirm-overlay')).toBeHidden();
      await page.evaluate(() => document.documentElement.classList.add('kid'));
      await expect(banner).toBeHidden(); // nothing a child can do about it
      await page.evaluate(() => document.documentElement.classList.remove('kid'));
      await message(page, { type: 'app', version: '0.7.0', notify: true, settings: true });
      await expect(banner).toBeHidden();
      await page.reload(); // the call page hears nothing from the app, but still knows that it opens the settings itself
      await page.evaluate(async () => (await import('/native-app.js')).openAppSettings('app'));
      expect(state.sent.at(-1)).toEqual({ type: 'open-settings', what: 'app' });
      await expect(page.locator('#confirm-overlay')).toBeHidden();
    });
  });
});

test('blocking somebody also takes the picture out of the simple view', async ({ page }) => {
  await withFamilyApp(page, async ({ url }) => {
    await setUpDevice(page, url);
    await store(page, { ...simpleView, 'simple-mode': '0' });
    await page.reload();
    await row(page, MAMA).click();
    await page.click('#conv-title');
    await page.getByRole('button', { name: 'Block' }).click();
    await page.click('#confirm-overlay-ok');
    await expect(row(page, MAMA)).toHaveCount(0);
    expect(await page.evaluate((OMA) => JSON.parse(localStorage.getItem(`ct-webconference-simple-pins:${OMA}`)).entries, OMA)).toMatchObject({ [MAMA]: { present: false } });
  });
});

test('the chat says whether a call would reach somebody, and nothing about a call to somebody else', async ({ page }) => {
  await withFamilyApp(page, async ({ url }) => {
    await page.route('**/api/contacts?**', (r) => r.fulfill({ json: { contacts: [{ email: MAMA, online: false, reachable: true }, { email: 'opa@x.com', online: false, reachable: false }] } }));
    await page.route('**/api/call', (r) => r.fulfill({ json: { status: 'offline' } }));
    await setUpDevice(page, url);
    await store(page, { contacts: { entries: { [MAMA]: { present: true, ts: 1 }, 'opa@x.com': { present: true, ts: 1 } } }, names: { 'opa@x.com': 'Opa' } });
    await page.reload();
    await row(page, 'opa@x.com').click();
    await expect(page.locator('#conv-status')).toHaveText('not reachable right now');
    await page.click('#msg-call-btn');
    await expect(page.locator('#call-note')).toHaveText("Opa isn't online right now.");
    await row(page, MAMA).click();
    await expect(page.locator('#conv-status')).toHaveText('reachable');
    await expect(page.locator('#call-note')).toHaveText('');
    await expect(row(page, MAMA)).toHaveAttribute('data-online', '1');
  });
});

test.describe('calling from the messenger', () => {
  test.use({ viewport: { width: 393, height: 780 }, actionTimeout: 5000 });
  test('a screen of its own says what is going on, with a ringing tone that ends with the ringing', async ({ page }) => {
    await withFamilyApp(page, async ({ url, post }) => {
      await setUpDevice(page, url);
      await store(page, { contacts: present(), names: { [MAMA]: 'Mama' } });
      await page.reload();
      await row(page, MAMA).click();
      const stage = page.locator('#kid-stage'), step = stage.locator('.call-step'), html = page.locator('html');
      for (const end of ['hang up', 'declined', 'accepted']) {
        await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
        let state = 'ringing', placed = null, letIn;
        const held = new Promise((r) => { letIn = r; });
        await page.route('**/api/call', async (r) => { await held; placed = await r.fetch(); await r.fulfill({ response: placed }); });
        await page.route('**/api/call-status?**', (r) => r.fulfill({ json: { status: { state } } }));
        await page.click('#msg-call-btn');
        await expect(stage).toHaveAttribute('aria-label', 'Calling Mama');
        await expect(step).toContainText('Looking for the other device…');
        await expect(html).not.toHaveAttribute('data-ringback', '1');
        letIn();
        await expect(step).toContainText('It is ringing…');
        await expect(html).toHaveAttribute('data-ringback', '1');
        if (end === 'hang up') {
          if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'anruf-klingelt.png') });
          const cancelled = page.waitForRequest('**/api/cancel');
          await stage.getByRole('button', { name: 'Hang up' }).click();
          await cancelled;
        } else if (end === 'declined') {
          state = 'declined';
          await expect(stage).toContainText('Mama declined the call.');
          await expect(html).not.toHaveAttribute('data-ringback', '1');
          await stage.getByRole('button', { name: 'Back' }).click();
        } else {
          state = 'accepted_and_registered';
          await page.waitForURL(/grant=/);
          await expect(stage).toBeVisible(); // the same picture on the page of the call
        }
        await expect(html).not.toHaveAttribute('data-ringback', '1');
        if (end !== 'accepted') await expect(stage).toBeHidden();
        await page.unroute('**/api/call');
        await page.unroute('**/api/call-status?**');
      }
    });
  });
});

test('a start that failed goes on by itself, but not in the background', async ({ page }) => {
  await page.clock.install();
  await withFamilyApp(page, async ({ url }) => {
    await setUpDevice(page, url);
    await page.route('**/api/whoami', (r) => r.fulfill({ status: 502, body: '' }));
    await page.reload();
    await expect(page.locator('#id-verify-error')).toBeVisible();
    const hide = (hidden) => page.evaluate((h) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }), hidden);
    let asked = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/whoami')) asked++; });
    await hide(true);
    await page.clock.fastForward(16000);
    expect(asked).toBe(0);
    await hide(false);
    await page.clock.fastForward(16000);
    await expect.poll(() => asked).toBe(1);
    await expect(page.locator('#id-verify-error')).toBeVisible(); // still no answer: stays instead of loading in vain
    await page.unroute('**/api/whoami');
    await page.clock.fastForward(16000);
    await expect(page.locator('#messenger-shell')).toBeVisible();
  });
});

test('signing out without a network tells the app and the person', async ({ page }) => {
  await withFamilyApp(page, async ({ state, url }) => {
    await setUpDevice(page, url);
    await page.route('**/api/device/sign-out', (r) => r.abort());
    await page.evaluate(() => document.getElementById('logout-link').click());
    await page.click('#confirm-overlay-ok');
    await expect(page.locator('#confirm-overlay-title')).toHaveText('No connection');
    expect(state.sent.some((m) => m.type === 'signed-out')).toBe(true);
  });
});
