// E2E: the screens of family groups and spoken messages: the chat, the simple view and kids' mode, with real clients, a
// real bridge process and the real encryption. What the functions behind them do is in groups.spec.mjs.
//   npx playwright test groups-ui
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, pickUp, send, history, texts } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM || undefined,
    args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com';
const groups = (page, name, ...args) => page.evaluate(async ([name, args]) => (await import('./groups.js'))[name](...args), [name, args]);
const create = async (page, members, name = 'Familie') => (await groups(page, 'createGroup', { name, emoji: '👪', members })).address;
const only = async (page) => (await groups(page, 'allGroups'))[0]?.address;
const names = (page, all) => page.evaluate(([email, all]) => localStorage.setItem(`ct-webconference-names:${email}`, JSON.stringify(all)), [page.email, all]);
const row = (page, text) => page.locator('#contacts-list li', { hasText: text });
const bubble = (page, text) => page.locator('#conv-messages .chat-msg', { hasText: text });
const settled = (page) => expect.poll(() => page.evaluate(async () => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox('groups-out')).length)).toBe(0);
const ok = (page) => page.locator('#confirm-overlay-ok');

test('a group is made, written in, changed and left with the buttons of the chat', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA]), oma = await open(OMA, [MAMA, PAPA]);
    await names(papa, { [MAMA]: 'Mama' });
    await mama.click('#new-group-btn');
    const dialog = mama.locator('#group-dialog');
    await expect(dialog).toHaveAccessibleName('New group');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Please give the group a name');
    await dialog.getByLabel('Name of the group').fill('Familie');
    await dialog.getByRole('button', { name: '🏡' }).click();
    await expect(dialog.getByRole('button', { name: '🏡' })).toHaveAttribute('aria-pressed', 'true');
    for (const who of [PAPA, OMA]) await dialog.getByLabel(who).check();
    for (const b of await dialog.locator('label,.group-emoji button,.row button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(47.9);
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).toBeHidden();
    await expect(mama.locator('#conv-name')).toHaveText('Familie');
    await expect(mama.locator('#conv-status')).toHaveText('oma, papa');
    await expect(mama.locator('#msg-call-btn')).toBeHidden();
    await mama.fill('#msg-compose-input', 'Wer kommt am Sonntag?');
    await mama.click('#msg-compose-form [type=submit]');
    await expect(bubble(mama, 'Sonntag').locator('.meta [aria-label]')).toBeVisible();
    await settled(mama);

    await pickUp(papa);
    await expect(row(papa, 'Familie')).toContainText('Mama: Wer kommt am Sonntag?');
    await row(papa, 'Familie').click();
    await expect(bubble(papa, 'Sonntag').locator('.chat-author')).toHaveText('Mama');
    await send(mama, await only(mama), 'Um drei gibt es Kuchen');
    await pickUp(papa);
    await expect(bubble(papa, 'Kuchen')).toBeVisible();
    await expect(bubble(papa, 'Kuchen').locator('.chat-author')).toHaveCount(0); // the name once, not above every line

    // somebody blocked: one line instead of her words, however many there are
    await pickUp(oma);
    await send(oma, await only(oma), 'Ich backe');
    await send(oma, await only(oma), 'Apfel');
    await pickUp(papa);
    await expect(bubble(papa, 'Ich backe').locator('.chat-author')).toHaveText(OMA);
    await papa.evaluate(async (e) => (await import('./contacts.js')).blockedEmails.add(e), OMA);
    await row(papa, 'Familie').click();
    await expect(papa.locator('#conv-messages .system', { hasText: 'Hidden: a message from oma' })).toHaveCount(1);
    await expect(papa.locator('#conv-messages')).not.toContainText('Ich backe');
    await papa.locator('#contacts-list li', { hasText: 'Mama' }).filter({ hasNotText: 'Familie' }).click();
    await expect(papa.locator('#msg-call-btn')).toBeVisible();

    // renamed, and without Oma
    await mama.click('#conv-title');
    await expect(mama.getByRole('button', { name: "Show in the kids' mode" })).toHaveCount(0); // that is decided on the child's tablet
    await mama.getByRole('button', { name: 'Change the group' }).click();
    await dialog.getByLabel('Name of the group').fill('Sonntag');
    await dialog.getByLabel(OMA).uncheck();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(mama.locator('#conv-name')).toHaveText('Sonntag');
    await settled(mama);
    await row(oma, 'Familie').click();
    await expect(oma.locator('#msg-compose-form')).toBeVisible();
    await pickUp(oma);
    await expect(oma.locator('#msg-compose-form')).toBeHidden();
    await expect(oma.locator('#conv-messages')).toContainText('You are no longer in this group.');
    await pickUp(papa);
    await row(papa, 'Sonntag').click();
    await papa.click('#conv-title');
    await expect(papa.getByRole('button', { name: 'Change the group' })).toHaveCount(0);
    await papa.getByRole('button', { name: 'Leave the group' }).click();
    await expect(papa.locator('#confirm-overlay-body')).toContainText('Only Mama can add you again');
    await ok(papa).click();
    await expect(row(papa, 'Sonntag')).toHaveCount(0);
    expect([mama, papa, oma].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('a message says who does not have it yet', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]);
    await open(PAPA, [MAMA]); // Oma has no device
    const address = await create(mama, [PAPA, OMA]);
    await mama.reload();
    await row(mama, 'Familie').click();
    await mama.fill('#msg-compose-input', 'Hallo');
    await mama.press('#msg-compose-input', 'Enter');
    await expect(bubble(mama, 'Hallo').locator('.not-yet')).toHaveText('not yet: oma');
    await expect(bubble(mama, 'Hallo')).not.toHaveClass(/pending/);
    await mama.reload();
    await row(mama, 'Familie').click();
    await expect(bubble(mama, 'Hallo').locator('.not-yet')).toHaveText('not yet: oma');
    expect((await history(mama, address)).at(-1)).toMatchObject({ todo: [OMA], of: 2 });
  });
});

