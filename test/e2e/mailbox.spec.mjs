// E2E: pictures, videos and stickers for somebody who is not there, with two real clients, a real bridge process and the
// real encryption. Needs ./build-wasm.sh; without pkg/ it is skipped.
//   npx playwright test mailbox
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from '../helpers/with-bridge.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

const KID = 'kind@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Everybody gets an own address, and with it an own login, storage and view.
async function siteFor(email, bridge, shared, wire) {
  const site = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (shared[pathname]) return res.writeHead(200, { 'content-type': shared[pathname].type }).end(shared[pathname].body);
    if (pathname.startsWith('/api/')) {
      const parts = [];
      for await (const c of req) parts.push(c);
      const body = Buffer.concat(parts);
      if (pathname.startsWith('/api/mailbox/')) wire.push(body);
      const r = await fetch(bridge + req.url, {
        method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json', 'x-gate-email': email }, body: body.length ? body : undefined,
      });
      return res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }).end(Buffer.from(await r.arrayBuffer()));
    }
    fs.readFile(path.join(ROOT, pathname === '/' ? 'index.html' : pathname), (err, data) => {
      if (err) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': MIME[path.extname(pathname) || '.html'] || 'application/octet-stream' }).end(data);
    });
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  return { url: `http://localhost:${site.address().port}`, close: () => { site.close(); site.closeAllConnections(); } };
}

async function person(browser, email, url, { contacts, kid = false, app = false }) {
  const context = await browser.newContext({ viewport: kid ? { width: 1280, height: 800 } : { width: 1100, height: 800 } });
  const open = async () => {
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    if (app) await page.addInitScript(() => { window.sent = []; window.familyApp = { postMessage: (t) => window.sent.push(JSON.parse(t)) }; });
    await page.goto(url);
    return page;
  };
  let page = await open();
  await page.getByText('Start fresh on this device').click();
  await expect(page.locator('#messenger-shell')).toBeVisible();
  await page.evaluate(({ email, contacts, kid }) => {
    const set = (kind, v) => localStorage.setItem(`ct-webconference-${kind}:${email}`, typeof v === 'string' ? v : JSON.stringify(v));
    const entries = Object.fromEntries(Object.keys(contacts).map((c) => [c, { present: true, ts: 1 }]));
    set('contacts', { entries }); set('simple-pins', { entries }); set('names', contacts);
    if (kid) { set('simple-mode', '1'); localStorage.setItem('ct-webconference-kid', '1'); }
  }, { email, contacts, kid });
  await page.close();
  return { open, context };
}

async function family(browser, fn, kidContacts = { [PAPA]: 'Papa' }, papaHasApp = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-mail-'));
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: dir, CT_AGENT_CP_URL: 'http://127.0.0.1:1', CT_OIDC_TOKEN: 'x' }, async (bridge) => {
    const shared = {}, wire = [];
    const sites = [await siteFor(KID, bridge, shared, wire), await siteFor(PAPA, bridge, shared, wire)];
    try {
      const papa = await person(browser, PAPA, sites[1].url, { contacts: { [KID]: 'Mia' }, app: papaHasApp });
      const kid = await person(browser, KID, sites[0].url, { contacts: kidContacts, kid: true, app: true });
      const join = async (email) => {
        sites.push(await siteFor(email, bridge, shared, wire));
        return person(browser, email, sites.at(-1).url, { contacts: {}, app: true });
      };
      await fn({ kid, papa, join, shared, wire, waiting: () => fs.readdirSync(dir).filter((f) => f.endsWith('.bin')) });
    } finally { sites.forEach((s) => s.close()); }
  });
}
const share = (page, item) => page.evaluate((m) => window.familyApp.onmessage({ data: JSON.stringify({ type: 'open', what: 'share', ...m }) }), item);
const openChat = async (page) => page.locator('#contacts-list li[data-email]').click();

