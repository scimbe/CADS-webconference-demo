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
      const papaAgain = () => person(browser, PAPA, sites[1].url, { contacts: { [KID]: 'Mia' } });
      await fn({ kid, papa, papaAgain, join, sites, shared, wire, waiting: () => fs.readdirSync(dir).filter((f) => f.endsWith('.bin')) });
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
      await expect(tablet.locator('#kid-post')).toContainText('Sent!', { timeout: 20000 }); // only one person: no question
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

test('Papa is signed in twice, each with an own key: no copy blocks the readable one', async ({ browser }) => {
  await family(browser, async ({ kid, papa, papaAgain, shared, waiting }) => {
    shared['/shared-by-app/1'] = { type: 'image/png', body: PNG };
    const computer = await (await papaAgain()).open();
    const tablet = await kid.open();
    await expect(tablet.locator('#simple-screen')).toBeVisible();
    for (const name of ['Eins.png', 'Zwei.png']) {
      await share(tablet, { url: '/shared-by-app/1', name, size: PNG.length });
      await expect(tablet.locator('#kid-post')).toContainText('Sent!', { timeout: 20000 });
      await expect(tablet.locator('#kid-post')).toBeHidden();
    }
    await computer.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // there is no push in this test
    await openChat(computer);
    await expect(computer.locator('#conv-messages img.chat-file-image')).toHaveCount(2, { timeout: 20000 });
    const sync = (page) => page.evaluate(async () => (await import('./sync.js')).syncNow());
    await sync(computer);
    expect(waiting()).toHaveLength(2); // the phone has not been there yet

    // the phone syncs before it gets its mail: rows with the other key are not taken over
    const phone = await papa.open();
    await phone.route('**/api/mailbox/inbox**', (r) => r.fulfill({ json: { items: [] } }));
    await phone.reload();
    await expect(phone.locator('#messenger-shell')).toBeVisible();
    await sync(phone);
    const rows = () => phone.evaluate(async (KID) => (await (await import('./chat-glue.js')).dialerChatStore.history(KID)).map((m) => !!m.corrupted), KID);
    expect(await rows()).toEqual([]);

    // a phone that took one over with an earlier version: the readable copy replaces it, and the next message follows
    await phone.evaluate(async (PAPA) => {
      const { messages } = await (await fetch(`/api/sync/pull?email=${encodeURIComponent(PAPA)}&since=0`)).json();
      const db = await new Promise((r) => { const q = indexedDB.open('ct-webconference-chat'); q.onsuccess = () => r(q.result); });
      const { rev, ...row } = messages.find((m) => m.fileName === 'Eins.png');
      await new Promise((r) => { const tx = db.transaction('messages', 'readwrite'); tx.objectStore('messages').add({ ...row, peerEmail: row.conversation.split('->')[1], pending: false }); tx.oncomplete = r; });
      db.close();
    }, PAPA);
    await openChat(phone);
    await expect(phone.locator('#conv-messages')).toContainText('could not be decrypted');
    await phone.unroute('**/api/mailbox/inbox**');
    await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(phone.locator('#conv-messages img.chat-file-image')).toHaveCount(2, { timeout: 20000 });
    await expect(phone.locator('#conv-messages')).not.toContainText('could not be decrypted');
    await expect.poll(() => waiting().length).toBe(0);
    expect(await rows()).toEqual([false, false]);
  });
});

// Every sticker of every group that does not fit into its button.
const cutOff = (page) => page.evaluate(() => [...document.querySelectorAll('.sticker-tab')].flatMap((tab) => {
  tab.click();
  return [...document.querySelectorAll('.sticker-choice')].filter((b) => {
    const box = b.getBoundingClientRect();
    return [...b.querySelectorAll('.sticker-picture, .sticker-caption')].some((e) => {
      const range = document.createRange(); range.selectNodeContents(e);
      const r = range.getBoundingClientRect();
      return r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1;
    });
  }).map((b) => b.getAttribute('aria-label'));
}));

