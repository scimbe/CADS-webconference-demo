// E2E: family groups without their screens: real clients, a real bridge process and the real encryption, through the
// functions the screens use. The rules one by one are in test/groups.test.mjs.
//   npx playwright test groups
// OLD_CLIENT=<folder with a client from before groups, e.g. of commit 80e4080> also tries the two together.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, pickUp, send, history, texts, waiting } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';

const groups = (page, name, ...args) => page.evaluate(async ([name, args]) => (await import('./groups.js'))[name](...args), [name, args]);
const create = async (page, members, name = 'Familie') => (await groups(page, 'createGroup', { name, emoji: '👪', members })).address;
const only = async (page) => (await groups(page, 'allGroups'))[0];
const deliver = async (page, conversation) => page.evaluate(async ([id, c]) => (await import('./chat-glue.js')).deliverGroup(id, c), [await identityOf(page), conversation]);
const settled = (page) => expect.poll(() => page.evaluate(async () => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox('groups-out')).length)).toBe(0);
const sync = (page) => page.evaluate(async () => (await import('./sync.js')).syncNow());
const allow = (page, address) => page.evaluate(async (a) => (await import('./contacts.js')).simplePins.add(a), address);

test('Mama makes a group: texts and a film reach everybody once, uploaded once', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]), oma = await open(OMA, [MAMA, PAPA]);
    const hers = await create(mama, [PAPA, OMA]);
    await settled(mama);
    for (const p of [papa, oma]) { await pickUp(p); expect((await only(p)).members).toEqual([MAMA, OMA, PAPA]); }
    expect((await only(papa)).address).not.toBe((await only(oma)).address);

    let uploaded = 0;
    mama.on('request', (r) => { if (r.url().includes('/mailbox/part')) uploaded++; });
    expect(await send(mama, hers, null, { type: 'video/mp4', name: 'Film.mp4', bytes: 3 * 1024 * 1024 })).toBe(true);
    expect(uploaded).toBe(6);
    expect(new Set(waiting(dir).map((f) => fs.statSync(path.join(dir, f)).ino)).size).toBe(1);
    expect(await send(mama, hers, 'Seht mal!')).toBe(true);
    for (const p of [papa, oma]) {
      await pickUp(p);
      const [film, text] = await history(p, (await only(p)).address);
      expect(film).toMatchObject({ fileName: 'Film.mp4', fileMimeType: 'video/mp4', fileSize: 3 * 1024 * 1024, author: MAMA, from: 'peer' });
      expect(text).toMatchObject({ text: 'Seht mal!', author: MAMA });
      expect(await texts(p, MAMA)).toEqual([]);
    }
    expect(waiting(dir)).toEqual([]);

    expect(await send(oma, (await only(oma)).address, 'Schön!')).toBe(true);
    await pickUp(mama); await pickUp(papa);
    expect((await history(mama, hers)).at(-1)).toMatchObject({ text: 'Schön!', author: OMA });
    expect(await papa.evaluate(async (e) => (await import('./chat-glue.js')).placeOf(e), OMA)).toBe((await only(papa)).address);
    expect((await history(mama, hers))[0]).toMatchObject({ author: MAMA, from: 'me', todo: [], of: 2, pending: false });
    expect([mama, papa, oma].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('the child: allowed groups only, and never a word from or to somebody who is no contact on its tablet', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID, EVIL]), evil = await open(EVIL, [MAMA]);
    const kid = await open(KID, [MAMA], { kid: true });
    const hers = await create(mama, [KID, EVIL]);
    await settled(mama);
    await pickUp(kid); await pickUp(evil);
    const { address } = await only(kid);
    expect(await groups(kid, 'shownGroups')).toEqual([]);
    await expect(send(kid, address, 'hallo')).rejects.toThrow('not in this group'); // nobody has allowed it yet
    await allow(kid, address);

    expect(await send(kid, address, 'Ich hab ein Bild gemalt')).toBe(true);
    await pickUp(mama); await pickUp(evil);
    expect(await texts(mama, hers)).toEqual(['Ich hab ein Bild gemalt']);
    expect(await texts(evil, (await only(evil)).address)).toEqual([]);

    await kid.evaluate(() => localStorage.removeItem('ct-webconference-post-news:kind@x.com'));
    await send(evil, (await only(evil)).address, 'Wo wohnst du?');
    await pickUp(kid);
    const rows = await kid.evaluate(async (a) => { // what the child's screens may show
      const { authorShown } = await import('./groups.js');
      return (await (await import('./chat-glue.js')).dialerChatStore.history(a)).filter((m) => authorShown(m.author)).map((m) => m.text);
    }, address);
    expect(rows).toEqual(['Ich hab ein Bild gemalt']);
    expect(await kid.evaluate(() => localStorage.getItem('ct-webconference-post-news:kind@x.com'))).toBe(null);
    await expect(create(kid, [MAMA], 'Meine')).rejects.toThrow('group: kid');
    expect([mama, evil, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('somebody taken out is not heard any more, also not with the state from before', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]), oma = await open(OMA, [MAMA, PAPA]);
    const hers = await create(mama, [PAPA, OMA]);
    await settled(mama);
    await pickUp(papa); await pickUp(oma);
    const old = await only(papa);
    await groups(mama, 'changeGroup', hers, { members: [OMA] });
    await settled(mama);
    await pickUp(oma); await pickUp(papa);
    await expect(send(papa, old.address, 'bin noch da')).rejects.toThrow('not in this group');
    // a changed client that sends all the same
    await papa.evaluate(async ([id, { address, hidden, joined, via, ...group }, to]) => {
      const { addressOf } = await import('./groups.js');
      const recipients = await Promise.all(to.map(async (email) => ({ email, tag: (await addressOf(group, email)).slice(6) })));
      await (await import('./mailbox.js')).sendMailTo(id, recipients, { seq: 2 ** 21, text: 'bin noch da', group });
    }, [await identityOf(papa), old, [MAMA, OMA]]);
    await send(oma, (await only(oma)).address, 'Hallo');
    await pickUp(mama); await pickUp(oma);
    expect(await texts(mama, hers)).toEqual(['Hallo']);
    expect(await texts(oma, (await only(oma)).address)).toEqual(['Hallo']);
    expect((await only(oma)).members).toEqual([MAMA, OMA]);
    // leaving works by itself as well
    await groups(oma, 'leaveGroup', (await only(oma)).address);
    await settled(oma);
    await pickUp(mama);
    await expect.poll(async () => (await only(mama)).members).toEqual([MAMA]);
  });
});

