// E2E: one bad item, a full disk or a bad line must not stop the mail of a whole family. Real clients, a real bridge and the
// real encryption; the full disk is simulated by a store whose transactions abort.
//   npx playwright test post-robust
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/with-bridge.mjs';
import { world, identityOf, pickUp, send, history, texts, waiting } from './world.mjs';

test.skip(!fs.existsSync(path.join(ROOT, 'pkg', 'ct_agent_wasm.js')), 'pkg/ is not built');
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined, args: ['--mute-audio'] } });

const KID = 'kind@x.com', PAPA = 'papa@x.com', EVIL = 'fremd@x.com';
const outbox = (page, peer) => page.evaluate(async (peer) => (await (await import('./chat-glue.js')).dialerChatStore.pendingOutbox(peer)).length, peer);
// onlyFiles: there is still room for a text
const fillDisk = (page, onlyFiles = false) => page.evaluate((onlyFiles) => {
  const add = window.realAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (row) {
    const r = add.call(this, row);
    if (!onlyFiles || row.kind === 'file') this.transaction.abort();
    return r;
  };
}, onlyFiles);
const freeDisk = (page) => page.evaluate(() => { IDBObjectStore.prototype.add = window.realAdd; });

for (const [what, patch] of [
  ['a key that is a number', { key: 5 }], ['a key that is too short', { key: 'ab' }], ['a key in a list', { key: ['a'.repeat(64)] }],
  ['a name that is an object', { text: undefined, name: { toString: 1 } }], ['a type that is a number', { text: undefined, name: 'x', mime: 7 }],
  ['a group that is a number', { group: 5 }], ['an unknown kind of change', { group: {}, about: 'x' }], ['a change without a group', { about: 'state' }],
]) test(`an item with ${what} is dropped, and the next message arrives`, async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [KID]), evil = await open(EVIL, [PAPA]), kid = await open(KID, [PAPA]);
    await evil.evaluate(async ([id, to, patch, noText]) => {
      const wasm = await import('./pkg/ct_agent_wasm.js');
      const real = wasm.NoiseHandshake.prototype.writeMessage;
      wasm.NoiseHandshake.prototype.writeMessage = function (bytes) {
        const header = { ...JSON.parse(new TextDecoder().decode(bytes)), ...patch };
        if (noText) delete header.text;
        return real.call(this, new TextEncoder().encode(JSON.stringify(header)));
      };
      await (await import('./mailbox.js')).sendMail(id, to, { seq: 5, text: 'gift' });
    }, [await identityOf(evil), PAPA, patch, 'text' in patch]);
    await send(kid, PAPA, 'Papa, ruf mich an');
    await pickUp(papa);
    expect(await texts(papa, KID)).toEqual(['Papa, ruf mich an']);
    expect(await texts(papa, EVIL)).toEqual([]);
    expect(waiting(dir)).toEqual([]);
  });
});

test('what came while the bridge was away arrives with the connection, not two minutes later', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    let up = false;
    await papa.routeWebSocket(/\/api\/ws/, (ws) => { if (!up) ws.close(); });
    await papa.reload();
    await expect(papa.locator('#messenger-shell')).toBeVisible();
    await papa.waitForTimeout(500); // the look for mail at the start is over
    await send(kid, PAPA, 'während des Updates');
    expect(await texts(papa, KID)).toEqual([]);
    up = true;
    await expect.poll(() => texts(papa, KID), { timeout: 20000 }).toEqual(['während des Updates']);
  });
});

test('a body the bridge has lost does not keep the next message waiting', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    await send(kid, PAPA, 'eins');
    fs.rmSync(path.join(dir, waiting(dir)[0]));
    await send(kid, PAPA, 'zwei');
    await pickUp(papa);
    expect(await texts(papa, KID)).toEqual(['zwei']);
  });
});

