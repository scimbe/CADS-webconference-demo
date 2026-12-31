// E2E: a family uses a group the way it is meant: with the buttons on the screens, four people, one of them a child in kids'
// mode and one of them away for a while. And what somebody who does not belong to it can reach. The parts one by one are in
// groups.spec.mjs and groups-ui.spec.mjs.
//   npx playwright test family-day
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, pickUp, send, history, texts, waiting } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM || undefined,
    args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';
const groups = (page, name, ...args) => page.evaluate(async ([name, args]) => (await import('./groups.js'))[name](...args), [name, args]);
const only = async (page) => (await groups(page, 'allGroups'))[0];
const settled = (page) => expect.poll(() => page.evaluate(async () => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox('groups-out')).length)).toBe(0);
const setPin = (page) => page.evaluate(async (email) => (await import('./kid-store.js')).setPin(email, '2580'), page.email);
const flags = (page) => page.evaluate((email) => ['post-news', 'group-news'].map((k) => localStorage.getItem(`ct-webconference-${k}:${email}`)), page.email);
const kinds = async (page, address) => (await history(page, address)).map((m) => [m.author, m.fileMimeType?.split('/')[0] || 'text']);
async function withPin(kid, pin, then) {
  kid.once('dialog', (d) => d.accept(pin));
  await kid.click('#simple-exit-btn');
  await then();
}
async function backToKidsMode(kid) {
  await kid.evaluate((email) => { localStorage.setItem(`ct-webconference-simple-mode:${email}`, '1'); localStorage.setItem('ct-webconference-kid', '1'); }, KID);
  await kid.reload();
  await expect(kid.locator('#simple-screen')).toBeVisible();
}

