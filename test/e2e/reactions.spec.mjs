// E2E: reactions without their screens: real clients, a real bridge process and the real encryption, through the functions
// the screens use. The rules one by one are in test/reactions.test.mjs.
//   npx playwright test e2e/reactions.spec
// OLD_CLIENT=<folder with a client from before reactions> also tries the two together.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, pickUp, send, history, texts, waiting } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const MAMA = 'mama@x.com', PAPA = 'papa@x.com', OMA = 'oma@x.com', KID = 'kind@x.com', EVIL = 'fremd@x.com';
const HEART = '❤️', THUMB = '👍', PARTY = '🎉';

const groups = (page, name, ...args) => page.evaluate(async ([name, args]) => (await import('./groups.js'))[name](...args), [name, args]);
const create = async (page, members) => (await groups(page, 'createGroup', { name: 'Familie', emoji: '👪', members })).address;
const only = async (page) => (await groups(page, 'allGroups'))[0].address;
const pending = (page, conversation) => page.evaluate(async (c) => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox(c)).length, conversation);
const settled = (page, conversation = 'groups-out') => expect.poll(() => pending(page, conversation), { timeout: 30000 }).toBe(0);
const sync = (page) => page.evaluate(async () => (await import('./sync.js')).syncNow());
const allow = (page, address) => page.evaluate(async (a) => (await import('./contacts.js')).simplePins.add(a), address);
const deliver = async (page) => page.evaluate(async (id) => (await import('./reactions.js')).deliverReactions(id), await identityOf(page));

// by the text of the message, in this chat
const withMessage = (page, chat, text, fn, arg) => page.evaluate(async ([chat, text, fn, arg]) => {
  const r = await import('./reactions.js');
  await r.loadReactions(chat);
  const m = (await (await import('./chat-glue.js')).dialerChatStore.history(chat)).find((x) => x.text === text);
  return r[fn](m, arg);
}, [chat, text, fn, arg]);
const react = (page, chat, text, emoji) => withMessage(page, chat, text, 'react', emoji);
const shown = async (page, chat, text) => (await withMessage(page, chat, text, 'reactionsTo')).map((r) => [r.emoji, r.people]);
const rows = (page, chat) => history(page, `reactions:${chat}`);
// From a changed client, or at a time of the test's choice.
const raw = async (page, to, fields, group) => page.evaluate(async ([id, to, react, group]) => (await import('./mailbox.js'))
  .sendMailTo(id, [{ email: to }], { about: 'react', react, group }), [await identityOf(page), to, { n: 2 ** 21, emoji: HEART, at: 1, ...fields }, group]);

