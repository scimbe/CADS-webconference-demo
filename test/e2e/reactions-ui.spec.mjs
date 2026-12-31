// E2E: reactions in the grown-ups' chat: the button, the sheet, the chips, with real clients and a real bridge process.
// What the functions behind them do is in reactions.spec.mjs.
//   npx playwright test reactions-ui
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, pickUp, send } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com';
const HEART = '❤️', THUMB = '👍', PARTY = '🎉';
const REACT = 'Send a heart or a thumbs up';
const names = (page, all) => page.evaluate(([email, all]) => localStorage.setItem(`ct-webconference-names:${email}`, JSON.stringify(all)), [page.email, all]);
const row = (page, text) => page.locator('#contacts-list li[data-email]', { hasText: text });
const bubble = (page, text) => page.locator('#conv-messages .chat-msg', { hasText: text });
const add = (b) => b.getByRole('button', { name: REACT });
const chips = (b) => b.locator('.reaction');
const sheet = (page) => page.locator('#action-sheet');
const settled = (page, conversation = 'reactions-out') => expect.poll(() => page.evaluate(async (c) => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox(c)).length, conversation), { timeout: 20000 }).toBe(0);
const noErrors = (...pages) => expect(pages.flatMap((p) => p.errors)).toEqual([]);

test('private: the button sets one, another replaces it, the same one takes it back', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await names(oma, { [PAPA]: 'Papa' });
    await names(papa, { [OMA]: 'Oma' });
    await send(papa, OMA, 'Hallo Oma');
    await pickUp(oma);
    await row(oma, 'Papa').click();
    await row(papa, 'Oma').click();
    const got = bubble(oma, 'Hallo Oma'), sent = bubble(papa, 'Hallo Oma');
    await expect(add(sent)).toHaveCount(0); // nobody reacts to their own
    await add(got).click();
    await expect(sheet(oma)).toHaveAccessibleName(REACT);
    await expect(sheet(oma).locator('[aria-pressed=true]')).toHaveCount(0);
    await sheet(oma).getByRole('button', { name: 'Heart' }).click();
    await expect(sheet(oma)).toBeHidden();
    await expect(chips(got)).toHaveAccessibleName('Heart: You');
    await expect(chips(got)).toHaveClass(/mine/);
    await settled(oma);
    await pickUp(papa);
    await expect(chips(sent)).toHaveText(HEART);
    await expect(chips(sent)).toHaveAccessibleName('Heart: Oma');

    await chips(got).click();
    await expect(sheet(oma).getByRole('button', { name: 'Heart' })).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet(oma)).toContainText('Tap it again to take it back.');
    await sheet(oma).getByRole('button', { name: 'Thumbs up' }).click();
    await expect(chips(got)).toHaveText([THUMB]);
    await settled(oma);
    await pickUp(papa);
    await expect(chips(sent)).toHaveText([THUMB]);

    // the sender finds out who it was, and has nothing to choose
    await chips(sent).click();
    await expect(sheet(papa)).toHaveAccessibleName('Hallo Oma');
    await expect(sheet(papa)).toContainText(`${THUMB} Oma`);
    await expect(sheet(papa).getByRole('button')).toHaveText([/Copy/]);
    await papa.keyboard.press('Escape');

    await add(got).click();
    await sheet(oma).getByRole('button', { name: 'Thumbs up' }).click();
    await expect(chips(got)).toHaveCount(0);
    await settled(oma);
    await pickUp(papa);
    await expect(chips(sent)).toHaveCount(0);

    // still there after opening the chat anew
    await add(got).click();
    await sheet(oma).getByRole('button', { name: 'Party' }).click();
    await expect(chips(got)).toHaveText([PARTY]);
    await oma.reload();
    await row(oma, 'Papa').click();
    await expect(chips(bubble(oma, 'Hallo Oma'))).toHaveText([PARTY]);
    noErrors(papa, oma);
  });
});