test('the child: a grown-up allows the group once, then a tile leads to its messages and its own answer', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID, OMA]);
    const kid = await open(KID, [MAMA], { kid: true, pins: [MAMA] });
    await names(kid, { [MAMA]: 'Mama' });
    await kid.evaluate(async (email) => (await import('./kid-store.js')).setPin(email, '2580'), KID);
    const hers = await create(mama, [KID, OMA]);
    await expect.poll(async () => { await pickUp(kid); return only(kid); }).toBeTruthy();
    await send(mama, hers, '🦁');
    await pickUp(kid);
    const tile = kid.locator('.simple-tile-group');
    await expect(tile).toHaveCount(0);
    await expect(kid.locator('#simple-post-btn')).not.toHaveAttribute('data-news', '');

    kid.once('dialog', (d) => d.accept('2580'));
    await kid.click('#simple-exit-btn');
    await expect(kid.locator('#confirm-overlay-title')).toContainText('Familie to the child?');
    await expect(kid.locator('#confirm-overlay-body')).toContainText('The child reads messages from: Mama.');
    await expect(kid.locator('#confirm-overlay-body')).toContainText(`invisible for the child: ${OMA}.`);
    await ok(kid).click();
    await expect(kid.locator('#messenger-shell')).toBeVisible();
    await kid.evaluate((email) => { localStorage.setItem(`ct-webconference-simple-mode:${email}`, '1'); localStorage.setItem('ct-webconference-kid', '1'); }, KID);
    await kid.reload();
    await expect(kid.locator('#confirm-overlay')).toBeHidden(); // asked once
    await expect(tile).toHaveAccessibleName('Open Familie');

    await send(mama, hers, 'Gute Nacht');
    await pickUp(kid);
    await expect(tile).toHaveAttribute('data-news', '');
    await tile.click();
    const post = kid.locator('#kid-post');
    await expect(post).toHaveAccessibleName('From Mama');
    await expect(post).toContainText('Gute Nacht');
    await post.getByRole('button', { name: 'Older' }).click();
    await expect(post).not.toContainText('Gute Nacht');
    await post.getByRole('button', { name: 'Stickers' }).click();
    await post.locator('.sticker-box button:has(.sticker)').first().click();
    await expect(post).toContainText('Sent!');
    await expect(post).toHaveAccessibleName('From Mama', { timeout: 8000 }); // back in the group, nobody asked "Who gets it?"
    await post.getByRole('button', { name: 'Back' }).click();
    await expect(post).toBeHidden();
    await expect(tile).not.toHaveAttribute('data-news', '');
    await pickUp(mama);
    expect((await history(mama, hers)).at(-1)).toMatchObject({ from: 'peer', author: KID });
    expect([mama, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('a spoken message: recorded in the chat, played there and in kids\' mode', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID]);
    const kid = await open(KID, [MAMA], { kid: true, pins: [MAMA] });
    await row(mama, KID).click();
    await mama.click('#msg-attach-btn');
    await mama.getByRole('button', { name: 'Voice message' }).click();
    const screen = mama.locator('#chat-camera');
    await screen.getByRole('button', { name: 'Start recording' }).click();
    await expect(screen.locator('.chat-camera-time')).toContainText('0:01');
    await screen.getByRole('button', { name: 'Stop recording' }).click();
    await expect(screen.getByRole('button', { name: 'Listen' })).toBeVisible();
    await screen.getByRole('button', { name: 'Send' }).click();
    await expect(screen).toBeHidden();
    await expect(mama.locator('#conv-messages').getByRole('button', { name: 'Listen' })).toBeVisible();
    await expect.poll(async () => { await pickUp(kid); return (await history(kid, MAMA))[0]?.fileMimeType; }).toMatch(/^audio\//);

    await kid.click('#simple-post-btn');
    const player = kid.locator('#kid-post .voice-player');
    await expect(player).toHaveAccessibleName('Listen');
    await player.click();
    await expect(player).toHaveAccessibleName('Pause');
    await player.click();
    await expect(player).toHaveAccessibleName('Listen');
    await kid.locator('#kid-post').getByRole('button', { name: 'Back' }).click();

    // the camera of the simple view: straight to the picture, then "Who gets it?" -- one person, so nobody is asked
    await kid.click('#simple-camera-btn');
    await kid.locator('#chat-camera').getByRole('button', { name: 'Take a photo' }).click();
    await kid.locator('#chat-camera').getByRole('button', { name: 'Send' }).click();
    await expect(kid.locator('#kid-post')).toContainText('Sent!');
    await pickUp(mama);
    expect((await history(mama, KID)).at(-1)).toMatchObject({ from: 'peer', fileMimeType: 'image/jpeg' });
    expect([mama, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('new keys on the same device: the old messages cannot be read any more, the list still shows everybody', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA]), papa = await open(PAPA, [MAMA]);
    const hers = await create(mama, [PAPA]);
    await send(mama, hers, 'mit den alten Schlüsseln');
    await pickUp(papa);
    await papa.evaluate(async (email) => (await import('./identity.js')).forgetIdentityKeys(email), PAPA);
    await papa.reload();
    await papa.getByText('Start fresh on this device').click();
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    await papa.evaluate(async (e) => (await import('./contacts.js')).myContacts.add(e), MAMA);
    await groups(mama, 'changeGroup', hers, { name: 'Sonntag' });
    await settled(mama);
    await pickUp(papa);
    await expect(row(papa, 'Sonntag')).toBeVisible();
    await expect(row(papa, MAMA)).toBeVisible();
    await row(papa, 'Sonntag').click();
    await send(mama, hers, 'mit den neuen');
    await pickUp(papa);
    await expect(bubble(papa, 'mit den neuen')).toBeVisible();
    expect(papa.errors).toEqual([]);
  });
});

test('a text that could not be stored comes back into its field', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA]);
    await row(mama, PAPA).click();
    await mama.evaluate(() => { IDBObjectStore.prototype.add = IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
    await mama.fill('#msg-compose-input', 'wichtig');
    await mama.press('#msg-compose-input', 'Enter');
    await expect(mama.locator('#confirm-overlay')).toContainText('The storage is full');
    await expect(mama.locator('#msg-compose-input')).toHaveValue('wichtig');
    expect(await texts(mama, PAPA)).toEqual([]);
  });
});
