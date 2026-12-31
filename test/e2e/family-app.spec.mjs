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

// ---- Kids' mode on the tablet

test.describe('kids\' mode', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, actionTimeout: 5000, locale: 'de-DE' });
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
      await expect(page.locator('.simple-tile[aria-label="Mama anrufen"]')).toBeVisible();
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
      const home = page.getByRole('button', { name: 'Zurück zur Startseite' });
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
      await expect(stage(page)).toHaveAttribute('aria-label', 'Mama kann gerade nicht');
      await shot(page, 'niemand');
      expect(state.sent.some((m) => m.type === 'opened')).toBe(true);
      expect(state.sent.some((m) => m.type === 'kid-state' && m.state === 'calling')).toBe(true);
      await stage(page).getByRole('button', { name: 'Zurück' }).click();
      expect(last(state, 'kid-leave').result).toBe('unanswered');
      await expect(stage(page)).toBeHidden();
    });
  });

  test('hanging up while it rings cancels the call; the back gesture does the same', async ({ page }) => {
    await withTablet(page, async ({ state, post }) => {
      for (const byGesture of [false, true]) {
        await post('/api/register', { email: MAMA, holderPub: HEX('a'), noisePub: HEX('a') }, MAMA);
        await toPage(page, { type: 'open', what: 'call', contact: CODE });
        await expect(stage(page)).toHaveAttribute('aria-label', 'Ich rufe Mama an');
        await expect(page.locator('#btn-cancel-call')).not.toHaveAttribute('hidden', '');
        await shot(page, 'ruft-an');
        const cancelled = page.waitForRequest('**/api/cancel');
        if (byGesture) await toPage(page, { type: 'back' });
        else await stage(page).getByRole('button', { name: 'Auflegen' }).click();
        await cancelled;
        await expect(stage(page)).toBeHidden();
        expect(last(state, 'kid-leave').result).toBeUndefined();
        await page.waitForTimeout(1200); // the finished poll must not bring a "nobody there" screen
        await expect(stage(page)).toBeHidden();
      }
    });
  });

  test('who called in vain has a mark on the picture; calling back removes it', async ({ page }) => {
    await withTablet(page, async ({ state }) => {
      await toPage(page, { type: 'missed', calls: [{ from: MAMA, at: Date.now() }] });
      const tile = page.locator('.simple-tile[aria-label="Mama anrufen, hat angerufen"]');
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
      await stage(page).getByRole('button', { name: 'Zurück' }).click();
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

  test('a call during the mirror: picture and two buttons, answering frees the camera', async ({ page }) => {
    await withTablet(page, async ({ ring: callOma }) => {
      await toPage(page, { type: 'open', what: 'mirror' });
      await expect.poll(() => liveTracks(page)).toBe(1);
      await callOma();
      await expect(ring(page)).toHaveAttribute('aria-label', 'Mama ruft an');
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
      await ring(page).getByRole('button', { name: 'Ablehnen' }).click();
      await expect(ring(page)).toBeHidden();
      await expect(page.locator('.kid-glass video')).toBeVisible();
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

test('in the simple view a call can be seen and answered', async ({ page }) => {
  await withFamilyApp(page, async ({ url, ring }) => {
    await setUpDevice(page, url);
    await page.evaluate((OMA) => localStorage.setItem(`ct-webconference-simple-mode:${OMA}`, '1'), OMA);
    await page.reload();
    await expect(page.locator('#simple-screen')).toBeVisible();
    await ring();
    await page.locator('#btn-accept').click();
    await joinedAsCallee(page);
  });
});