test('stickers both ways, and the child sees its post', async ({ browser }, info) => {
  await family(browser, async ({ kid, papa }) => {
    const tablet = await kid.open();
    await tablet.locator('#simple-sticker-btn').click();
    await expect(tablet.locator('.sticker-choice').first()).toBeVisible();
    await tablet.screenshot({ path: info.outputPath('sticker-kind.png') });
    expect(await cutOff(tablet)).toEqual([]);
    await tablet.getByRole('button', { name: 'Sayings' }).click();
    await tablet.getByRole('button', { name: 'Hab dich lieb 🥰' }).click();
    await expect(tablet.locator('#kid-post')).toContainText('Who gets it?');
    await tablet.screenshot({ path: info.outputPath('an-wen.png') });
    await tablet.getByRole('button', { name: 'Send to Papa' }).click();
    await expect(tablet.locator('#kid-post')).toContainText('Sent!');
    await tablet.screenshot({ path: info.outputPath('geschickt.png') });

    const phone = await papa.open();
    await openChat(phone);
    await expect(phone.locator('.chat-msg.peer .sticker-caption')).toHaveText('Hab dich lieb');
    const { width, height } = phone.viewportSize();
    await phone.setViewportSize({ width: 412, height: 915 });
    await phone.locator('#msg-sticker-btn').click();
    await phone.screenshot({ path: info.outputPath('sticker-papa.png') });
    expect(await cutOff(phone)).toEqual([]);
    await phone.setViewportSize({ width, height });
    await phone.locator('.sticker-tab').first().click();
    await phone.getByRole('button', { name: '🥰', exact: true }).click();
    await expect(phone.locator('#msg-sticker-panel')).toBeHidden();
    await expect(phone.locator('.chat-msg.me .sticker')).toBeVisible();
    await expect(phone.locator('.chat-msg.me:not(.pending)')).toHaveCount(1);

    await tablet.reload();
    await expect(tablet.locator('#simple-post-btn[data-news]')).toBeVisible({ timeout: 20000 });
    // Waiting post may hop for a moment, never for hours: each frame costs the tablet power and speed.
    const moving = () => tablet.evaluate(() => document.getAnimations().filter((x) => x.playState === 'running').map((x) => `${x.animationName} ${x.effect.target.id || x.effect.target.className}`));
    await expect.poll(moving).not.toEqual([]);
    await expect.poll(moving, { timeout: 9000 }).toEqual([]);
    await expect(tablet.locator('#simple-post-btn[data-news]')).toBeVisible();
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post > .sticker')).toHaveText('🥰');
    await tablet.screenshot({ path: info.outputPath('post.png') });
    await tablet.getByRole('button', { name: 'Back' }).last().click();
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
    await expect(tablet.locator('#kid-post')).toContainText('No mail yet'); // the child sees nothing of a stranger
    await tablet.getByRole('button', { name: 'Back' }).last().click();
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
    await expect(tablet.locator('#kid-post')).toContainText('Will arrive soon', { timeout: 20000 });
    expect(waiting()).toHaveLength(0);
  }, { [OMA]: 'Oma' });
});

