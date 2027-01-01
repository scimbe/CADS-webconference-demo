// German for a German browser, the first start, connecting a second device, signing out, and links from strangers.
//   npx playwright test texts
import { test, expect } from '@playwright/test';
import { startHarness } from './harness.mjs';

const ME = 'tester@example.org';
let h;
test.beforeAll(async () => { h = await startHarness(); });
test.afterAll(async () => { await h?.close(); });
test.beforeEach(() => { h.config.signedIn = true; h.config.confirmLinks = false; });
test.use({
  viewport: { width: 393, height: 780 }, locale: 'de-DE',
  launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});
const start = () => `https://localhost:${h.port}/`;
const ok = (page) => page.locator('#confirm-overlay-ok');
const cancel = (page) => page.locator('#confirm-overlay-cancel');
const stored = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ct-webconference-identity:')).length);

test('a login is needed: one sentence and one large button', async ({ page }) => {
  h.config.signedIn = false;
  await page.goto(start());
  await expect(page.locator('#id-gate-required')).toContainText('Willkommen beim Familienruf. Bitte einmal anmelden.');
  expect(await page.locator('html').getAttribute('lang')).toBe('de');
  expect((await page.locator('#id-gate-login-btn').boundingBox()).height).toBeGreaterThanOrEqual(60);
  for (const gone of ['#site-hero', '#id-entry', '#why-different', '.support-note', '#setup-screen h1']) await expect(page.locator(gone)).toBeHidden();
  await expect(page.getByText('Impressum')).toBeVisible();
  await page.goto(`${start()}request-access.html`);
  await expect(page.locator('h1')).toHaveText('Zugang zum Familienruf anfragen');
});

test('another language gets the English page', async ({ browser }) => {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' })).newPage();
  await page.goto(start());
  await expect(ok(page)).toHaveText('Start fresh on this device');
  expect(await page.locator('html').getAttribute('lang')).toBe('en');
  await page.context().close();
});

test('signing out asks first', async ({ page }) => {
  await page.route('https://bunsenbrenner.org/**', (r) => r.fulfill({ body: 'signed out' }));
  await page.goto(start());
  await expect(page.locator('#id-entry')).toBeHidden(); // signed in already: no question for the address
  await expect(ok(page)).toBeVisible();
  for (const gone of ['#site-hero', '#why-different', '.support-note', '#setup-screen h1']) await expect(page.locator(gone)).toBeHidden(); // one question, nothing else behind it
  await expect(page.getByText('Impressum')).toBeVisible();
  await ok(page).click();
  await expect(page.locator('#messenger-shell')).toBeVisible();
  await page.click('#msg-menu-toggle');
  await page.locator('#logout-link').click();
  await expect(page.locator('#confirm-overlay')).toContainText('für immer weg');
  await cancel(page).click();
  expect(await stored(page)).toBe(1);
  await page.locator('#logout-link').click();
  await ok(page).click();
  await page.waitForURL('https://bunsenbrenner.org/portal/logout');
  await page.goto(start());
  expect(await stored(page)).toBe(0);
});

test('buttons are large enough for an unsteady finger', async ({ page }) => {
  await page.goto(start());
  await ok(page).click();
  await expect(page.locator('#messenger-shell')).toBeVisible();
  const banner = await page.evaluate(() => {
    const e = document.getElementById('conn-trouble-banner');
    e.hidden = false;
    return e.offsetHeight;
  });
  expect(banner).toBeGreaterThan(20);
  expect(banner).toBeLessThan(120); // the contacts stay in sight
  for (const id of ['#msg-menu-toggle', '#tab-chats', '#tab-requests', '#new-group-btn', '#msg-search']) expect((await page.locator(id).boundingBox()).height).toBeGreaterThanOrEqual(48);

  const OMA = 'oma@example.org';
  await page.evaluate(async (OMA) => {
    (await import('/contacts.js')).myContacts.add(OMA);
    const { openConversation, appendConvMessage } = await import('/messenger-ui.js');
    await openConversation(OMA);
    appendConvMessage({ from: 'peer', kind: 'file', fileName: 'Brief.pdf', fileMimeType: 'application/pdf', fileSize: 9, blob: new Blob(['x']) });
  }, OMA);
  const size = (s) => page.locator(s).first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  for (const s of ['#conv-status', '.chat-msg .meta', '.msg-row-preview', '.chat-file-size']) expect(await size(s), s).toBeGreaterThanOrEqual(14);
  for (const s of ['#msg-search', '#msg-compose-input']) expect(await size(s), s).toBeGreaterThanOrEqual(16);
  for (const s of ['.chat-file-link', '#msg-compose-form [type=submit]', '#msg-compose-input']) expect((await page.locator(s).first().boundingBox()).height, s).toBeGreaterThanOrEqual(48);
  await expect(page.locator('#call-note')).toHaveAttribute('role', 'status');
});

