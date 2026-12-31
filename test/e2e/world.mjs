// Real clients and a real bridge process for tests about messages. Every device is a browser context with an address, a
// login and a storage of its own. There is no presence socket: a test says itself when somebody looks for mail.
import { expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, withBridge } from '../helpers/with-bridge.mjs';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

// fn gets open(email, contacts, {root, identity, kid, pins}) -> page, signed in, on the start page, and dir, the mailbox's folder.
// identity: that of another page of the same account, as if the two were paired. root: another version of the client.
export async function world(browser, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-world-'));
  await withBridge({ WEBCONFERENCE_MAILBOX_DIR: dir, CT_AGENT_CP_URL: 'http://127.0.0.1:1', CT_OIDC_TOKEN: 'x' }, async (bridge) => {
    const sites = [], contexts = [];
    const open = async (email, contacts, { root = ROOT, identity = null, kid = false, pins = [] } = {}) => {
      const site = http.createServer(async (req, res) => {
        const { pathname } = new URL(req.url, 'http://x');
        if (pathname.startsWith('/api/')) {
          const parts = [];
          for await (const c of req) parts.push(c);
          const r = await fetch(bridge + req.url, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json', 'x-gate-email': email }, body: parts.length ? Buffer.concat(parts) : undefined });
          return res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }).end(Buffer.from(await r.arrayBuffer()));
        }
        fs.readFile(path.join(root, pathname === '/' ? 'index.html' : pathname), (err, data) => {
          if (err) return res.writeHead(404).end();
          res.writeHead(200, { 'content-type': MIME[path.extname(pathname) || '.html'] || 'application/octet-stream' }).end(data);
        });
      });
      await new Promise((r) => site.listen(0, '127.0.0.1', r));
      sites.push(site);
      const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
      contexts.push(context);
      const page = await context.newPage();
      page.email = email;
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.goto(`http://localhost:${site.address().port}`);
      await expect(page.getByText('Start fresh on this device')).toBeVisible();
      if (!identity) {
        await page.getByText('Start fresh on this device').click();
        await expect(page.locator('#messenger-shell')).toBeVisible();
      }
      await page.evaluate(async ({ email, contacts, identity, kid, pins }) => {
        const entries = (all) => JSON.stringify({ entries: Object.fromEntries(all.map((c) => [c, { present: true, ts: 1 }])) });
        localStorage.setItem(`ct-webconference-contacts:${email}`, entries(contacts));
        localStorage.setItem(`ct-webconference-simple-pins:${email}`, entries(pins));
        if (identity) { const m = await import('./identity.js'); await m.saveStoredIdentity(m.storageKeyFor(email), identity); }
        if (kid) { localStorage.setItem(`ct-webconference-simple-mode:${email}`, '1'); localStorage.setItem('ct-webconference-kid', '1'); }
      }, { email, contacts, identity, kid, pins });
      await page.reload();
      await expect(page.locator(kid ? '#simple-screen' : '#messenger-shell')).toBeVisible();
      return page;
    };
    try { await fn(open, dir); } finally {
      await Promise.all(contexts.map((c) => c.close()));
      sites.forEach((s) => { s.close(); s.closeAllConnections(); });
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); // the bridge may still be writing
    }
  });
}

export const identityOf = (page) => page.evaluate(async (e) => { const m = await import('./identity.js'); return m.loadStoredIdentity(m.storageKeyFor(e)); }, page.email);
export const pickUp = async (page) => page.evaluate(async (id) => (await import('./chat-glue.js')).pickUpMail(id), await identityOf(page));
// file: {type, name, bytes: how many}
export const send = async (page, to, text, file) => page.evaluate(async ([id, to, text, file]) => (await import('./chat-glue.js')).sendMessage(id, to,
  file ? { blob: new Blob([new Uint8Array(file.bytes).fill(7)], { type: file.type }), name: file.name } : { text }), [await identityOf(page), to, text, file]);
export const history = (page, peer) => page.evaluate(async (peer) => (await (await import('./chat-glue.js')).dialerChatStore.history(peer))
  .map(({ text, from, seq, author, todo, of, pending, fileName, fileMimeType, fileSize }) => ({ text, from, seq, author, todo, of, pending, fileName, fileMimeType, fileSize })), peer);
export const texts = async (page, peer) => (await history(page, peer)).map((m) => m.text);
export const waiting = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.bin'));