test('a film of 3 MB reaches both paired devices, a text comes once', async ({ browser }) => {
  await family(browser, async ({ kid, papa, papaAgain, shared, waiting }) => {
    const film = Buffer.alloc(3 * 1024 * 1024, 'FILM ');
    shared['/shared-by-app/1'] = { type: 'video/mp4', body: film };
    const first = await papa.open();
    const keys = await first.evaluate(async () => (await import('./identity.js')).loadOrCreateIdentity('papa@x.com'));
    const second = await papaAgain();
    let tablet2 = await second.open(); // paired: the same keys on both
    await tablet2.evaluate(async (k) => { const i = await import('./identity.js'); await i.saveStoredIdentity(i.storageKeyFor('papa@x.com'), k); }, keys);
    await tablet2.close();
    await first.close();
    tablet2 = await second.open();
    await expect(tablet2.locator('#contacts-list li[data-email]')).toBeVisible();
    await tablet2.close();
    const phone0 = await papa.open();
    await expect(phone0.locator('#contacts-list li[data-email]')).toBeVisible();
    await phone0.close();

    const child = await kid.open();
    await expect(child.locator('#simple-screen')).toBeVisible();
    await share(child, { url: '/shared-by-app/1', name: 'Film.mp4', size: film.length });
    await expect(child.locator('#kid-post')).toContainText('Sent!', { timeout: 20000 });
    for (const device of [papa, second]) {
      const page = await device.open();
      await openChat(page);
      await expect(page.getByRole('button', { name: /^Play video Film\.mp4/ })).toHaveCount(1, { timeout: 20000 });
      expect(page.errors).toEqual([]);
      await page.waitForTimeout(500);
      if (device === papa) expect(waiting().length).toBeGreaterThan(0);
    }
  });
});

test('a new device and an unsigned message get one quiet line, nothing is held back', async ({ browser }) => {
  await family(browser, async ({ kid, papa, sites, shared }) => {
    const NEW = 'is using a new device', DOUBT = 'not certain that this really came from';
    shared['/shared-by-app/1'] = { type: 'image/png', body: PNG };
    await (await papa.open()).close(); // Papa's keys are known now
    const tablet = await kid.open();
    await expect(tablet.locator('#simple-screen')).toBeVisible();
    await share(tablet, { url: '/shared-by-app/1', name: 'Foto.png', size: PNG.length });
    await expect(tablet.locator('#kid-post')).toContainText('Sent!', { timeout: 20000 });
    const phone = await papa.open();
    await openChat(phone);
    const note = phone.locator('.peer-note'), pictures = phone.locator('#conv-messages img.chat-file-image');
    await expect(pictures).toHaveCount(1, { timeout: 20000 });
    await expect(note).toHaveCount(0); // the first keys are taken as they are

    // Somebody has the child's login, but not its keys: a new tablet, or the server itself.
    const other = await (await person(browser, KID, sites[0].url, { contacts: { [PAPA]: 'Papa' } })).open();
    await other.evaluate(async (to) => {
      const { loadOrCreateIdentity } = await import('./identity.js');
      const { sendMail } = await import('./mailbox.js');
      await sendMail(await loadOrCreateIdentity('kind@x.com'), to, { seq: 5000000001, text: 'vom neuen Tablet' });
    }, PAPA);
    const look = () => phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await look();
    await expect(phone.locator('.chat-msg.peer').last()).toContainText('vom neuen Tablet');
    await expect(note).toHaveCount(1);
    await expect(note).toContainText(`Mia ${NEW}`);
    await openChat(phone);
    await expect(note).toHaveCount(0); // said once

    // Not signed, or signed for somebody else: arrives as well, with a doubt.
    for (const [seq, proof] of [[5000000002, 'none'], [5000000003, 'wrong']]) {
      await other.evaluate(async ({ to, seq, proof }) => {
        const wasm = await import('./pkg/ct_agent_wasm.js');
        const own = wasm.NoiseHandshake.prototype.writeMessage;
        wasm.NoiseHandshake.prototype.writeMessage = function (bytes) {
          const header = JSON.parse(new TextDecoder().decode(bytes));
          if (proof === 'none') delete header.proof; else header.proof.sig = header.proof.sig.replace(/^../, (x) => (x === '00' ? '11' : '00'));
          return own.call(this, new TextEncoder().encode(JSON.stringify(header)));
        };
        const { loadOrCreateIdentity } = await import('./identity.js');
        const { sendMail } = await import('./mailbox.js');
        await sendMail(await loadOrCreateIdentity('kind@x.com'), to, { seq, text: `Nummer ${seq}` });
        wasm.NoiseHandshake.prototype.writeMessage = own;
      }, { to: PAPA, seq, proof });
      await look();
      await expect(phone.locator('.chat-msg.peer', { hasText: `Nummer ${seq}` })).toBeVisible();
      await expect(note.last()).toContainText(DOUBT);
      await openChat(phone);
      await expect(note).toHaveCount(0);
    }
    expect(phone.errors.concat(tablet.errors)).toEqual([]);
  });
});