test('private, both ways: set, change, take back, and all of it quiet', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Hallo Oma'); await pickUp(oma);
    await send(oma, PAPA, 'Hallo Kind'); await pickUp(papa);
    const row = papa.locator('#contacts-list li[data-email]');
    await expect(row.locator('.msg-row-preview')).toHaveText('Hallo Kind');
    const unread = await row.evaluate((e) => e.classList.contains('unread'));
    await papa.evaluate(() => { window.told = []; window.Notification = class { constructor(t) { window.told.push(t); } static permission = 'granted'; }; HTMLMediaElement.prototype.play = async () => { window.told.push('sound'); }; window.AudioContext = class { constructor() { window.told.push('sound'); throw new Error('no sound'); } }; });
    const starts = [];
    oma.on('request', (r) => { if (r.url().includes('/mailbox/start')) starts.push(r.postDataJSON()); });

    expect(await react(oma, PAPA, 'Hallo Oma', HEART)).toBe(HEART);
    await settled(oma, 'reactions-out');
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[HEART, [OMA]]]);
    expect(await shown(oma, PAPA, 'Hallo Oma')).toEqual([[HEART, [OMA]]]);
    expect(await react(papa, OMA, 'Hallo Kind', PARTY)).toBe(PARTY);
    await settled(papa, 'reactions-out');
    await pickUp(oma);
    expect(await shown(oma, PAPA, 'Hallo Kind')).toEqual([[PARTY, [PAPA]]]);

    expect(await react(oma, PAPA, 'Hallo Oma', THUMB)).toBe(THUMB);
    await settled(oma, 'reactions-out');
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[THUMB, [OMA]]]);
    expect(await react(oma, PAPA, 'Hallo Oma', THUMB)).toBe('');
    await settled(oma, 'reactions-out');
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([]);

    expect(starts.map((s) => s.quiet)).toEqual([true, true, true]);
    expect(waiting(dir)).toEqual([]);
    expect(await texts(papa, OMA)).toEqual(['Hallo Oma', 'Hallo Kind']);
    await papa.evaluate(async () => (await import('./contacts.js')).refreshContacts());
    await expect(row.locator('.msg-row-preview')).toHaveText('Hallo Kind');
    expect(await row.evaluate((e) => e.classList.contains('unread'))).toBe(unread);
    expect(await papa.evaluate(() => window.told)).toEqual([]);
    await papa.reload(); // it is still there, and nothing has come in from elsewhere
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    expect(await shown(papa, OMA, 'Hallo Kind')).toEqual([[PARTY, [PAPA]]]);
    expect([papa, oma].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('group: everybody sees who reacted; somebody taken out or never in it is not heard', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]), oma = await open(OMA, [MAMA, PAPA]);
    const evil = await open(EVIL, [MAMA]);
    const hers = await create(mama, [PAPA, OMA]);
    await settled(mama);
    await send(mama, hers, 'Kuchen?');
    await pickUp(papa); await pickUp(oma);
    const his = await only(papa), omas = await only(oma);
    await react(papa, his, 'Kuchen?', HEART); await react(oma, omas, 'Kuchen?', HEART);
    await settled(papa, 'reactions-out'); await settled(oma, 'reactions-out');
    for (const p of [mama, papa, oma]) await pickUp(p);
    for (const [p, address] of [[mama, hers], [papa, his], [oma, omas]]) {
      const [[emoji, people], ...more] = await shown(p, address, 'Kuchen?');
      expect([emoji, people.sort(), more]).toEqual([HEART, [OMA, PAPA], []]);
      expect(await texts(p, address)).toEqual(['Kuchen?']);
    }

    const { seq } = (await history(mama, hers))[0];
    const state = await papa.evaluate(async (a) => { const g = await import('./groups.js'); return g.stateOf(g.groupAt(a)); }, his);
    await groups(mama, 'changeGroup', hers, { members: [OMA] });
    await settled(mama);
    await pickUp(papa);
    await expect(react(papa, his, 'Kuchen?', THUMB)).rejects.toThrow('no reaction possible');
    await raw(papa, MAMA, { author: MAMA, seq, emoji: THUMB, at: Date.now() }, state);
    await raw(evil, MAMA, { author: MAMA, seq, emoji: THUMB, at: Date.now() }, state);
    await pickUp(mama);
    expect((await shown(mama, hers, 'Kuchen?')).map((r) => r[0])).toEqual([HEART]);
    expect(await rows(mama, hers)).toHaveLength(2);
    expect([mama, papa, oma, evil].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('out of order, twice, before its message, from a stranger and from somebody blocked', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]), evil = await open(EVIL, [PAPA]);
    await send(papa, OMA, 'Hallo Oma');
    const { seq } = (await history(papa, OMA))[0];
    const later = { author: PAPA, seq, emoji: THUMB, at: 200, n: 2 ** 21 + 2 };
    await raw(oma, PAPA, later);
    await raw(oma, PAPA, { author: PAPA, seq, emoji: HEART, at: 100, n: 2 ** 21 + 1 });
    await raw(oma, PAPA, later);
    await raw(evil, PAPA, { author: PAPA, seq, at: 300 });
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[THUMB, [OMA]]]);
    expect(await rows(papa, OMA)).toHaveLength(1);
    expect(await rows(papa, EVIL)).toEqual([]);

    // Papa's own phone gets the reaction to a message it does not have yet
    const phone = await open(PAPA, [OMA], { identity: await identityOf(papa) });
    await raw(oma, PAPA, { ...later, at: 201, n: 2 ** 21 + 3, emoji: PARTY });
    await pickUp(phone);
    expect(await history(phone, OMA)).toEqual([]);
    await sync(papa); await sync(phone);
    expect(await shown(phone, OMA, 'Hallo Oma')).toEqual([[PARTY, [OMA]]]);

    await papa.evaluate(async (e) => (await import('./contacts.js')).blockedEmails.add(e), OMA);
    await raw(oma, PAPA, { ...later, at: 300, n: 2 ** 21 + 4 });
    await pickUp(papa);
    expect((await rows(papa, OMA)).some((r) => JSON.parse(r.text).at === 300)).toBe(false);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([]);
  });
});