test('full disk: said once, the text behind the photo arrives, the photo later without a reload', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    await send(papa, KID, null, { type: 'image/png', name: 'Foto.png', bytes: 90 });
    await send(papa, KID, 'Schau mal');
    await fillDisk(kid, true);
    await pickUp(kid); await pickUp(kid);
    expect(await texts(kid, PAPA)).toEqual(['Schau mal']);
    expect(waiting(dir)).toHaveLength(1);
    const note = kid.locator('.msg-list-pane .storage-full');
    await expect(note).toBeVisible();
    await expect(kid.locator('.storage-full')).toHaveCount(2); // the other one belongs to the simple view
    await freeDisk(kid);
    await pickUp(kid);
    expect((await history(kid, PAPA)).map((m) => m.fileName)).toEqual(['Foto.png', undefined]);
    expect(waiting(dir)).toEqual([]);
    await note.click();
    await expect(kid.locator('.storage-full')).toHaveCount(0);
    expect(kid.errors).toEqual([]);
  });
});

test('full disk while writing: it is refused instead of hanging, and nothing is sent', async ({ browser }) => {
  await world(browser, async (open, dir) => {
    const papa = await open(PAPA, [KID]);
    await open(KID, [PAPA]);
    await fillDisk(papa);
    await expect(send(papa, KID, 'Hallo')).rejects.toThrow('not stored');
    await expect(papa.locator('.msg-list-pane .storage-full')).toBeVisible();
    expect(waiting(dir)).toEqual([]);
    await freeDisk(papa);
    expect(await send(papa, KID, 'Hallo')).toBe(true);
  });
});

test('no room to note that a message has gone: it does not go out again every ten seconds', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]);
    await open(KID, [PAPA]);
    let started = 0;
    papa.on('request', (r) => { if (r.url().endsWith('/mailbox/start')) started++; });
    await papa.evaluate(() => { // the first add is the message itself
      const add = window.realAdd = IDBObjectStore.prototype.add;
      let n = 0;
      IDBObjectStore.prototype.add = function (row) { const r = add.call(this, row); if (n++) this.transaction.abort(); return r; };
    });
    await send(papa, KID, 'Hallo');
    const again = async () => papa.evaluate(async ([id, to]) => (await import('./chat-glue.js')).tryBackgroundDeliver(id, to), [await identityOf(papa), KID]);
    await again(); await again();
    expect(started).toBe(1);
    expect(await outbox(papa, KID)).toBe(1);
    await freeDisk(papa);
    await again();
    expect(await outbox(papa, KID)).toBe(0);
    expect(started).toBe(1);
  });
});

test('an empty or unreadable file does not hold up the others', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    await expect(send(papa, KID, null, { type: 'application/pdf', name: 'leer.pdf', bytes: 0 })).rejects.toThrow('empty file');
    expect(await history(papa, KID)).toEqual([]);
    // what earlier versions left in the outbox
    await papa.evaluate(async (to) => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const file = (seq, fileName, n) => store.record({ peerEmail: to, from: 'me', seq, pending: true, kind: 'file', fileName, fileMimeType: 'application/pdf', fileSize: n, fileBytes: new Uint8Array(n) });
      await file(1, 'leer.pdf', 0);
      await file(2, 'kaputt.pdf', 9);
      const db = await new Promise((r) => { const q = indexedDB.open('ct-webconference-chat'); q.onsuccess = () => r(q.result); });
      const rows = db.transaction('messages', 'readwrite').objectStore('messages');
      await new Promise((r) => { rows.openCursor().onsuccess = (ev) => { const c = ev.target.result; if (!c) return r(); if (c.value.seq === 2) c.update({ ...c.value, ciphertext: new Blob(['x'.repeat(40)]) }); c.continue(); }; });
      db.close();
    }, KID);
    expect(await send(papa, KID, 'Hallo Mia')).toBe(true);
    expect(await outbox(papa, KID)).toBe(2); // nothing is deleted
    await pickUp(kid);
    expect(await texts(kid, PAPA)).toEqual(['Hallo Mia']);
  });
});