test('hold, right click, keyboard and the back gesture', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Hallo Oma');
    await send(papa, OMA, '', { type: 'image/png', name: 'bild.png', bytes: 50 });
    await pickUp(oma);
    await row(oma, PAPA).click();
    await row(papa, OMA).click();
    const got = bubble(oma, 'Hallo Oma');

    await got.locator('.text').click({ button: 'right' });
    await expect(sheet(oma)).toBeVisible();
    await expect(sheet(oma).getByRole('button', { name: 'Copy' })).toBeVisible();
    await oma.goBack({ waitUntil: 'commit' });
    await expect(sheet(oma)).toBeHidden();
    await expect(got).toBeVisible();

    const touch = await oma.context().newCDPSession(oma);
    const box = await got.locator('.text').boundingBox();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 10, y: box.y + 10 }] });
    await expect(sheet(oma)).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await oma.waitForTimeout(200);
    await expect(sheet(oma)).toBeVisible(); // lifting the finger chooses nothing
    await oma.keyboard.press('Escape');
    await expect(sheet(oma)).toBeHidden();

    await add(got).focus();
    await oma.keyboard.press('Enter');
    await expect(sheet(oma).getByRole('button', { name: 'Heart' })).toBeFocused();
    await oma.keyboard.press('Escape');
    await expect(add(got)).toBeFocused();
    await oma.keyboard.press('Enter');
    await expect(sheet(oma)).toBeVisible();
    await oma.goBack({ waitUntil: 'commit' });
    await expect(sheet(oma)).toBeHidden();
    await expect(add(got)).toBeFocused();
    await oma.keyboard.press('Enter');
    await oma.keyboard.press('Tab');
    await oma.keyboard.press('Enter');
    await expect(chips(got)).toHaveAccessibleName('Thumbs up: You');
    await expect(add(got)).toBeFocused();
    await chips(got).focus();
    await oma.keyboard.press('Enter');
    await oma.keyboard.press('Enter'); // the heart: the chip under the focus is another one now
    await expect(chips(got)).toHaveAccessibleName('Heart: You');
    await expect(add(got)).toBeFocused();

    // own message: only what there is to do; an own picture without reactions has nothing
    await bubble(papa, 'Hallo Oma').locator('.text').click({ button: 'right' });
    await expect(sheet(papa).getByRole('button')).toHaveCount(1);
    await papa.keyboard.press('Escape');
    await papa.locator('#conv-messages .chat-msg.me').last().locator('.meta').click({ button: 'right' });
    await expect(sheet(papa)).toBeHidden();
    noErrors(papa, oma);
  });
});

test('group: several people on one chip, and who they are', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]), oma = await open(OMA, [MAMA, PAPA]);
    for (const p of [mama, papa, oma]) await names(p, { [MAMA]: 'Mama', [PAPA]: 'Papa', [OMA]: 'Oma' });
    const address = await mama.evaluate(async (members) => (await (await import('./groups.js')).createGroup({ name: 'Familie', emoji: '👪', members })).address, [PAPA, OMA]);
    await settled(mama, 'groups-out');
    await send(mama, address, 'Kuchen?');
    for (const p of [papa, oma]) {
      await pickUp(p);
      await row(p, 'Familie').click();
      await add(bubble(p, 'Kuchen?')).click();
      await sheet(p).getByRole('button', { name: 'Heart' }).click();
      await settled(p);
    }
    await mama.reload();
    await row(mama, 'Familie').click();
    await pickUp(mama); await pickUp(papa);
    await expect(chips(bubble(mama, 'Kuchen?'))).toHaveText([`${HEART} 2`]);
    await chips(bubble(mama, 'Kuchen?')).click();
    await expect(sheet(mama).locator('.react-who')).toContainText('Papa');
    await expect(sheet(mama).locator('.react-who')).toContainText('Oma');
    await mama.keyboard.press('Escape');
    await expect(chips(bubble(papa, 'Kuchen?'))).toHaveAccessibleName(/^Heart: (You, Oma|Oma, You)$/);

    // taken out: what was there stays, but there is nothing to tap any more
    await mama.evaluate(async ([a, members]) => (await import('./groups.js')).changeGroup(a, { members }), [address, [OMA]]);
    await settled(mama, 'groups-out');
    await pickUp(papa);
    await expect(papa.locator('#msg-compose-form')).toBeHidden();
    await expect(add(bubble(papa, 'Kuchen?'))).toHaveCount(0);
    await expect(chips(bubble(papa, 'Kuchen?'))).toHaveCount(1);
    noErrors(mama, papa, oma);
  });
});