test('a photo and a long video from the camera reach Papa, who was not there', async ({ browser }) => {
  await family(browser, async ({ kid, papa, shared, wire, waiting }) => {
    const film = Buffer.alloc(9 * 1024 * 1024, 'GEHEIMER-FILM ');
    shared['/shared-by-app/1'] = { type: 'image/png', body: PNG };
    shared['/shared-by-app/2'] = { type: 'video/avc', body: film }; // what the children's camera really says
    const tablet = await kid.open();
    await expect(tablet.locator('#simple-screen')).toBeVisible();
    for (const [url, name, size] of [['/shared-by-app/1', 'Foto.png', PNG.length], ['/shared-by-app/2', 'Film.mp4', film.length]]) {
      await share(tablet, { url, name, size });
      await expect(tablet.locator('#kid-post')).toContainText('Geschickt!', { timeout: 20000 }); // only one person: no question
      await expect(tablet.locator('#kid-post')).toBeHidden();
    }
    expect(await tablet.evaluate(() => window.sent.filter((m) => ['share-taken', 'kid-leave'].includes(m.type)).length)).toBe(4);
    expect(waiting()).toHaveLength(2);
    expect(wire.some((b) => b.includes('GEHEIMER') || b.includes('Film.mp4'))).toBe(false);

    const phone = await papa.open();
    await expect.poll(() => waiting().length, { timeout: 20000 }).toBe(0);
    await openChat(phone);
    await expect(phone.locator('#conv-messages img.chat-file-image')).toBeVisible();
    expect(await phone.locator('#conv-messages img.chat-file-image').evaluate((i) => i.naturalWidth)).toBe(1);
    const loading = phone.evaluate(() => new Promise((r) => { const was = URL.createObjectURL; URL.createObjectURL = (b) => { r(b.arrayBuffer().then((a) => [a.byteLength])); return was.call(URL, b); }; }));
    await phone.getByRole('button', { name: /^Play video Film\.mp4/ }).click();
    await expect(phone.locator('#media-viewer')).toContainText('cannot play'); // it is no real film, and that is said
    const same = await loading;
    expect(same[0]).toBe(film.length);
    expect(tablet.errors.concat(phone.errors)).toEqual([]);
  });
});

test('stickers both ways, and the child sees its post', async ({ browser }, info) => {
  await family(browser, async ({ kid, papa }) => {
    const tablet = await kid.open();
    await tablet.locator('#simple-sticker-btn').click();
    await expect(tablet.locator('.sticker-choice').first()).toBeVisible();
    await tablet.screenshot({ path: info.outputPath('sticker-kind.png') });
    await tablet.getByRole('button', { name: 'Sprüche' }).click();
    await tablet.getByRole('button', { name: 'Hab dich lieb 🥰' }).click();
    await expect(tablet.locator('#kid-post')).toContainText('An wen?');
    await tablet.screenshot({ path: info.outputPath('an-wen.png') });
    await tablet.getByRole('button', { name: 'An Papa schicken' }).click();
    await expect(tablet.locator('#kid-post')).toContainText('Geschickt!');
    await tablet.screenshot({ path: info.outputPath('geschickt.png') });

    const phone = await papa.open();
    await openChat(phone);
    await expect(phone.locator('.chat-msg.peer .sticker-caption')).toHaveText('Hab dich lieb');
    await phone.locator('#msg-sticker-btn').click();
    await phone.screenshot({ path: info.outputPath('sticker-papa.png') });
    await phone.getByRole('button', { name: '🥰', exact: true }).click();
    await expect(phone.locator('#msg-sticker-panel')).toBeHidden();
    await expect(phone.locator('.chat-msg.me .sticker')).toBeVisible();
    await expect(phone.locator('.chat-msg.me:not(.pending)')).toHaveCount(1);

    await tablet.reload();
    await expect(tablet.locator('#simple-post-btn[data-news]')).toBeVisible({ timeout: 20000 });
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post > .sticker')).toHaveText('🥰');
    await tablet.screenshot({ path: info.outputPath('post.png') });
    await tablet.getByRole('button', { name: 'Zurück' }).last().click();
    await expect(tablet.locator('#simple-post-btn[data-news]')).toHaveCount(0);
    await tablet.screenshot({ path: info.outputPath('start.png') });
    expect(tablet.errors.concat(phone.errors)).toEqual([]);
  }, { [PAPA]: 'Papa', [OMA]: 'Oma' });
});

test('grandma writes to the child first: a request, and her message once a grown-up has added her', async ({ browser }) => {
  await family(browser, async ({ kid, join, waiting }) => {
    const oma = await (await join(OMA)).open();
    await oma.locator('#msg-search').fill(KID);
    await oma.locator('#msg-search').press('Enter');
    await oma.locator('#msg-compose-input').fill('Hallo, hier ist Oma!');
    await oma.locator('#msg-compose-input').press('Enter');
    await expect.poll(() => waiting().length, { timeout: 20000 }).toBe(1);

    const tablet = await kid.open();
    await expect.poll(() => waiting().length, { timeout: 20000 }).toBe(0);
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post')).toContainText('Noch keine Post'); // the child sees nothing of a stranger
    await tablet.getByRole('button', { name: 'Zurück' }).last().click();
    await tablet.locator('#simple-exit-btn').click(); // no PIN set in this test
    await tablet.locator('#tab-requests').click();
    await tablet.locator('#requests-list li', { hasText: OMA }).getByRole('button', { name: 'Add' }).click();
    await tablet.locator('#tab-chats').click();
    await tablet.locator(`#contacts-list li[data-email="${OMA}"]`).click();
    await expect(tablet.locator('.chat-msg.peer')).toContainText('Hallo, hier ist Oma!');
    expect(tablet.errors.concat(oma.errors)).toEqual([]);
  });
});