test('a large photo is made smaller, everything else stays byte for byte', async ({ browser }) => {
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    const sizes = await papa.evaluate(async ([id, to]) => {
      const { sendMessage } = await import('./chat-glue.js');
      const canvas = new OffscreenCanvas(4000, 3000), c = canvas.getContext('2d');
      const noise = c.createImageData(4000, 3000);
      for (let i = 0; i < noise.data.length; i += 65536) crypto.getRandomValues(new Uint8Array(noise.data.buffer, i, Math.min(65536, noise.data.length - i)));
      for (let i = 3; i < noise.data.length; i += 4) noise.data[i] = 255;
      c.putImageData(noise, 0, 0);
      const photo = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
      await sendMessage(id, to, { blob: photo, name: 'IMG_1.jpeg' });
      await sendMessage(id, to, { blob: new Blob([new Uint8Array(2 ** 20 + 1)], { type: 'image/png' }), name: 'kein Bild.png' });
      await sendMessage(id, to, { blob: new Blob([new Uint8Array(2 ** 20 + 1)], { type: 'image/gif' }), name: 'bewegt.gif' });
      return photo.size;
    }, [await identityOf(papa), KID]);
    await pickUp(kid);
    const [photo, broken, gif] = await history(kid, PAPA);
    expect(photo).toMatchObject({ fileName: 'IMG_1.jpg', fileMimeType: 'image/jpeg' });
    expect(photo.fileSize).toBeLessThan(sizes);
    expect(broken).toMatchObject({ fileName: 'kein Bild.png', fileSize: 2 ** 20 + 1 });
    expect(gif).toMatchObject({ fileName: 'bewegt.gif', fileSize: 2 ** 20 + 1 });
    const shape = await kid.evaluate(async (peer) => {
      const [m] = await (await import('./chat-glue.js')).dialerChatStore.history(peer);
      const image = await createImageBitmap(m.blob || await m.load());
      return [image.width, image.height];
    }, PAPA);
    expect(shape).toEqual([2560, 1920]);
  });
});

test('a film goes on where the line broke, and starts anew if the bridge has forgotten it', async ({ browser }) => {
  test.setTimeout(60000);
  await world(browser, async (open) => {
    const papa = await open(PAPA, [KID]), kid = await open(KID, [PAPA]);
    const parts = [];
    let broken = true;
    await papa.route('**/api/mailbox/part**', (r) => {
      const n = Number(new URL(r.request().url()).searchParams.get('n'));
      if (broken && n === 3) return r.abort();
      parts.push(n);
      return r.continue();
    });
    const film = { type: 'video/mp4', name: 'Film.mp4', bytes: 5 * 512 * 1024 - 5 };
    expect(await send(papa, KID, null, film)).toBe(false);
    broken = false;
    const again = async () => papa.evaluate(async ([id, to]) => (await import('./chat-glue.js')).tryBackgroundDeliver(id, to), [await identityOf(papa), KID]);
    await again();
    expect(parts).toEqual([0, 1, 2, 3, 4]);
    await pickUp(kid);
    expect((await history(kid, PAPA))[0]).toMatchObject({ fileName: 'Film.mp4', fileSize: film.bytes });

    parts.length = 0;
    broken = true;
    expect(await send(papa, KID, null, { ...film, name: 'Zwei.mp4' })).toBe(false);
    broken = false;
    await papa.route('**/api/mailbox/part**', (r) => r.fulfill({ status: 404, json: { error: 'no such upload' } }), { times: 1 });
    await again(); await again();
    expect(parts).toEqual([0, 1, 2, 0, 1, 2, 3, 4]);
    await pickUp(kid);
    expect((await history(kid, PAPA)).map((m) => m.fileName)).toEqual(['Film.mp4', 'Zwei.mp4']);
  });
});

test('nobody can use up the range of the message numbers, and a new device still catches up at once', async ({ browser }) => {
  await world(browser, async (open) => {
    const kid = await open(KID, [PAPA]);
    const [caughtUp, pushed, nextDay] = await kid.evaluate(async (peer) => {
      const { dialerChatStore: store } = await import('./chat-glue.js');
      const at = (seq) => store.clock.observe(seq);
      at(50000 * 2 ** 20); // fifty thousand messages behind
      const caughtUp = store.clock.value;
      for (let i = 0; i < 5000; i++) at(store.clock.value + 2 ** 40);
      const pushed = store.clock.value;
      const real = Date.now;
      Date.now = () => real() + 86400000;
      at(pushed + 2 ** 39);
      Date.now = real;
      return [caughtUp, pushed, store.clock.value];
    }, PAPA);
    expect(caughtUp).toBe(50000 * 2 ** 20);
    expect(pushed).toBeLessThanOrEqual(2 ** 40);
    expect(nextDay).toBe(pushed + 2 ** 39);
  });
});
