// E2E: somebody wants to be a contact, or to be let in at all; and a bridge that has lost what it had in the sync store.
//   npx playwright test requests
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, send, texts } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', AUNT = 'tante@x.com';
const sync = (page) => page.evaluate(async () => (await import('./sync.js')).syncNow());
const fromApp = (page, message) => page.evaluate((m) => window.familyApp.onmessage({ data: JSON.stringify(m) }), message);

test('a contact request stands above the chats with one large button; its push leads there', async ({ browser }) => {
  await world(browser, async (open) => {
    const oma = await open(OMA, [MAMA]), aunt = await open(AUNT, []);
    await oma.setViewportSize({ width: 390, height: 800 });
    await oma.addInitScript(() => { window.familyApp = { postMessage() {} }; });
    await oma.reload();
    await oma.locator('#contacts-list li', { hasText: MAMA }).click();
    await expect(oma.locator('#msg-conversation')).toBeVisible();
    await aunt.evaluate(async ([from, to]) => (await import('./contacts.js')).api('/contact-requests', { body: { fromEmail: from, toEmail: to } }), [AUNT, OMA]);
    await fromApp(oma, { type: 'open', what: 'mail', from: AUNT });
    const row = oma.locator('#waiting-request li');
    await expect(row).toContainText(AUNT);
    await expect(row).toBeInViewport();
    await expect(oma.locator('#requests-badge')).toHaveText('1');
    const add = row.getByRole('button', { name: 'Add' });
    expect((await add.boundingBox()).height).toBeGreaterThanOrEqual(47.9);
    await oma.click('#tab-requests');
    await expect(row).toBeHidden(); // there it is in the list
    await expect(oma.locator('#requests-list li', { hasText: AUNT })).toBeVisible();
    await oma.click('#tab-chats');
    await add.click();
    await expect(oma.locator('#waiting-request')).toBeHidden();
    await expect(oma.locator('#contacts-list li', { hasText: AUNT })).toBeVisible();
    await expect(oma.locator('#requests-badge')).toBeHidden();
    await oma.reload();
    await expect(oma.locator('#contacts-list li', { hasText: AUNT })).toBeVisible();
    await oma.waitForTimeout(500);
    await expect(oma.locator('#waiting-request')).toBeHidden();
    expect(oma.errors).toEqual([]);
  });
});

test('requests for access: the number on the menu button, a word when it fails, and a full list can be cleared', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA]);
    let answer = { json: { requests: [{ email: 'neu@example.org', createdAt: 1 }], full: true } };
    const cleared = [];
    await mama.route('**/api/access-requests', (r) => r.fulfill(answer));
    await mama.route('**/api/access-requests/clear', (r) => { cleared.push(r.request().postData()); answer = { json: { requests: [], full: false } }; return r.fulfill({ json: { ok: true } }); });
    const refresh = () => mama.evaluate(async () => { document.getElementById('access-requests-details').hidden = false; await (await import('./access-requests.js')).refreshAccessRequests(); });
    await refresh();
    await expect(mama.locator('#menu-badge')).toHaveText('1');
    await expect(mama.locator('#msg-menu-toggle')).toHaveAccessibleName('Menu, access requests: 1');
    await mama.click('#msg-menu-toggle');
    await mama.click('#access-requests-details summary');
    const list = mama.locator('#access-requests-list');
    answer = { status: 502, json: { error: 'no' } };
    await refresh();
    await expect(list).toContainText('could not be loaded');
    await expect(list).toContainText('neu@example.org'); // still waiting, as far as anybody knows
    await list.getByRole('button', { name: 'Clear the list' }).click();
    await mama.click('#confirm-overlay-ok');
    await expect(list).toContainText('No pending requests.');
    await expect(mama.locator('#menu-badge')).toBeHidden();
    expect(cleared).toEqual(['{}']);
  });
});

test('asking for access while too many others do: a word about what to do instead', async ({ browser }) => {
  await world(browser, async (open) => {
    const page = await open(PAPA, []);
    await page.route('**/api/access-requests', (r) => r.fulfill({ status: 429, json: { error: 'full', code: 'full' } }));
    await page.goto(new URL('/request-access.html', page.url()).href);
    await page.fill('#request-email', 'neu@example.org');
    await page.click('#request-form button');
    await expect(page.locator('#note')).toContainText('Please contact the person who invited you');
  });
});

test('the bridge has lost the history: the devices send it again, and a paired one still gets everything', async ({ browser }) => {
  await world(browser, async (open) => {
    const phone = await open(MAMA, [PAPA]), computer = await open(MAMA, [PAPA], { identity: await identityOf(phone) });
    await open(PAPA, [MAMA]);
    await send(phone, PAPA, 'von früher');
    await sync(phone);
    // from here on the phone meets another store, as after a restored backup; it is empty until somebody fills it
    const pushed = [], asked = [];
    await phone.route('**/api/sync/push', (r) => { pushed.push(...(r.request().postDataJSON().messages || [])); return r.continue(); });
    await phone.route('**/api/sync/pull**', async (r) => {
      asked.push(new URL(r.request().url()).searchParams.get('since'));
      const answer = await r.fetch();
      return r.fulfill({ response: answer, json: { ...await answer.json(), store: 'another' } });
    });
    await sync(phone);
    expect(asked[0]).not.toBe('0');
    expect(asked[1]).toBe('0'); // at once from the start
    pushed.length = 0;
    await sync(phone);
    expect(pushed).toHaveLength(1);
    pushed.length = asked.length = 0;
    await sync(phone);
    expect(pushed).toEqual([]); // once is enough
    expect(asked).not.toContain('0');
    expect(await texts(phone, PAPA)).toEqual(['von früher']);
    await sync(computer);
    expect(await texts(computer, PAPA)).toEqual(['von früher']);
    expect([...phone.errors, ...computer.errors]).toEqual([]);
  });
});