test('locking a device asks first', async ({ page }) => {
  let locked = 0;
  await page.route('**/api/device/list', (r) => r.fulfill({ json: { devices: locked ? [] : [{ id: '1', name: 'Tablet', email: ME, app: '0.6.4', lastUsedAt: 0 }, { id: '2', name: 'Handy', email: ME, lastUsedAt: 0 }] } }));
  await page.route('**/api/device/revoke', (r) => { locked++; return r.fulfill({ json: { ok: true } }); });
  await page.goto(start());
  await ok(page).click();
  await page.click('#msg-menu-toggle');
  await page.click('#devices-details summary');
  const rows = page.locator('#devices-list .msg-row-body');
  await expect(rows.first()).toContainText(`Tablet · ${ME} · Familienruf 0.6.4 · zuletzt benutzt`);
  await expect(rows.last()).toContainText(`Handy · ${ME} · zuletzt benutzt`); // nothing is claimed about it
  const lock = page.locator('#devices-list button').first();
  await lock.click();
  await expect(page.locator('#confirm-overlay-title')).toHaveText('Tablet sperren?');
  await cancel(page).click();
  expect(locked).toBe(0);
  await lock.click();
  await ok(page).click();
  await expect(page.locator('#devices-list')).toHaveText('Keine Geräte.');
  expect(locked).toBe(1);
});

// A bridge for two devices; swapKey: it puts its own key in place of the new device's.
async function pairing(browser, { swapKey = false } = {}) {
  const offers = new Map();
  const seen = { delivered: 0 };
  const devices = [];
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE' });
    await context.route('**/api/pair/**', async (route) => {
      const url = new URL(route.request().url());
      const body = route.request().postDataJSON();
      const offer = offers.get(body?.code ?? url.searchParams.get('code'));
      const answer = (json) => route.fulfill({ json });
      if (url.pathname.endsWith('/offer')) { offers.set(body.code, { ...body }); return answer({ ok: true }); }
      if (url.pathname.endsWith('/lookup')) return answer(offer ? { tempPubKeyJwk: swapKey ? seen.foreignKey : offer.tempPubKeyJwk } : { error: 'no such pending pairing code' });
      if (url.pathname.endsWith('/deliver')) { seen.delivered++; seen.size = route.request().postData().length; offer.result = body; return answer({ ok: true }); }
      return answer(offer?.result ? { ready: true, ...offer.result } : { ready: false });
    });
    const page = await context.newPage();
    await page.goto(start());
    devices.push(page);
  }
  const [old, fresh] = devices;
  await ok(old).click();
  await expect(old.locator('#messenger-shell')).toBeVisible();
  seen.foreignKey = await old.evaluate(async () => crypto.subtle.exportKey('jwk', (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])).publicKey));
  const key = (page) => page.evaluate(async (me) => (await (await import('/identity.js')).loadStoredIdentity((await import('/identity.js')).storageKeyFor(me)))?.holderPriv, ME);
  const type = async (code) => {
    old.once('dialog', (d) => d.accept(code));
    await old.evaluate(() => document.getElementById('pair-device-btn').click());
  };
  return { old, fresh, seen, key, type, close: () => Promise.all(devices.map((p) => p.context().close())) };
}
const codeOn = async (page) => {
  await expect(page.locator('#confirm-overlay-body')).toContainText('Weiteres Gerät hinzufügen');
  return (await page.locator('#confirm-overlay-body').textContent()).slice(0, 8);
};