test('without a network it waits, and many taps do not become many items', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Hallo Oma'); await pickUp(oma);
    let started = 0;
    oma.on('request', (r) => { if (r.url().includes('/mailbox/start')) started++; });
    await oma.context().setOffline(true);
    for (const emoji of [HEART, HEART, THUMB, HEART, PARTY]) await react(oma, PAPA, 'Hallo Oma', emoji);
    expect(await shown(oma, PAPA, 'Hallo Oma')).toEqual([[PARTY, [OMA]]]);
    expect(await pending(oma, 'reactions-out')).toBeGreaterThan(0);
    await oma.context().setOffline(false);
    await settled(oma, 'reactions-out');
    expect(started).toBeLessThanOrEqual(2); // the first may have been on its way already
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[PARTY, [OMA]]]);
  });
});

test('somebody without a device: it waits, and neither goes the direct way nor holds up a message', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]);
    const hers = await create(mama, [PAPA, OMA]);
    await settled(papa);
    await send(mama, hers, 'Kuchen?');
    await pickUp(papa);
    const his = await only(papa), calls = [];
    papa.on('request', (r) => { if (/\/api\/call$/.test(r.url())) calls.push(r.url()); });
    await react(papa, his, 'Kuchen?', HEART);
    await expect.poll(() => papa.evaluate(async () => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox('reactions-out')).map((m) => m.todo))).toEqual([[OMA]]);
    expect(await send(papa, his, 'Ja!')).toBe(true);
    expect(await send(papa, MAMA, 'Bis gleich')).toBe(true);
    await pickUp(mama);
    expect(await shown(mama, hers, 'Kuchen?')).toEqual([[HEART, [PAPA]]]);
    expect(await texts(mama, hers)).toEqual(['Kuchen?', 'Ja!']);
    expect(await pending(papa, OMA)).toBe(0);
    expect(calls).toEqual([]);

    const oma = await open(OMA, [MAMA, PAPA]);
    await papa.reload(); // or a minute later
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    await deliver(papa);
    await settled(papa, 'reactions-out');
    await pickUp(oma);
    expect((await rows(oma, await only(oma))).map((r) => JSON.parse(r.text)).map((r) => [r.by, r.emoji])).toEqual([[PAPA, HEART]]);
  });
});

test('paired devices agree: on what one of them has tapped, on one item for both, and after both were tapped', async ({ browser }) => {
  await world(browser, async (open) => {
    const phone = await open(PAPA, [OMA]), oma = await open(OMA, [PAPA]);
    const computer = await open(PAPA, [OMA], { identity: await identityOf(phone) });
    await send(oma, PAPA, 'Hallo Kind');
    await pickUp(phone); await pickUp(computer);
    await react(phone, OMA, 'Hallo Kind', HEART);
    await sync(phone);
    await computer.evaluate(async (chat) => (await import('./reactions.js')).loadReactions(chat), OMA);
    await sync(computer);
    expect(await shown(computer, OMA, 'Hallo Kind')).toEqual([[HEART, [PAPA]]]); // while the chat is loaded
    expect(await react(computer, OMA, 'Hallo Kind', THUMB)).toBe(THUMB);
    await settled(phone, 'reactions-out'); await settled(computer, 'reactions-out');
    await sync(computer); await sync(phone);
    await pickUp(oma);
    for (const [p, chat] of [[phone, OMA], [computer, OMA], [oma, PAPA]]) expect(await shown(p, chat, 'Hallo Kind')).toEqual([[THUMB, [PAPA]]]);

    await send(phone, OMA, 'Hallo Oma'); await sync(phone); await sync(computer);
    await pickUp(oma);
    await react(oma, PAPA, 'Hallo Oma', HEART);
    await settled(oma, 'reactions-out');
    await pickUp(phone); await pickUp(computer);
    for (const p of [phone, computer, phone]) await sync(p);
    for (const p of [phone, computer]) {
      expect(await shown(p, OMA, 'Hallo Oma')).toEqual([[HEART, [OMA]]]);
      expect(await rows(p, OMA)).toHaveLength(3);
    }
    // the bridge keeps it without being able to read it
    expect(await phone.evaluate(async () => (await (await fetch('/api/sync/pull?email=papa@x.com&since=0')).text()))).not.toContain('emoji');
  });
});