test('calls: both sides know each other again, somebody in between is noticed', async ({ browser }) => {
  await family(browser, async ({ papa }) => {
    const page = await papa.open();
    const notes = await page.evaluate(async () => {
      const wasm = await import('./pkg/ct_agent_wasm.js');
      const { WsByteStream } = await import('./call-transport-shared.js');
      const { noiseHandshake, signAs, takeNote } = await import('./peer-keys.js');
      const device = (email) => {
        const h = wasm.generate_holder_identity(), n = wasm.generate_noise_identity();
        return { email, holderPub: h.public_hex, holderPriv: h.private_hex, noisePub: n.public_hex, noisePriv: n.private_hex };
      };
      const wire = () => {
        const ends = [new EventTarget(), new EventTarget()];
        ends.forEach((end, i) => Object.assign(end, { readyState: 1, bufferedAmount: 0, close() {}, send(data) {
          const bytes = new Uint8Array(data).slice().buffer;
          setTimeout(() => { const e = new MessageEvent('message', { data: bytes }); ends[1 - i].onmessage?.(e); ends[1 - i].dispatchEvent(e); });
        } }));
        return ends.map((end) => new WsByteStream(end));
      };
      // signs: false is an older client, which has nothing to sign with
      const call = async (caller, callee, { signs = true } = {}) => {
        const [a, b] = wire();
        signAs(signs ? caller : null);
        const one = noiseHandshake(a, { peerNoiseHex: callee.noisePub, noisePrivHex: caller.noisePriv, isCaller: true, peerEmail: callee.email });
        signAs(callee);
        const two = noiseHandshake(b, { peerNoiseHex: caller.noisePub, noisePrivHex: callee.noisePriv, isCaller: false, peerEmail: caller.email });
        const [x, y] = await Promise.all([one, two]);
        if (new TextDecoder().decode(y.decrypt(x.encrypt(new TextEncoder().encode('hallo')))) !== 'hallo') throw new Error('no channel');
        await new Promise((r) => setTimeout(r, 200));
        return [takeNote(caller.email, callee.email), takeNote(callee.email, caller.email)];
      };
      const oma = device('oma@x.com'), mia = device('mia@x.com');
      return {
        first: await call(oma, mia), again: await call(oma, mia), back: await call(mia, oma),
        unsigned: await call(oma, mia, { signs: false }),
        newPhone: await call(device('oma@x.com'), mia), between: await call(oma, device('mia@x.com')),
      };
    });
    expect(notes).toEqual({
      first: [null, null], again: [null, null], back: [null, null], unsigned: [null, 'unproven'], newPhone: [null, 'new'], between: ['new', null],
    });
  });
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
    await tablet.getByRole('button', { name: 'Back' }).click();
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post video')).toBeVisible();
    await expect.poll(() => tablet.locator('#kid-post video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
    await tablet.getByRole('button', { name: 'Older' }).click();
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
    await expect(tablet.locator('#kid-post')).toContainText('Sent!', { timeout: 20000 });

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
    await expect(phone.locator('.msg-list-pane .silent-banner')).toBeVisible();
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
      const home = await tablet.locator('#kid-post').getByRole('button', { name: 'Back' }).boundingBox();
      expect(home.y).toBeGreaterThanOrEqual(list.y + list.height - 1);
      expect(home.y + home.height).toBeLessThanOrEqual(608);
      expect((await tablet.locator('.kid-post-media').boundingBox()).height).toBeGreaterThan(60);
    }, Object.fromEntries(names.slice(0, count).map((n, i) => [`p${i}@x.com`, n])));
  });
}

// ---- The card with what Mama or Papa have just sent

