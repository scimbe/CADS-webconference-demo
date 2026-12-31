// E2E: reactions on the child's screen and in the simple view: large buttons under a message, and a card for what somebody
// put on an own one. The rules behind them are in reactions.spec.mjs and test/reactions.test.mjs.
//   npx playwright test reactions-kid
// SHOTS=<folder> keeps pictures of the screens.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, pickUp, send, history } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MAMA = 'mama@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';
const HEART = '❤️', THUMB = '👍', PARTY = '🎉';
const SIZES = [[1280, 800], [800, 1280], [393, 851], [360, 640], [640, 360]];

const names = (page, all) => page.evaluate(([email, all]) => localStorage.setItem(`ct-webconference-names:${email}`, JSON.stringify(all)), [page.email, all]);
const settled = (page, conversation = 'reactions-out') => expect.poll(() => page.evaluate(async (c) => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox(c)).length, conversation), { timeout: 30000 }).toBe(0);
const withMessage = (page, chat, seq, fn, arg) => page.evaluate(async ([chat, seq, fn, arg]) => {
  const r = await import('./reactions.js');
  await r.loadReactions(chat);
  return r[fn]((await (await import('./chat-glue.js')).dialerChatStore.history(chat)).find((m) => m.seq === seq), arg);
}, [chat, seq, fn, arg]);
const react = async (page, chat, seq, emoji) => { await withMessage(page, chat, seq, 'react', emoji); await settled(page); };
const shown = async (page, chat, seq) => (await withMessage(page, chat, seq, 'reactionsTo')).map((r) => [r.emoji, r.people]);
const lastSeq = async (page, chat) => (await history(page, chat)).at(-1).seq;
const sendPicture = async (page, to) => page.evaluate(async ([id, to]) => {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#9cf'; g.fillRect(0, 0, 1200, 900);
  g.fillStyle = '#fc3'; g.beginPath(); g.arc(900, 220, 130, 0, 7); g.fill();
  g.fillStyle = '#c54'; g.fillRect(300, 450, 400, 350);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  await (await import('./chat-glue.js')).sendMessage(id, to, { blob, name: 'Bild.png' });
}, [await identityOf(page), to]);

const post = (page) => page.locator('#kid-post');
const button = (page, name) => post(page).getByRole('button', { name, exact: true });

