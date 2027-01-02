// E2E: how many messages are new, and where a chat opens. Real clients, a real bridge process, the real encryption.
//   npx playwright test e2e/unread.spec
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, pickUp, send } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const PAPA = 'papa@x.com', OMA = 'oma@x.com';
const refresh = (page) => page.evaluate(async () => (await import('./contacts.js')).refreshContacts());
const openChat = (page, email) => page.evaluate(async (e) => (await import('./messenger-ui.js')).openConversation(e), email);
const closeChat = (page) => page.evaluate(async () => (await import('./messenger-ui.js')).closeConversation());
const weight = (row) => row.locator('.msg-row-name').evaluate((e) => Number(getComputedStyle(e).fontWeight));
const pane = (page) => page.locator('#conv-messages');
const toEnd = (page) => pane(page).evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
const grow = (page, text) => pane(page).evaluate((e, t) => { [...e.querySelectorAll('.chat-msg')].find((b) => b.textContent.includes(t)).style.minHeight = '500px'; }, text);
// how far below the top of the pane
const top = (page, selector) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top - document.getElementById('conv-messages').getBoundingClientRect().top, selector);
const hide = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const say = async (from, to, toEmail, texts) => { for (const text of texts) await send(from, toEmail, text); await pickUp(to); };
const lines = (name, n) => Array.from({ length: n }, (_, i) => `${name} ${i + 1}`);

test('the list counts what is new, and a name without anything new is not bold', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    const row = papa.locator('#contacts-list li[data-email]');
    await refresh(papa);
    const normal = await weight(row);
    await expect(row.locator('.msg-row-count')).toHaveCount(0);
    await say(oma, papa, PAPA, ['eins']);
    await refresh(papa);
    await expect(row.locator('.msg-row-count')).toHaveText('1');
    await say(oma, papa, PAPA, ['zwei', 'drei']);
    await refresh(papa);
    await expect(row.locator('.msg-row-count')).toHaveText('3');
    expect(await weight(row)).toBeGreaterThan(normal + 200);

    await openChat(papa, OMA);
    await refresh(papa);
    await expect(row.locator('.msg-row-count')).toHaveCount(0);
    expect(await weight(row)).toBe(normal);
    await closeChat(papa);
    await say(oma, papa, PAPA, ['vier']);
    await refresh(papa);
    await expect(row.locator('.msg-row-count')).toHaveText('1');
  });
});

test('in a group too', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    const address = await oma.evaluate(async (m) => (await (await import('./groups.js')).createGroup({ name: 'Familie', emoji: '👪', members: [m] })).address, PAPA);
    await pickUp(papa);
    await refresh(papa); // what is older than the first look at the list counts as read
    await say(oma, papa, address, ['eins', 'zwei']);
    await refresh(papa);
    await expect(papa.locator('#contacts-list li', { hasText: 'Familie' }).locator('.msg-row-count')).toHaveText('2');
  });
});

test('a chat opens where the new messages begin, and stays there while pictures load', async ({ browser }) => {
  test.setTimeout(90000);
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await say(oma, papa, PAPA, lines('alt', 20));
    await openChat(papa, OMA);
    await refresh(papa);
    await closeChat(papa);
    await say(oma, papa, PAPA, lines('neu', 20));

    await openChat(papa, OMA);
    await expect(papa.locator('.msg-new')).toHaveCount(1);
    expect(await papa.locator('.msg-new').evaluate((e) => [e.previousElementSibling.querySelector('.text').textContent, e.nextElementSibling.querySelector('.text').textContent])).toEqual(['alt 20', 'neu 1']);
    const place = await top(papa, '.msg-new');
    expect(place).toBeGreaterThan(0);
    expect(place).toBeLessThan(await pane(papa).evaluate((e) => e.clientHeight / 2));
    await grow(papa, 'alt 3'); await grow(papa, 'neu 4');
    await papa.waitForTimeout(300);
    expect(Math.abs(await top(papa, '.msg-new') - place)).toBeLessThan(3);
    await say(oma, papa, PAPA, ['noch eine']); // does not pull somebody away who is still reading
    expect(Math.abs(await top(papa, '.msg-new') - place)).toBeLessThan(3);
    await send(papa, OMA, 'Antwort');
    await expect(papa.locator('.msg-new')).toHaveCount(0);
    expect(await toEnd(papa)).toBeLessThan(8);

    // nothing new: the end, also when a picture grows there, until somebody scrolls
    await refresh(papa); await closeChat(papa); await openChat(papa, OMA);
    await expect(papa.locator('.msg-new')).toHaveCount(0);
    await grow(papa, 'Antwort');
    await expect.poll(() => toEnd(papa)).toBeLessThan(8);
    await pane(papa).hover();
    await papa.mouse.wheel(0, -900);
    await expect.poll(() => toEnd(papa)).toBeGreaterThan(600);
    const far = await toEnd(papa);
    await grow(papa, 'noch eine');
    await papa.waitForTimeout(300);
    expect(await toEnd(papa)).toBeGreaterThan(far - 8);

    // somebody reading further up is not pulled away; the line shows where it goes on
    const above = await pane(papa).evaluate((e) => e.scrollTop);
    await say(oma, papa, PAPA, ['unten']);
    expect(Math.abs(await pane(papa).evaluate((e) => e.scrollTop) - above)).toBeLessThan(3);
    expect(await papa.locator('.msg-new').evaluate((e) => e.nextElementSibling.querySelector('.text').textContent)).toBe('unten');
    await papa.mouse.wheel(0, 9000);
    await expect.poll(() => toEnd(papa)).toBeLessThan(8);

    // what came while the app was in the background
    await say(oma, papa, PAPA, ['jetzt']);
    await hide(papa, true);
    await say(oma, papa, PAPA, lines('fort', 20));
    await hide(papa, false);
    expect(await papa.locator('.msg-new').evaluate((e) => e.nextElementSibling.querySelector('.text').textContent)).toBe('fort 1');
    expect(await top(papa, '.msg-new')).toBeLessThan(await pane(papa).evaluate((e) => e.clientHeight / 2));
  });
});