test('a second device: the code stays on the screen, and it goes on by itself', async ({ browser }) => {
  const p = await pairing(browser);
  await cancel(p.fresh).click();
  const first = await codeOn(p.fresh);
  await cancel(p.fresh).click(); // back to the question, and nothing was created
  await expect(ok(p.fresh)).toHaveText('Neu beginnen');
  expect(await stored(p.fresh)).toBe(0);

  await cancel(p.fresh).click();
  const code = await codeOn(p.fresh);
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  expect(code).not.toBe(first);
  await expect(ok(p.fresh)).toBeHidden();
  // the names, pinned people and photos come along, but nothing that is set on the new device already is replaced
  await p.old.evaluate(async (me) => {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`; g.fillRect(Math.random() * 256, Math.random() * 256, 9, 9); }
    const people = [...Array(20).keys()].map((i) => `p${i}@example.org`);
    const { nameMapFor, localSetFor } = await import('/contacts.js');
    const { photosFor } = await import('/kid-store.js');
    for (const who of people) { nameMapFor(me).set(who, `Name ${who}`); photosFor(me).set(who, c.toDataURL('image/jpeg')); }
    localSetFor('simple-pins', me).add('p7@example.org');
    localSetFor('simple-pins', me).add(`group:${'a'.repeat(32)}`); // stays here: a child's tablet asks for itself
  }, ME);
  await p.fresh.evaluate((me) => localStorage.setItem(`ct-webconference-names:${me}`, JSON.stringify({ 'p1@example.org': 'Tante' })), ME);
  await p.type(code.toLowerCase());
  await expect(p.fresh.locator('#messenger-shell')).toBeVisible({ timeout: 15000 });
  const came = await p.fresh.evaluate(async (me) => {
    const { nameMapFor, localSetFor } = await import('/contacts.js');
    const { photosFor } = await import('/kid-store.js');
    const { loadStoredIdentity, storageKeyFor } = await import('/identity.js');
    return { names: ['p1@example.org', 'p2@example.org'].map((e) => nameMapFor(me).get(e)), pins: localSetFor('simple-pins', me).all(), photos: Object.keys(photosFor(me).all()), identity: Object.keys(await loadStoredIdentity(storageKeyFor(me))) };
  }, ME);
  expect(came).toMatchObject({ names: ['Tante', 'Name p2@example.org'], pins: ['p7@example.org'] });
  expect(came.photos).toContain('p7@example.org'); // pinned people first, the rest as far as it fits
  expect(came.identity).not.toContain('along');
  expect(p.seen.size).toBeLessThan(65_536); // more than that the bridge does not take
  await expect(p.fresh.locator('#confirm-overlay')).toBeHidden();
  await expect(p.old.locator('#confirm-overlay')).toContainText('Geschafft!');
  expect(await p.key(p.fresh)).toBe(await p.key(p.old));
  await p.close();
});

test('a bridge that puts its own key in place of the new device gets nothing', async ({ browser }) => {
  const p = await pairing(browser, { swapKey: true });
  await cancel(p.fresh).click();
  await p.type(await codeOn(p.fresh));
  await expect(p.old.locator('#confirm-overlay')).toContainText('Das hat nicht geklappt', { timeout: 15000 });
  expect(p.seen.delivered).toBe(0);
  await p.close();
});

test('a link from somebody else: no camera without a yes, and no borrowed name', async ({ page }) => {
  await page.addInitScript(() => {
    window.asked = 0;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => { window.asked++; return real(c); };
  });
  const link = `${(await h.newCall()).callee}&peerEmail=oma%40example.org`;
  const joins = h.stats.joins;
  await page.goto(link);
  await expect(page.locator('#confirm-overlay')).toContainText('An diesem Anruf teilnehmen?');
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.asked)).toBe(0);
  expect(h.stats.joins).toBe(joins);
  await cancel(page).click();
  await expect(page).not.toHaveURL(/grant=/);
  await expect(ok(page)).toHaveText('Neu beginnen'); // the start page

  await page.goto(link);
  await ok(page).click();
  await expect(page.locator('#call-screen')).toBeVisible();
  await expect(page.locator('#connecting-banner-text')).toHaveText('Verbinde…');
  await expect(page.locator('#status-text')).toHaveText('Verbinde…');
  await expect(page.locator('#transport-badge')).toBeHidden();
  expect(await page.locator('#status-pill').evaluate((e) => getComputedStyle(e).color)).toBe('rgb(238, 241, 247)');
  await expect(page.locator('body')).not.toContainText('oma@example.org');
});

test('a call started on this page goes on without a question', async ({ page }) => {
  await page.goto(start());
  await ok(page).click();
  await expect(page.locator('#messenger-shell')).toBeVisible();
  const { caller } = await h.newCall();
  await page.evaluate((me) => {
    sessionStorage.setItem('ct-webconference-call-emails', JSON.stringify({ myEmail: me, peerEmail: 'oma@example.org' }));
    localStorage.setItem(`ct-webconference-names:${me}`, JSON.stringify({ 'oma@example.org': 'Oma' }));
  }, ME);
  await page.goto(caller);
  await expect(page.locator('#connecting-banner-text')).toHaveText('Verbinde mit Oma…');
  await expect(page.locator('#confirm-overlay')).toBeHidden();
});