const tell = async (page, message) => {
  await page.waitForFunction(() => window.familyApp.onmessage);
  await page.evaluate((m) => window.familyApp.onmessage({ data: JSON.stringify(m) }), message);
};
const told = (page, type) => page.evaluate((t) => window.sent.filter((m) => m.type === t), type);
const write = async (page, ...texts) => {
  for (const text of texts) { await page.locator('#msg-compose-input').fill(text); await page.locator('#msg-compose-input').press('Enter'); }
  await expect(page.locator('.chat-msg.me:not(.pending)').filter({ hasText: texts.at(-1) })).toBeVisible({ timeout: 20000 });
};
// These sites have no socket that says "mail", so the page is told to look. `away`: it is off the screen when the answer comes.
const look = (page, away = false) => page.evaluate((off) => {
  delete document.hidden;
  document.dispatchEvent(new Event('visibilitychange'));
  if (off) Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
}, away);
// As a grown-up does it in the contact's menu.
const wantCards = (page, from = PAPA) => page.evaluate(([me, who]) => localStorage.setItem(`ct-webconference-cards:${me}`, JSON.stringify({ [who]: 1 })), [KID, from]);
const waitingCards = (page) => page.evaluate((me) => JSON.parse(localStorage.getItem(`ct-webconference-cards-waiting:${me}`) || '[]').length, KID);

test('a card shows Papa\'s message once, over the start page, until it is put away', async ({ browser }, info) => {
  await family(browser, async ({ kid, papa }) => {
    const tablet = await kid.open();
    await wantCards(tablet);
    const phone = await papa.open();
    await openChat(phone);
    await write(phone, 'Gute Nacht, mein Schatz. Ich bin gleich zu Hause!');
    await look(tablet);
    const card = tablet.locator('#kid-post.kid-note');
    await expect(card).toContainText('Gute Nacht, mein Schatz', { timeout: 20000 });
    await expect(card).toContainText('Papa');
    await expect(card.getByRole('button')).toHaveCount(1); // only an app that says so reads aloud
    await tell(tablet, { type: 'can-speak' });
    await card.getByRole('button', { name: 'Read aloud' }).click();
    expect((await told(tablet, 'speak')).at(-1).text).toBe('Gute Nacht, mein Schatz. Ich bin gleich zu Hause!');
    expect(await cutOff(tablet)).toEqual([]);
    await tablet.screenshot({ path: info.outputPath('karte.png') });
    await card.getByRole('button', { name: 'Put away' }).click();
    await expect(tablet.locator('#kid-post')).toBeHidden();
    expect((await told(tablet, 'speak')).at(-1).text).toBe('');
    expect(await told(tablet, 'kid-leave')).toEqual([]); // the child was here anyway
    expect((await told(tablet, 'cards')).at(-1).waiting).toBe(false);
    await tablet.reload();
    await expect(tablet.locator('#simple-post-btn[data-news]')).toBeVisible();
    await tablet.waitForTimeout(2000);
    await expect(tablet.locator('#kid-post')).toBeHidden();
    await tablet.locator('#simple-post-btn').click();
    await expect(tablet.locator('#kid-post')).toContainText('Gute Nacht'); // it stays in the post
    expect(tablet.errors.concat(phone.errors)).toEqual([]);
  });
});