test('somebody who never opened the app: it waits on this device and says so', async ({ browser }) => {
  await family(browser, async ({ kid, waiting }) => {
    const tablet = await kid.open();
    await tablet.locator('#simple-sticker-btn').click();
    await tablet.locator('.sticker-choice').first().click();
    await expect(tablet.locator('#kid-post')).toContainText('Kommt bald an', { timeout: 20000 });
    expect(waiting()).toHaveLength(0);
  }, { [OMA]: 'Oma' });
});

test('the plus in the chat offers camera and attachment; photo and video arrive', async ({ browser }, info) => {
  await family(browser, async ({ kid, papa, waiting }) => {
    await (await kid.open()).close(); // its keys are known now
    await papa.context.grantPermissions(['camera', 'microphone']);
    const phone = await papa.open();
    await phone.setViewportSize({ width: 390, height: 800 });
    await openChat(phone);
    const plus = phone.locator('#msg-attach-btn'), sheet = phone.locator('#action-sheet'), camera = phone.locator('#chat-camera');
    const button = (name) => camera.getByRole('button', { name, exact: true });

    await plus.click();
    await expect(sheet.getByRole('button', { name: 'Camera' })).toBeVisible();
    await phone.waitForTimeout(500); // sliding in
    await phone.screenshot({ path: info.outputPath('plus-menu.png') });
    const chooser = phone.waitForEvent('filechooser');
    await sheet.getByRole('button', { name: 'Attachment' }).click();
    await (await chooser).setFiles({ name: 'Brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    await expect(phone.locator('.chat-msg.me')).toHaveCount(1);

    await plus.click();
    await sheet.getByRole('button', { name: 'Camera' }).click();
    await expect(button('Take a photo')).toBeEnabled();
    await phone.screenshot({ path: info.outputPath('camera.png') });
    await phone.goBack(); // the back gesture closes only the camera
    await expect(camera).toBeHidden();
    await expect(plus).toBeVisible();

    await plus.click();
    await sheet.getByRole('button', { name: 'Camera' }).click();
    await button('Take a photo').click();
    await expect(button('Send')).toBeVisible();
    await phone.screenshot({ path: info.outputPath('review.png') });
    await button('Take again').click();
    await button('Take a photo').click();
    await button('Send').click();
    await expect(camera).toBeHidden();
    await expect(phone.locator('#conv-messages .chat-msg.me img.chat-file-image')).toBeVisible();
    expect(await phone.locator('#conv-messages .chat-msg.me img.chat-file-image').evaluate((i) => i.naturalWidth)).toBeGreaterThan(300);

    await plus.click();
    await sheet.getByRole('button', { name: 'Camera' }).click();
    await button('Record a video').click();
    await phone.waitForTimeout(2500);
    await button('Stop recording').click();
    const taken = camera.locator('video[controls]');
    await expect.poll(() => taken.evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
    await button('Send').click();
    await expect(phone.locator('.chat-msg.me')).toHaveCount(3);
    const mine = phone.locator('.chat-msg.me').last().getByRole('button', { name: /^Play video .*\.(mp4|webm)$/ });
    await mine.click();
    const shown = phone.locator('#media-viewer video');
    await expect.poll(() => shown.evaluate((v) => v.videoWidth > 0 && v.currentTime > 0)).toBe(true); // plays without another tap
    await shown.click();
    await expect(phone.locator('#media-viewer')).toBeVisible();
    await phone.getByRole('button', { name: 'Close' }).click();
    await expect(phone.locator('#media-viewer')).toBeHidden();

    // A ringing call takes the camera away from a screen that only shows it.
    await plus.click();
    await sheet.getByRole('button', { name: 'Camera' }).click();
    await expect(button('Take a photo')).toBeEnabled();
    await phone.evaluate(() => { document.getElementById('incoming-card').hidden = false; });
    await expect(camera).toBeHidden();

    const tablet = await kid.open();
    await tablet.locator('#simple-post-btn').click(); // maybe before anything has come in: then it appears by itself
    await expect(tablet.locator('#kid-post .kid-post-from')).toBeVisible({ timeout: 20000 });
    await expect.poll(() => waiting().length, { timeout: 20000 }).toBe(0);
    await tablet.getByRole('button', { name: 'Zurück' }).click();
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post video')).toBeVisible();
    await expect.poll(() => tablet.locator('#kid-post video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
    await tablet.getByRole('button', { name: 'Älter' }).click();
    await expect.poll(() => tablet.locator('#kid-post img.kid-post-media').evaluate((i) => i.naturalWidth)).toBeGreaterThan(300);
    expect(phone.errors.concat(tablet.errors)).toEqual([]);
  });
});

test('in the app a photo goes to the gallery by itself, a document on a tap', async ({ browser }) => {
  await family(browser, async ({ kid, papa, shared }) => {
    const photo = Buffer.concat([PNG, Buffer.alloc(900 * 1024, 7)]); // more than two pieces
    shared['/shared-by-app/1'] = { type: 'image/png', body: photo };
    const tablet = await kid.open();
    await expect(tablet.locator('#simple-screen')).toBeVisible();
    await share(tablet, { url: '/shared-by-app/1', name: 'Foto.png', size: photo.length });
    await expect(tablet.locator('#kid-post')).toContainText('Geschickt!', { timeout: 20000 });

    await papa.context.addInitScript(() => {
      window.saved = [];
      const answer = (m) => setTimeout(() => window.familyApp.onmessage?.({ data: JSON.stringify(m) }));
      const base = window.familyApp?.postMessage;
      const receive = (text) => {
        base?.(text);
        const m = JSON.parse(text);
        if (m.type === 'hello') answer({ type: 'app', version: '0.6.3', save: true, notify: false });
        if (m.type === 'save') window.saved.push({ name: m.name, mime: m.mime, size: m.size, data: '' });
        if (m.type === 'save-part') window.saved.at(-1).data += m.data;
        if (m.type.startsWith('save')) answer({ type: 'saved', ok: true });
      };
      let app; // the page's own stand-in is set after this script
      Object.defineProperty(window, 'familyApp', { configurable: true, get: () => app, set: () => { app = { postMessage: receive }; } });
    });
    const phone = await papa.open();
    await expect.poll(() => phone.evaluate(() => atob(window.saved[0]?.data || '').length), { timeout: 20000 }).toBe(photo.length);
    expect(await phone.evaluate(() => { const { data, ...rest } = window.saved[0]; return rest; })).toEqual({ name: 'Foto.png', mime: 'image/png', size: photo.length });
    expect(await phone.evaluate(() => atob(window.saved[0].data).charCodeAt(1))).toBe(photo[1]);
    await openChat(phone);
    await phone.locator('#msg-menu-toggle').evaluate((b) => b.click());
    await expect(phone.locator('#app-version')).toHaveText('Familienruf 0.6.3');
    await expect(phone.locator('#app-muted')).toBeVisible();
    await expect(phone.locator('#gallery-toggle')).toBeChecked();
    expect(phone.errors).toEqual([]);
  }, undefined, true);
});

for (const count of [2, 5]) {
  test(`"An wen?" shows every one of ${count} people on the tablet's screen`, async ({ browser }, info) => {
    const names = ['Papa', 'Mama', 'Oma Hannelore', 'Opa', 'Tante Friederike'];
    await family(browser, async ({ kid, shared }) => {
      shared['/shared-by-app/1'] = { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#7ab"/></svg>' };
      const tablet = await kid.open();
      await tablet.setViewportSize({ width: 1100, height: 608 });
      await tablet.addStyleTag({ content: 'html{font-size:130%}' }); // Android's larger font
      await expect(tablet.locator('#simple-screen')).toBeVisible();
      await share(tablet, { url: '/shared-by-app/1', name: 'Foto.svg', size: 100 });
      await expect(tablet.locator('.kid-person')).toHaveCount(count);
      await tablet.locator('.kid-post-media').evaluate((i) => i.decode?.());
      await tablet.screenshot({ path: info.outputPath(`an-wen-${count}.png`) });
      const list = await tablet.locator('.kid-people').boundingBox();
      for (const p of await tablet.locator('.kid-person').all()) {
        const b = await p.boundingBox();
        expect(b.y).toBeGreaterThanOrEqual(list.y - 1);
        expect(b.y + b.height).toBeLessThanOrEqual(Math.min(608, list.y + list.height) + 1);
      }
      const home = await tablet.locator('#kid-post').getByRole('button', { name: 'Zurück' }).boundingBox();
      expect(home.y).toBeGreaterThanOrEqual(list.y + list.height - 1);
      expect(home.y + home.height).toBeLessThanOrEqual(608);
      expect((await tablet.locator('.kid-post-media').boundingBox()).height).toBeGreaterThan(60);
    }, Object.fromEntries(names.slice(0, count).map((n, i) => [`p${i}@x.com`, n])));
  });
}