test('a dishonest bridge: another name on a message is noticed, a new key gives a line in the group', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]), oma = await open(OMA, [MAMA, PAPA]);
    await create(mama, [PAPA, OMA]);
    await settled(mama);
    await pickUp(papa); await pickUp(oma);
    const { address } = await only(oma);
    await send(papa, (await only(papa)).address, 'eins');
    await pickUp(oma);
    const renamed = (from) => oma.route('**/api/mailbox/inbox*', async (route) => {
      const response = await route.fetch(), body = await response.json();
      for (const item of body.items) item.from = from;
      await route.fulfill({ response, json: body });
    });
    for (const from of [MAMA, OMA]) { // the owner, and she herself
      await renamed(from);
      await send(papa, (await only(papa)).address, 'unter falschem Namen');
      await pickUp(oma);
      await oma.unroute('**/api/mailbox/inbox*');
    }
    expect((await history(oma, address)).map((m) => [m.author, m.text])).toEqual([[PAPA, 'eins']]);

    // Papa with other keys: his new phone, or the bridge in his place
    const other = await open(PAPA, [MAMA, OMA]);
    await send(mama, (await only(mama)).address, 'zwei');
    await pickUp(other); await pickUp(oma);
    await send(other, (await only(other)).address, 'drei');
    await pickUp(oma);
    await oma.locator('#contacts-list li', { hasText: 'Familie' }).click();
    await expect(oma.locator('#conv-messages .peer-note')).toHaveCount(1);
    expect(await texts(oma, address)).toEqual(['eins', 'zwei', 'drei']);
  });
});

test('somebody without a device gets it later; the others do not wait and get it once', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA]);
    const hers = await create(mama, [PAPA, OMA]);
    expect(await send(mama, hers, 'Sonntag Kuchen?')).toBe(true);
    expect((await history(mama, hers))[0]).toMatchObject({ todo: [OMA], of: 2, pending: true });
    const oma = await open(OMA, [MAMA]);
    await mama.reload(); // or a minute later
    await expect(mama.locator('#messenger-shell')).toBeVisible();
    await deliver(mama, 'groups-out'); await deliver(mama, hers);
    expect((await history(mama, hers))[0]).toMatchObject({ todo: [], of: 2, pending: false });
    for (const p of [papa, oma]) {
      await pickUp(p);
      expect(await texts(p, (await only(p)).address)).toEqual(['Sonntag Kuchen?']);
    }
  });
});

test('two members hit the same number: both messages stay, and a repeat is still known', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, []);
    const seen = await mama.evaluate(async () => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const to = `group:${'a'.repeat(32)}`;
      const row = (author, text) => store.record({ peerEmail: to, from: 'peer', seq: 7, received: true, author, text });
      const results = [await row('papa@x.com', 'eins'), await row('oma@x.com', 'zwei'), await row('oma@x.com', 'zwei'), await row('papa@x.com', 'eins')];
      return { known: results.map((r) => !!r.known), rows: (await store.history(to)).map((m) => [m.seq, m.author, m.text]) };
    });
    expect(seen).toEqual({ known: [false, false, true, true], rows: [[7, PAPA, 'eins'], [8, OMA, 'zwei']] });
  });
});