test('more reactions than messages fit into a chat: none is lost, and what is replaced goes at the next start', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [OMA]);
    const left = await mama.evaluate(async (chat) => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const add = (n, seq, at) => store.record({ peerEmail: `reactions:${chat}`, from: 'me', received: true, seq: n, text: JSON.stringify({ author: 'mama@x.com', seq, by: chat, emoji: '❤️', at }) });
      for (let i = 1; i <= 2100; i += 100) await Promise.all(Array.from({ length: 100 }, (_, k) => add(i + k, i + k, 1)));
      await Promise.all([add(3001, 1, 2), add(3002, 2, 2)]);
      const before = (await store.history(`reactions:${chat}`)).length;
      await (await import('./reactions.js')).loadReactions(chat);
      await new Promise((r) => setTimeout(r, 500));
      return [before, (await store.history(`reactions:${chat}`)).map((r) => r.seq).filter((n) => n < 4 || n > 2099)];
    }, OMA);
    expect(left).toEqual([2102, [3, 2100, 3001, 3002]]);
  });
});

test('the child: a heart for its picture, nothing to or from somebody who is no contact on its tablet', async ({ browser }) => {
  await world(browser, async (open) => {
    const mama = await open(MAMA, [KID, EVIL]), evil = await open(EVIL, [MAMA, KID]);
    const kid = await open(KID, [MAMA], { kid: true });
    const hers = await create(mama, [KID, EVIL]);
    await settled(mama);
    await pickUp(kid); await pickUp(evil);
    const address = await only(kid), evils = await only(evil);
    await allow(kid, address);
    await send(kid, address, 'Mein Bild'); await send(mama, hers, 'Wie schön'); await send(kid, MAMA, 'Hallo Mama');
    await pickUp(mama); await pickUp(kid); await pickUp(evil);
    const news = () => kid.evaluate(async (a) => [(await import('./kid-post.js')).hasNews(a), localStorage.getItem('ct-webconference-post-news:kind@x.com')], address);
    await kid.evaluate(() => { localStorage.removeItem('ct-webconference-group-news:kind@x.com'); localStorage.removeItem('ct-webconference-post-news:kind@x.com'); });

    // the stranger knows the number of the child's message from a changed client
    const { seq } = (await history(kid, address))[0];
    const state = await evil.evaluate(async (a) => { const g = await import('./groups.js'); return g.stateOf(g.groupAt(a)); }, evils);
    await raw(evil, KID, { author: KID, seq, at: Date.now() }, state);
    await raw(evil, KID, { author: KID, seq, at: Date.now() });
    await pickUp(kid);
    expect(await shown(kid, address, 'Mein Bild')).toEqual([]);
    expect(await rows(kid, EVIL)).toEqual([]);
    expect(await news()).toEqual([false, null]);

    await react(mama, hers, 'Mein Bild', HEART);
    await settled(mama, 'reactions-out');
    await pickUp(kid);
    expect(await shown(kid, address, 'Mein Bild')).toEqual([[HEART, [MAMA]]]);
    expect(await news()).toEqual([true, null]);
    await react(mama, KID, 'Hallo Mama', THUMB);
    await settled(mama, 'reactions-out');
    await pickUp(kid);
    expect(await news()).toEqual([true, '1']);
    const cards = await kid.evaluate(async (chat) => (await import('./reactions.js'))
      .cardsIn(await (await import('./chat-glue.js')).dialerChatStore.history(chat)).map((c) => [c.reaction, c.by, c.message.text]), address);
    expect(cards).toEqual([[HEART, MAMA, 'Mein Bild']]);

    const to = [];
    kid.on('request', (r) => { if (r.url().includes('/mailbox/start')) to.push(r.postDataJSON().to.map((x) => x.email)); });
    await react(kid, address, 'Wie schön', PARTY);
    await settled(kid, 'reactions-out');
    expect(to).toEqual([[MAMA]]);
    await pickUp(mama);
    expect(await shown(mama, hers, 'Wie schön')).toEqual([[PARTY, [KID]]]);
    expect([mama, evil, kid].flatMap((p) => p.errors)).toEqual([]);
  });
});