test('the app comes up for a card and goes back to the home page after the last one', async ({ browser }, info) => {
  await family(browser, async ({ kid, papa }) => {
    const before = await kid.open();
    await wantCards(before);
    await before.close();
    const phone = await papa.open();
    await openChat(phone);
    await write(phone, 'eins');
    await phone.locator('#msg-attach-input').setInputFiles({ name: 'bild.png', mimeType: 'image/png', buffer: PNG });
    await expect(phone.locator('.chat-msg.me:not(.pending)')).toHaveCount(2, { timeout: 20000 });
    const tablet = await kid.open();
    await tell(tablet, { type: 'open', what: 'card' });
    const card = tablet.locator('#kid-post.kid-note');
    await expect(card).toContainText('eins', { timeout: 20000 });
    await expect.poll(() => waitingCards(tablet)).toBe(2);
    await card.getByRole('button', { name: 'Put away' }).click();
    await expect(card.locator('img.kid-post-media')).toBeVisible();
    await tablet.screenshot({ path: info.outputPath('karte-bild.png') });
    expect(await told(tablet, 'kid-leave')).toEqual([]);
    await card.getByRole('button', { name: 'Put away' }).click();
    await expect.poll(() => told(tablet, 'kid-leave')).toHaveLength(1);
    await tell(tablet, { type: 'open', what: 'card' }); // nothing left: back at once, without a card
    await expect.poll(() => told(tablet, 'kid-leave')).toHaveLength(2);
    await expect(tablet.locator('#kid-post')).toBeHidden();
  });
});

test('a card waits while the page is hidden or the mirror is open, and gives way to it', async ({ browser }) => {
  await family(browser, async ({ kid, papa }) => {
    const tablet = await kid.open();
    await wantCards(tablet);
    const phone = await papa.open();
    await openChat(phone);
    await tell(tablet, { type: 'open', what: 'mirror' });
    await expect(tablet.locator('#kid-stage')).toBeVisible();
    await write(phone, 'hallo');
    await look(tablet);
    await expect.poll(async () => (await told(tablet, 'cards')).at(-1)?.waiting, { timeout: 20000 }).toBe(true);
    await expect(tablet.locator('#kid-post')).toBeHidden();
    await tablet.locator('#kid-stage').getByRole('button', { name: 'Back' }).click();
    await tell(tablet, { type: 'open', what: 'card' });
    await expect(tablet.locator('#kid-post.kid-note')).toContainText('hallo');
    await tell(tablet, { type: 'open', what: 'mirror' });
    await expect(tablet.locator('#kid-post')).toBeHidden();
    await expect(tablet.locator('#kid-stage')).toBeVisible();
    expect(await waitingCards(tablet)).toBe(1); // not put away, so it comes again
    await tablet.locator('#kid-stage').getByRole('button', { name: 'Back' }).click();
    await write(phone, 'noch da?');
    await look(tablet, true);
    await expect.poll(() => waitingCards(tablet), { timeout: 20000 }).toBe(2);
    await expect(tablet.locator('#kid-post')).toBeHidden();
    await look(tablet);
    await expect(tablet.locator('#kid-post.kid-note')).toContainText('hallo');
  });
});

test('many at once: the newest alone; and no card from anybody else', async ({ browser }) => {
  await family(browser, async ({ kid, papa }) => {
    const tablet = await kid.open();
    await wantCards(tablet);
    const phone = await papa.open();
    await openChat(phone);
    await write(phone, ...[1, 2, 3, 4, 5].map((n) => `Nachricht ${n}`));
    await look(tablet, true);
    await expect.poll(() => waitingCards(tablet), { timeout: 20000 }).toBe(5);
    await tell(tablet, { type: 'open', what: 'card' });
    const card = tablet.locator('#kid-post.kid-note');
    await expect(card).toContainText('Nachricht 5');
    await expect(card).toContainText('There is more');
    await card.getByRole('button', { name: 'Put away' }).click();
    await expect.poll(() => told(tablet, 'kid-leave')).toHaveLength(1);
    expect(await waitingCards(tablet)).toBe(0);
    await tablet.locator('#simple-post-btn').click();
    await tablet.locator('#kid-post').getByRole('button', { name: 'Back' }).last().click();
    await expect(tablet.locator('#simple-post-btn[data-news]')).toHaveCount(0);
    await wantCards(tablet, OMA);
    await write(phone, 'Nachricht 6');
    await look(tablet);
    await expect(tablet.locator('#simple-post-btn[data-news]')).toBeVisible({ timeout: 20000 });
    await tablet.waitForTimeout(1500);
    await expect(tablet.locator('#kid-post')).toBeHidden();
    expect(await waitingCards(tablet)).toBe(0);
  });
});