test('a paired device knows the groups and their messages, also what is still on its way to one member', async ({ browser }) => {
  await world(browser, async (open) => {
    const phone = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA]);
    const address = await create(phone, [PAPA, OMA]); // Oma has no device
    await send(phone, address, 'von unterwegs');
    await sync(phone);
    const computer = await open(MAMA, [PAPA, OMA], { identity: await identityOf(phone) });
    await sync(computer);
    await expect.poll(async () => (await only(computer))?.address).toBe(address);
    await sync(computer);
    expect(await history(computer, address)).toMatchObject([{ text: 'von unterwegs', author: MAMA, from: 'me', pending: false }]);
    await pickUp(papa);
    await send(papa, (await only(papa)).address, 'gut');
    await pickUp(computer); await pickUp(phone);
    for (const p of [phone, computer]) expect(await texts(p, address)).toEqual(['von unterwegs', 'gut']);
    expect(await phone.evaluate(async () => (await (await fetch('/api/sync/pull?email=mama@x.com&since=0')).text()))).not.toContain('Familie');
  });
});

test('a message that reaches the first members late still gets to the paired device, and only once', async ({ browser }) => {
  await world(browser, async (open) => {
    const phone = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA]);
    const computer = await open(MAMA, [PAPA, OMA], { identity: await identityOf(phone) });
    const address = await create(phone, [PAPA, OMA]); // Oma has no device
    await expect.poll(async () => { await pickUp(papa); return !!(await only(papa)); }).toBe(true);
    await phone.route('**/api/mailbox/keys**', (r) => r.fulfill({ status: 400, json: { error: 'not now' } }));
    expect(await send(phone, address, 'aus dem Funkloch')).toBe(false);
    await send(papa, (await only(papa)).address, 'neuer');
    await pickUp(phone);
    await sync(phone); // from here on the sync is past the first one's place
    await phone.unroute('**/api/mailbox/keys**');
    await deliver(phone, address);
    const mine = async () => (await history(phone, address)).find((m) => m.from === 'me');
    expect(await mine()).toMatchObject({ todo: [OMA], pending: true });
    await sync(phone);
    await sync(computer); await sync(computer);
    const both = ['aus dem Funkloch', 'neuer'];
    expect((await texts(computer, address)).sort()).toEqual(both);

    await open(OMA, [MAMA]);
    await phone.reload(); // or a minute later
    await expect(phone.locator('#messenger-shell')).toBeVisible();
    await deliver(phone, 'groups-out'); await deliver(phone, address);
    await expect.poll(mine).toMatchObject({ todo: [], pending: false });
    await sync(phone); await sync(computer);
    for (const p of [phone, computer]) expect((await texts(p, address)).sort()).toEqual(both);
  });
});

test('next to a client from before groups', async ({ browser }) => {
  const root = process.env.OLD_CLIENT;
  test.skip(!root, 'OLD_CLIENT is not set');
  await world(browser, async (open, dir) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]);
    const oma = await open(OMA, [MAMA, PAPA], { root });
    const hers = await create(mama, [PAPA, OMA]);
    await settled(mama);
    await pickUp(oma);
    expect(await texts(oma, MAMA)).toEqual([]); // a change is no message
    await send(mama, hers, 'Hallo zusammen');
    await send(mama, hers, null, { type: 'image/png', name: 'Bild.png', bytes: 50 });
    await pickUp(oma); await pickUp(papa);
    expect(await texts(oma, MAMA)).toEqual(['👪 Familie: \u2063Hallo zusammen', undefined]);
    expect((await history(oma, MAMA))[1].fileName).toBe('👪 Familie: \u2063Bild.png');
    expect(waiting(dir)).toEqual([]);
    await send(oma, MAMA, 'Hallo Kind'); // answers privately
    await pickUp(mama);
    expect(await texts(mama, OMA)).toEqual(['Hallo Kind']);
    // her new phone, paired with the old page: the marked rows are not taken over as private ones
    await sync(oma);
    const phone = await open(OMA, [MAMA, PAPA], { identity: await identityOf(oma) });
    await sync(phone);
    expect(await texts(phone, MAMA)).toEqual(['Hallo Kind']);
    await send(mama, hers, 'Noch was');
    await pickUp(phone);
    expect(await texts(phone, (await only(phone)).address)).toEqual(['Noch was']);
    expect([mama, papa, oma, phone].flatMap((p) => p.errors)).toEqual([]);
  });
});