test('a dishonest bridge: another sender, a missing or changed signature, a text for the place of the reactions', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [OMA, MAMA]), oma = await open(OMA, [PAPA]);
    await send(papa, OMA, 'Hallo Oma'); await pickUp(oma);
    const { seq } = (await history(papa, OMA))[0];
    const renamed = async (from, fn) => {
      await papa.route('**/api/mailbox/inbox*', async (route) => {
        const response = await route.fetch(), body = await response.json();
        for (const item of body.items) item.from = from;
        await route.fulfill({ response, json: body });
      });
      await fn();
      await pickUp(papa);
      await papa.unroute('**/api/mailbox/inbox*');
    };
    await renamed(MAMA, () => raw(oma, PAPA, { author: PAPA, seq }));
    expect(await rows(papa, MAMA)).toEqual([]);

    // sealed by hand: whoever knows the keys can do that, but not sign for Oma
    const forge = async (change) => oma.evaluate(async ([id, to, seq, change]) => {
      const wasm = await import('./pkg/ct_agent_wasm.js');
      const { sign } = await import('./peer-keys.js');
      const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      const rawKey = crypto.getRandomValues(new Uint8Array(32)), key = hex(rawKey);
      const react = { n: 2 ** 21, author: to, seq, emoji: '❤️', at: 500 };
      const m = { size: 1, text: true, about: 'react', react, key, noise: id.noisePub };
      m.proof = sign(id, 'react', [id.email, to, null, 1, key, id.noisePub, null, null, react.n, react.author, react.seq, react.emoji, react.at]);
      if (change === 'none') delete m.proof;
      if (change === 'empty') m.proof = { holder: '' };
      if (change === 'emoji') react.emoji = '😢';
      if (change === 'mail') m.proof = sign(id, 'mail', [id.email, to, null, 1, key, id.noisePub]);
      const { keys } = await (await fetch(`/api/mailbox/keys?email=${to}`)).json();
      const sealed = keys.map((noisePub) => ({ noisePub, data: btoa(String.fromCharCode(...wasm.NoiseHandshake.newInitiator(id.noisePriv, noisePub).writeMessage(new TextEncoder().encode(JSON.stringify(m))))) }));
      const post = async (path, body) => (await fetch(`/api/mailbox/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      const up = await post('start', { to, parts: 1, sealed, quiet: true });
      const aes = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
      const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12), additionalData: new TextEncoder().encode('0/1') }, aes, new TextEncoder().encode('.'));
      await fetch(`/api/mailbox/part?id=${up.id}&n=0`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
    }, [await identityOf(oma), PAPA, seq, change]);
    for (const change of ['none', 'empty', 'emoji', 'mail']) await forge(change);
    expect(waiting(dir)).toHaveLength(4);
    await pickUp(papa);
    expect(waiting(dir)).toEqual([]);
    expect(await rows(papa, OMA)).toEqual([]);
    await forge('right'); // the same by hand, unchanged
    await pickUp(papa);
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[HEART, [OMA]]]);

    await renamed(`reactions:${OMA}`, () => send(oma, PAPA, JSON.stringify({ author: PAPA, seq, by: OMA, emoji: '🎉', at: 9000 })));
    await papa.reload();
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    expect(await shown(papa, OMA, 'Hallo Oma')).toEqual([[HEART, [OMA]]]);
  });
});

test('a text of the direct channel has its number on the bubble, and can be reacted to', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [OMA]);
    await papa.locator('#contacts-list li[data-email]').click();
    await papa.evaluate(async (from) => {
      const { backgroundChatSession, dialerChatStore } = await import('./chat-glue.js');
      const { TAG_CHAT } = await import('./call-protocol.js');
      const frame = (text) => {
        const body = new Uint8Array([TAG_CHAT, ...new TextEncoder().encode(text)]);
        return [body.length >> 8, body.length & 255, ...body];
      };
      const text = JSON.stringify({ seq: 2 ** 20 + 5, text: 'direkt' });
      const stream = { // both frames are there already, then the other side has gone
        chunks: [new Uint8Array([...frame(text), ...frame(text)])], get totalLen() { return this.chunks[0].length; }, set totalLen(_) { /* follows from the chunks */ },
        _concat() { return this.chunks[0]; }, closed: true, ws: { bufferedAmount: 0, readyState: 1, send() {}, close() {} },
      };
      await backgroundChatSession(stream, { encrypt: (b) => b, decrypt: (b) => b }, false, dialerChatStore, from);
    }, OMA);
    const bubble = papa.locator('#conv-messages .chat-msg.peer', { hasText: 'direkt' });
    await expect(bubble).toHaveCount(1);
    await expect(bubble).toHaveAttribute('data-seq', String(2 ** 20 + 5));
    expect(await react(papa, OMA, 'direkt', HEART)).toBe(HEART);
  });
});

test('next to an older client: it shows nothing strange, and the item is gone', async ({ browser }) => {
  const root = process.env.OLD_CLIENT;
  test.skip(!root, 'OLD_CLIENT is not set');
  await world(browser, async (open, dir) => {
    const mama = await open(MAMA, [PAPA, OMA]), papa = await open(PAPA, [MAMA, OMA]);
    const oma = await open(OMA, [MAMA, PAPA], { root });
    const hers = await create(mama, [PAPA, OMA]);
    await settled(mama);
    await pickUp(oma); await pickUp(papa);
    await send(oma, MAMA, 'Hallo Kind');
    await send(papa, await only(papa), 'Kuchen?');
    await pickUp(mama); await pickUp(oma);
    const before = [await texts(oma, MAMA), await texts(oma, PAPA)];
    await react(mama, OMA, 'Hallo Kind', HEART);
    await react(mama, hers, 'Kuchen?', PARTY);
    await settled(mama, 'reactions-out');
    await pickUp(oma); await pickUp(papa);
    expect([await texts(oma, MAMA), await texts(oma, PAPA)]).toEqual(before);
    expect(waiting(dir)).toEqual([]);
    expect(await shown(papa, await only(papa), 'Kuchen?')).toEqual([[PARTY, [MAMA]]]);
    await send(mama, OMA, 'Bis morgen'); // the next message still arrives
    await pickUp(oma);
    expect((await texts(oma, MAMA)).at(-1)).toBe('Bis morgen');
    // her paired device with the new version, next to the old one
    await sync(oma);
    const phone = await open(OMA, [MAMA, PAPA], { identity: await identityOf(oma) });
    await sync(phone);
    await react(phone, MAMA, 'Bis morgen', THUMB);
    await settled(phone, 'reactions-out');
    await sync(phone); await sync(oma);
    expect((await texts(oma, MAMA)).at(-1)).toBe('Bis morgen');
    await pickUp(mama);
    expect(await shown(mama, OMA, 'Bis morgen')).toEqual([[THUMB, [OMA]]]);
    expect([mama, papa, oma, phone].flatMap((p) => p.errors)).toEqual([]);
  });
});