test('at 360 px everything can be touched, fits, and the chat keeps its place', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'erste');
    for (let i = 0; i < 12; i++) await send(papa, OMA, `Nummer ${i} ${'und noch ein Wort '.repeat(8)}`);
    await send(papa, OMA, 'ok');
    await pickUp(oma);
    for (const p of [papa, oma]) { await p.setViewportSize({ width: 360, height: 640 }); await p.emulateMedia({ reducedMotion: 'reduce' }); }
    await row(oma, PAPA).click();
    await row(papa, OMA).click();
    const list = oma.locator('#conv-messages');
    expect(await list.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    const big = async (locator, min) => {
      for (const b of await locator.all()) {
        const box = await b.boundingBox();
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(min);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(360);
      }
    };
    await expect(add(oma.locator('#conv-messages'))).toHaveCount(14);
    await big(add(oma.locator('#conv-messages')), 44);
    await add(bubble(oma, 'ok')).click();
    await big(sheet(oma).locator('.react-row button'), 48);
    await sheet(oma).getByRole('button', { name: 'Heart' }).click();
    await big(chips(bubble(oma, 'ok')), 44);
    const toEnd = (p) => p.locator('#conv-messages').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
    expect(await toEnd(oma)).toBeLessThan(2);

    // it arrives in the open chat: at the end that stays in sight, further up nothing moves
    await settled(oma);
    await pickUp(papa);
    await expect(chips(bubble(papa, 'ok'))).toBeInViewport();
    expect(await toEnd(papa)).toBeLessThan(2);
    await add(bubble(oma, 'erste')).click();
    await sheet(oma).getByRole('button', { name: 'Party' }).click();
    await settled(oma);
    const seen = bubble(papa, 'Nummer 6');
    await seen.evaluate((e) => e.scrollIntoView({ block: 'start' }));
    const before = (await seen.boundingBox()).y;
    await pickUp(papa);
    await expect(chips(bubble(papa, 'erste'))).toHaveText([PARTY]);
    expect(Math.abs((await seen.boundingBox()).y - before)).toBeLessThan(2);
    noErrors(papa, oma);
  });
});

test('large text on a low or narrow screen: all six can be reached, whoever has reacted', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Kommt ihr alle?');
    await pickUp(oma);
    await oma.evaluate(async (chat) => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const [{ seq }] = await store.history(chat);
      for (const [i, emoji] of ['👍', '😂', '😮', '😢', '🎉'].entries()) {
        await store.record({ peerEmail: `reactions:${chat}`, from: 'me', received: true, seq: i + 1, text: JSON.stringify({ author: chat, seq, by: `person${i}@x.com`, emoji, at: 1 }) });
      }
    }, PAPA);
    await oma.reload();
    await oma.emulateMedia({ reducedMotion: 'reduce' });
    await row(oma, PAPA).click();
    const got = bubble(oma, 'Kommt ihr alle?');
    await expect(chips(got)).toHaveCount(5);
    for (const [width, height, size] of [[740, 360, 20], [640, 360, 16], [360, 640, 32], [320, 568, 24]]) {
      const at = `${width}x${height} with ${size} px`;
      await oma.setViewportSize({ width, height });
      await oma.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, size);
      const found = await got.locator('.reaction, .reaction span').evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, r.top, r.bottom, r.height]; }));
      const pills = found.filter(([tag]) => tag === 'SPAN'), rows = [...new Set(pills.map(([, top]) => Math.round(top)))];
      for (const top of rows.slice(1)) expect(top, `${at}: rows of chips`).toBeGreaterThanOrEqual(rows[0] + pills[0][3] - 1);
      await add(got).click();
      const buttons = await sheet(oma).locator('.react-row button').all();
      expect(buttons).toHaveLength(6);
      for (const b of buttons) {
        const box = await b.boundingBox();
        expect(box.x, at).toBeGreaterThanOrEqual(0);
        expect(box.y, at).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, at).toBeLessThanOrEqual(width);
        expect(box.y + box.height, at).toBeLessThanOrEqual(height);
        expect(Math.min(box.width, box.height), at).toBeGreaterThanOrEqual(44);
        expect(await b.evaluate((e) => e.scrollWidth - e.clientWidth), at).toBeLessThanOrEqual(0);
      }
      const last = sheet(oma).locator('.react-who').last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      if (process.env.SHOTS) {
        await sheet(oma).locator('.sheet').evaluate((e) => { e.scrollTop = 0; });
        await oma.screenshot({ path: path.join(process.env.SHOTS, `chat-grosse-schrift-${width}x${height}-auswahl.png`) });
      }
      await oma.keyboard.press('Escape');
      if (process.env.SHOTS) await oma.screenshot({ path: path.join(process.env.SHOTS, `chat-grosse-schrift-${width}x${height}.png`) });
    }
    noErrors(papa, oma);
  });
});

test('a reaction that could not be stored says so and is not shown', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Hallo Oma');
    await pickUp(oma);
    await row(oma, PAPA).click();
    await oma.evaluate(() => { IDBObjectStore.prototype.add = IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
    await add(bubble(oma, 'Hallo Oma')).click();
    await sheet(oma).getByRole('button', { name: 'Heart' }).click();
    await expect(oma.locator('#confirm-overlay')).toContainText('That did not work');
    await expect(chips(bubble(oma, 'Hallo Oma'))).toHaveCount(0);
  });
});
