// node --test test/*.test.mjs -- the bridge refuses to start when it cannot persist its state, instead of silently
// losing access requests and the sync store at the next restart (root-owned volume + unprivileged user).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

function start(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bridge', 'server.js')], {
      env: {
        ...process.env,
        CT_CHANNEL_OPERATOR_KEY: crypto.randomBytes(32).toString('hex'),
        CT_AGENT_HOSTNAME: 'localhost',
        CT_AGENT_CP_URL: 'http://127.0.0.1:1',
        WEBCONFERENCE_BRIDGE_LISTEN: `127.0.0.1:${19000 + Math.floor(Math.random() * 900)}`,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('listening')) child.kill(); });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, out, err }));
    setTimeout(() => child.kill(), 8000);
  });
}

test('an unwritable state directory stops the bridge with a message naming the directory and the fix', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-state-'));
  const blocker = path.join(dir, 'not-a-dir'); // a regular file: nothing below it can ever be written (also for root)
  fs.writeFileSync(blocker, '');
  const bad = path.join(blocker, 'state');
  const r = await start({ WEBCONFERENCE_ACCESS_REQUESTS_FILE: path.join(bad, 'access-requests.json'), WEBCONFERENCE_SYNC_STORE_FILE: path.join(dir, 'sync-store.json') });
  assert.equal(r.code, 1, r.err);
  assert.ok(r.err.includes(bad), `names the directory: ${r.err}`);
  assert.match(r.err, /chown/);
  const r2 = await start({ WEBCONFERENCE_ACCESS_REQUESTS_FILE: path.join(dir, 'access-requests.json'), WEBCONFERENCE_SYNC_STORE_FILE: path.join(bad, 'sync-store.json') });
  assert.equal(r2.code, 1, r2.err);
  assert.ok(r2.err.includes(bad), r2.err);
});

test('a writable state directory starts normally (and is created when missing)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-state-'));
  const r = await start({ WEBCONFERENCE_ACCESS_REQUESTS_FILE: path.join(dir, 'new', 'a.json'), WEBCONFERENCE_SYNC_STORE_FILE: path.join(dir, 'new', 's.json') });
  assert.match(r.out, /listening/);
  assert.equal(fs.readdirSync(path.join(dir, 'new')).filter((f) => f.startsWith('.write-probe')).length, 0);
});