// Everything of the screen is inside it, nothing lies on something else, and a finger hits every button.
async function fits(page, name) {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      await Promise.all([...document.querySelectorAll('#kid-post img')].map((i) => i.decode()));
      await Promise.all(document.getElementById('kid-post').getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})));
    });
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `kind-${name}-${width}x${height}.png`) });
    const found = await page.evaluate(() => {
      const box = (e) => { const r = e.getBoundingClientRect(); return { what: e.className, l: r.left, t: r.top, r: r.right, b: r.bottom }; };
      const stage = document.getElementById('kid-post');
      return { parts: [...stage.children].map(box), buttons: [...stage.querySelectorAll('button:not(:disabled)')].map(box) };
    });
    const at = `${name} ${width}x${height}`;
    for (const p of [...found.parts, ...found.buttons]) {
      expect(p.l, `${at} left ${p.what}`).toBeGreaterThanOrEqual(-0.5);
      expect(p.t, `${at} top ${p.what}`).toBeGreaterThanOrEqual(-0.5);
      expect(p.r, `${at} right ${p.what}`).toBeLessThanOrEqual(width + 0.5);
      expect(p.b, `${at} bottom ${p.what}`).toBeLessThanOrEqual(height + 0.5);
    }
    found.parts.slice(1).forEach((p, i) => {
      expect(p.t, `${at}: ${p.what} below ${found.parts[i].what}`).toBeGreaterThanOrEqual(found.parts[i].b - 0.5);
      expect(p.b - p.t, `${at}: ${p.what} can be seen`).toBeGreaterThan(20);
    });
    for (const b of found.buttons) expect(Math.min(b.r - b.l, b.b - b.t), `${at} ${b.what}`).toBeGreaterThanOrEqual(43.9);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('the child taps a heart, changes it and takes it back', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID]), kid = await open(KID, [MAMA], { kid: true, pins: [MAMA] });
    await names(kid, { [MAMA]: 'Mama' });
    await sendPicture(mama, KID);
    const seq = await lastSeq(mama, KID);
    await pickUp(kid);
    await kid.click('#simple-post-btn');
    await expect(post(kid)).toHaveAccessibleName('From Mama');
    await expect(post(kid).getByRole('group', { name: 'Send a heart or a thumbs up' }).getByRole('button')).toHaveCount(6);
    await expect(post(kid).locator('[aria-pressed="true"]')).toHaveCount(0);
    await fits(kid, 'bild');

    await button(kid, 'Heart').click();
    await expect(button(kid, 'Heart')).toHaveAttribute('aria-pressed', 'true');
    await expect(post(kid)).toHaveAccessibleName('From Mama'); // no other screen in between
    await fits(kid, 'gewaehlt');
    await settled(kid);
    await pickUp(mama);
    expect(await shown(mama, KID, seq)).toEqual([[HEART, [KID]]]);

    await button(kid, 'Party').click();
    await expect(button(kid, 'Heart')).toHaveAttribute('aria-pressed', 'false');
    await settled(kid);
    await pickUp(mama);
    expect(await shown(mama, KID, seq)).toEqual([[PARTY, [KID]]]);
    await button(kid, 'Back').click();
    await kid.click('#simple-post-btn');
    await expect(button(kid, 'Party')).toHaveAttribute('aria-pressed', 'true');

    await button(kid, 'Party').focus();
    await kid.keyboard.press('Enter');
    await expect(post(kid).locator('[aria-pressed="true"]')).toHaveCount(0);
    await settled(kid);
    await pickUp(mama);
    expect(await shown(mama, KID, seq)).toEqual([]);

    // two quick taps on the same one: on and off again
    await button(kid, 'Sad').dblclick();
    await expect.poll(() => shown(kid, MAMA, seq)).toEqual([]);
    await expect(button(kid, 'Sad')).toHaveAttribute('aria-pressed', 'false');

    // it could not be stored: the button does not pretend
    await kid.evaluate(() => { IDBObjectStore.prototype.add = IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
    await button(kid, 'Heart').click();
    await expect(button(kid, 'Heart')).toHaveAttribute('aria-pressed', 'false');
    expect([mama, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('grandma puts a heart on the child\'s picture: a dot, then a card with the picture; taken back it is gone', async ({ browser }) => {
  await world(browser, async (open) => {
    const oma = await open(OMA, [KID]), kid = await open(KID, [OMA], { kid: true, pins: [OMA] });
    await names(kid, { [OMA]: 'Oma' });
    await sendPicture(kid, OMA);
    const seq = await lastSeq(kid, OMA);
    await pickUp(oma);
    await expect(kid.locator('#simple-post-btn')).not.toHaveAttribute('data-news', '');
    await react(oma, KID, seq, HEART);
    await pickUp(kid);
    await expect(kid.locator('#simple-post-btn')).toHaveAttribute('data-news', '');
    await kid.click('#simple-post-btn');
    await expect(post(kid)).toHaveAccessibleName('Oma answers your message: Heart');
    await expect(post(kid).locator('.kid-post-from')).toContainText('Oma');
    await expect(post(kid).getByRole('img', { name: 'Heart' })).toHaveText(HEART);
    await expect(post(kid).locator('img.kid-post-media')).toBeVisible();
    await expect(post(kid).locator('.kid-react')).toHaveCount(0);
    await fits(kid, 'karte');
    await button(kid, 'Back').click();
    await expect(kid.locator('#simple-post-btn')).not.toHaveAttribute('data-news', '');

    // a sticker and a text of the child, too, and a message in between
    await send(kid, OMA, '🦁');
    const lion = await lastSeq(kid, OMA);
    await send(kid, OMA, 'Ich habe heute im Garten einen Igel gesehen und er war ganz klein');
    const hedgehog = await lastSeq(kid, OMA);
    await pickUp(oma);
    await react(oma, KID, lion, PARTY);
    await pickUp(kid);
    await kid.click('#simple-post-btn');
    await expect(post(kid).locator('.sticker')).toHaveText('🦁');
    await fits(kid, 'karte-sticker');
    await button(kid, 'Older').click();
    await expect(post(kid)).toHaveAccessibleName('Oma answers your message: Heart');
    await button(kid, 'Back').click();
    await react(oma, KID, hedgehog, THUMB);
    await pickUp(kid);
    await kid.click('#simple-post-btn');
    await expect(post(kid).locator('.kid-post-text')).toContainText('Igel');
    await fits(kid, 'karte-text');
    await button(kid, 'Back').click();

    await react(oma, KID, hedgehog, THUMB);
    await react(oma, KID, lion, PARTY);
    await react(oma, KID, seq, HEART);
    await pickUp(kid);
    await expect(kid.locator('#simple-post-btn')).not.toHaveAttribute('data-news', ''); // nothing to see, so no dot
    await kid.click('#simple-post-btn');
    await expect(post(kid)).toContainText('No mail yet');
    // with this screen open, a new one comes in by itself
    await react(oma, KID, seq, THUMB);
    await pickUp(kid);
    await expect(post(kid)).toHaveAccessibleName('Oma answers your message: Thumbs up');
    expect([oma, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('in the group: the card is behind its tile, and somebody who is no contact neither shows up nor gets anything', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID, EVIL]), evil = await open(EVIL, [MAMA, KID]);
    const kid = await open(KID, [MAMA], { kid: true });
    await names(kid, { [MAMA]: 'Mama' });
    const groupsOf = (page) => page.evaluate(async () => (await import('./groups.js')).allGroups()[0].address);
    const hers = await mama.evaluate(async (members) => (await (await import('./groups.js')).createGroup({ name: 'Familie', emoji: '👪', members })).address, [KID, EVIL]);
    await settled(mama, 'groups-out');
    await pickUp(kid); await pickUp(evil);
    const address = await groupsOf(kid), evils = await groupsOf(evil);
    await kid.evaluate(async (a) => (await import('./contacts.js')).simplePins.add(a), address);
    await kid.reload();
    const tile = kid.locator('.simple-tile-group');
    await expect(tile).toBeVisible();
    await sendPicture(kid, address);
    const seq = await lastSeq(kid, address);
    await pickUp(mama);

    // the stranger did not get the picture, but knows its number from a changed client
    const state = await evil.evaluate(async (a) => { const g = await import('./groups.js'); return g.stateOf(g.groupAt(a)); }, evils);
    await evil.evaluate(async ([id, to, react, group]) => (await import('./mailbox.js')).sendMailTo(id, [{ email: to }], { about: 'react', react, group }),
      [await identityOf(evil), KID, { n: 2 ** 21, author: KID, seq, emoji: PARTY, at: Date.now() }, state]);
    await pickUp(kid);
    await expect(tile).not.toHaveAttribute('data-news', '');
    await tile.click();
    await expect(post(kid)).toContainText('No mail yet');
    await button(kid, 'Back').click();

    await react(mama, hers, seq, HEART);
    await pickUp(kid);
    await expect(tile).toHaveAttribute('data-news', '');
    await expect(kid.locator('#simple-post-btn')).not.toHaveAttribute('data-news', '');
    await tile.click();
    await expect(post(kid)).toHaveAccessibleName('Mama answers your message: Heart');
    await expect(button(kid, 'Older')).toHaveCount(0); // only this one
    await fits(kid, 'gruppe-karte');
    await button(kid, 'Back').click();
    await expect(tile).not.toHaveAttribute('data-news', '');
    await kid.click('#simple-post-btn'); // among everything it says which group
    await expect(post(kid).locator('.kid-post-from')).toContainText('👪 Familie');
    await fits(kid, 'gruppe-karte-alle');
    await button(kid, 'Back').click();

    await sendPicture(mama, hers);
    const omas = await lastSeq(mama, hers);
    await settled(mama, 'groups-out');
    await pickUp(kid);
    await tile.click();
    await expect(post(kid)).toHaveAccessibleName('From Mama');
    await fits(kid, 'gruppe-bild');
    const to = [];
    kid.on('request', (r) => { if (r.url().includes('/mailbox/start')) to.push(r.postDataJSON().to.map((x) => x.email)); });
    await button(kid, 'Laughing').click();
    await settled(kid);
    expect(to).toEqual([[MAMA]]);
    await pickUp(mama);
    expect(await shown(mama, hers, omas)).toEqual([['😂', [KID]]]);
    expect([mama, evil, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('the simple view of grandma: the same buttons and cards, and no dot', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [OMA]), oma = await open(OMA, [MAMA], { pins: [MAMA] });
    await names(oma, { [MAMA]: 'Mama' });
    await oma.evaluate((email) => localStorage.setItem(`ct-webconference-simple-mode:${email}`, '1'), OMA);
    await oma.reload();
    await expect(oma.locator('#simple-screen')).toBeVisible();
    await send(mama, OMA, 'Wir kommen am Sonntag um drei zum Kaffee und bringen einen Apfelkuchen mit. Brauchst du noch etwas aus der Stadt? '.repeat(6));
    const seq = await lastSeq(mama, OMA);
    await pickUp(oma);
    await oma.click('#simple-post-btn');
    await fits(oma, 'einfach-langer-text');
    await button(oma, 'Thumbs up').click();
    await expect(button(oma, 'Thumbs up')).toHaveAttribute('aria-pressed', 'true');
    await settled(oma);
    await pickUp(mama);
    expect(await shown(mama, OMA, seq)).toEqual([[THUMB, [OMA]]]);
    await button(oma, 'Back').click();

    await send(oma, MAMA, 'Danke!');
    const hers = await lastSeq(oma, MAMA);
    await pickUp(mama);
    await react(mama, OMA, hers, HEART);
    await pickUp(oma);
    await expect(oma.locator('#simple-post-btn')).not.toHaveAttribute('data-news', '');
    await oma.click('#simple-post-btn');
    await expect(post(oma)).toHaveAccessibleName('Mama answers your message: Heart');
    expect([mama, oma].flatMap((p) => p.errors)).toEqual([]);
  });
});