test('Papa makes the group, the child sends a sticker, a photo and its voice, grandma comes later', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [MAMA, OMA, KID]), mama = await open(MAMA, [PAPA, OMA, KID]);
    const kid = await open(KID, [PAPA, MAMA, OMA], { kid: true, pins: [PAPA, MAMA] });
    let oma = await open(OMA, [PAPA, MAMA, KID]);
    await setPin(kid);
    await oma.evaluate((email) => localStorage.setItem(`ct-webconference-simple-mode:${email}`, '1'), OMA);
    const context = oma.context(), address = oma.url();
    await oma.close(); // her phone is off

    await papa.click('#new-group-btn');
    const dialog = papa.locator('#group-dialog');
    await dialog.getByLabel('Name of the group').fill('Familie');
    for (const who of [MAMA, OMA, KID]) await dialog.getByLabel(who).check();
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(papa.locator('#conv-name')).toHaveText('Familie');
    await settled(papa);
    const his = (await only(papa)).address;

    await pickUp(kid);
    await expect(kid.locator('.simple-tile-group')).toHaveCount(0);
    await withPin(kid, '2580', () => expect(kid.locator('#confirm-overlay-body')).toContainText('papa'));
    await kid.click('#confirm-overlay-ok');
    await backToKidsMode(kid);

    const post = kid.locator('#kid-post'), camera = kid.locator('#chat-camera');
    const tool = (name) => post.getByRole('button', { name }).click();
    const sent = async () => {
      await expect(post).toContainText('Sent!');
      await expect(post).not.toContainText('Sent!', { timeout: 8000 });
    };
    await kid.click('.simple-tile-group');
    await tool('Stickers');
    await post.locator('.sticker-box button:has(.sticker)').first().click();
    await sent();
    await tool('Camera');
    await camera.getByRole('button', { name: 'Take a photo' }).click();
    await camera.getByRole('button', { name: 'Send' }).click();
    await sent();
    await tool('Voice message');
    await camera.getByRole('button', { name: 'Start recording' }).click();
    await expect(camera.locator('.chat-camera-time')).toContainText('0:01');
    await camera.getByRole('button', { name: 'Stop recording' }).click();
    await camera.getByRole('button', { name: 'Send' }).click();
    await sent();

    const fromTheChild = [[KID, 'text'], [KID, 'image'], [KID, 'audio']];
    for (const p of [papa, mama]) { await pickUp(p); expect(await kinds(p, (await only(p)).address)).toEqual(fromTheChild); }
    expect(waiting(dir).length).toBeGreaterThan(0); // for Oma

    oma = await context.newPage();
    oma.email = OMA;
    oma.errors = [];
    oma.on('pageerror', (e) => oma.errors.push(e.message));
    await oma.goto(address);
    const tile = oma.locator('.simple-tile-group');
    await expect(tile).toHaveAttribute('data-news', '', { timeout: 15000 }); // nobody had to do anything on her phone
    await expect.poll(async () => kinds(oma, (await only(oma)).address)).toEqual(fromTheChild);
    expect(waiting(dir)).toEqual([]);
    await tile.click();
    const hers = oma.locator('#kid-post');
    await expect(hers.locator('.voice-player')).toBeVisible();
    await hers.getByRole('button', { name: 'Older' }).click();
    await expect(hers.locator('img.kid-post-media')).toBeVisible();
    await hers.getByRole('button', { name: 'Stickers' }).click();
    await hers.locator('.sticker-box button:has(.sticker)').first().click();
    await expect(hers).toContainText('Sent!');
    for (const p of [papa, mama, kid]) { await pickUp(p); expect((await kinds(p, (await only(p)).address)).at(-1)).toEqual([OMA, 'text']); }

    // Mama is taken out: from then on neither side hears the other, and the child writes to those who are left
    await groups(papa, 'changeGroup', his, { members: [OMA, KID] });
    await settled(papa);
    const mamas = (await only(mama)).address;
    await send(mama, mamas, 'noch vorher'); // she does not know yet
    for (const p of [kid, oma, mama, papa]) await pickUp(p);
    await expect(send(mama, mamas, 'und jetzt')).rejects.toThrow('not in this group');
    await send(kid, (await only(kid)).address, 'Hallo');
    for (const p of [papa, oma, mama]) await pickUp(p);
    for (const p of [papa, oma]) {
      const said = await texts(p, (await only(p)).address);
      expect(said.at(-1)).toBe('Hallo');
      expect(said).not.toContain('noch vorher');
    }
    expect(await texts(mama, mamas)).not.toContain('Hallo');
    expect([papa, mama, kid, oma].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('the child stays in kids\' mode and cannot touch the group', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]);
    const kid = await open(KID, [PAPA], { kid: true, pins: [PAPA] });
    await setPin(kid);
    await groups(papa, 'createGroup', { name: 'Familie', emoji: '👪', members: [KID] });
    await settled(papa);
    await pickUp(kid);
    const group = await only(kid);
    await kid.evaluate(async (a) => (await import('./contacts.js')).simplePins.add(a), group.address);
    await kid.reload();
    await expect(kid.locator('.simple-tile-group')).toBeVisible();

    await withPin(kid, '1111', () => expect(kid.locator('#confirm-overlay-title')).toHaveText('Wrong PIN'));
    await kid.click('#confirm-overlay-ok');
    await kid.click('.simple-tile-group');
    await expect(kid.locator('#kid-post')).toBeVisible();
    await kid.keyboard.press('Escape');
    await kid.goBack(); // closes the group and nothing else
    await expect(kid.locator('#kid-post')).toBeHidden();
    await expect(kid.locator('#simple-screen')).toBeVisible();
    await kid.reload();
    await expect(kid.locator('#simple-screen')).toBeVisible();
    for (const id of ['#messenger-shell', '#new-group-btn', '#group-dialog', '#action-sheet', '#msg-menu', '#confirm-overlay']) await expect(kid.locator(id)).toBeHidden();
    await kid.locator('.simple-tile-group').click({ button: 'right' });
    await expect(kid.locator('#action-sheet')).toBeHidden();

    await expect(groups(kid, 'createGroup', { name: 'Meine', members: [PAPA] })).rejects.toThrow('group: kid');
    await expect(groups(kid, 'changeGroup', group.address, { name: 'Meine' })).rejects.toThrow('group: kid');
    await expect(groups(kid, 'leaveGroup', group.address)).rejects.toThrow('group: kid');
    await expect(kid.evaluate(async (a) => (await import('./groups.js')).setMuted(a, true), group.address)).rejects.toThrow('group: kid');
    expect(kid.errors).toEqual([]);
  });
});

test('somebody who is not in the group reaches nobody in it, and the child least of all', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID, OMA]), oma = await open(OMA, [PAPA, KID]), evil = await open(EVIL, [KID, PAPA, OMA]);
    const kid = await open(KID, [PAPA, OMA], { kid: true, pins: [PAPA, OMA] });
    const his = await groups(papa, 'createGroup', { name: 'Familie', emoji: '👪', members: [KID, OMA] });
    await settled(papa);
    for (const p of [kid, oma]) await pickUp(p);
    const { address } = await only(kid);
    await kid.evaluate(async (a) => (await import('./contacts.js')).simplePins.add(a), address);
    await kid.reload();
    await expect(kid.locator('.simple-tile-group')).toBeVisible();

    // the worst case: he knows the whole state, and his client does what he wants
    const state = await papa.evaluate(async (a) => { const g = await import('./groups.js'); return g.stateOf(g.groupAt(a)); }, his.address);
    const post = async (change, resign, message) => evil.evaluate(async ([id, group, to, resign, message]) => {
      const [{ addressOf }, { sign }, { sendMailTo }, { ensureWasmInit }] = await Promise.all(['groups', 'peer-keys', 'mailbox', 'identity'].map((m) => import(`./${m}.js`)));
      await ensureWasmInit();
      if (resign) group.proof = sign(id, 'group', [group.id, group.v, group.name, group.emoji, group.owner, ...group.members]);
      const recipients = await Promise.all(to.map(async (email) => ({ email, tag: (await addressOf(group, email)).slice(6) })));
      return sendMailTo(id, recipients, { ...message, group });
    }, [await identityOf(evil), { ...state, ...change }, [KID, OMA, PAPA], resign, message]);
    const all = [EVIL, ...state.members].sort();
    expect((await post({}, false, { seq: 2 ** 21, text: 'mit dem echten Stand' })).sent).toHaveLength(3); // the bridge takes it, the clients do not
    await post({ v: state.v + 5, members: all }, false, { seq: 2 ** 22, text: 'mit der alten Unterschrift' });
    await post({ v: state.v + 6, members: all }, true, { seq: 2 ** 23, text: 'selbst unterschrieben' });
    await post({ v: state.v + 7, members: all, owner: EVIL }, true, { about: 'state' });
    await post({ v: state.v + 8, members: [EVIL, OMA, PAPA].sort() }, true, { about: 'state' }); // the child out of it
    // a group the others have never heard of, said to be Papa's; and one of his own
    await post({ id: 'e'.repeat(32), name: 'Familie 2', members: all }, true, { seq: 2 ** 24, text: 'neue Gruppe von Papa' });
    await groups(evil, 'createGroup', { name: 'Spielplatz', emoji: '🎉', members: [KID] });
    await settled(evil);
    await send(evil, KID, 'Wo wohnst du?');

    await kid.evaluate(() => localStorage.removeItem('ct-webconference-post-news:kind@x.com'));
    for (const p of [kid, oma, papa]) {
      await pickUp(p);
      const mine = (await groups(p, 'allGroups')).find((g) => g.id === state.id);
      expect(mine).toMatchObject({ v: state.v, owner: PAPA, members: state.members });
      expect(await texts(p, mine.address)).toEqual([]);
      expect((await groups(p, 'listedGroups')).map((g) => g.name)).toEqual(['Familie']);
    }
    expect(await flags(kid)).toEqual([null, null]);
    await kid.reload();
    await expect(kid.locator('.simple-tile-group')).toHaveCount(1);
    await kid.click('#simple-post-btn');
    await expect(kid.locator('#kid-post')).toContainText('No mail yet');
    // nor is a grown-up asked whether the child may see his groups
    await kid.reload();
    await kid.click('#simple-exit-btn'); // no PIN here
    await expect(kid.locator('#messenger-shell')).toBeVisible();
    await expect(kid.locator('#confirm-overlay')).toBeHidden();
    await expect(kid.locator('#contacts-list')).not.toContainText('Spielplatz');
    expect([papa, oma, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});
