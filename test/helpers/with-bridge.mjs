// CADS-webconference-demo#175: moved out of bridge-media-fallback.test.mjs
// (its original, only caller) so other test files that also need a real,
// throwaway bridge process can share it instead of each re-implementing
// their own spawn/wait-for-"listening"/kill loop.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// `dir` keeps the state from one start to the next; `log.text` collects what the bridge prints.
export async function withBridge(env, fn, { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-bridge-')), log = {} } = {}) {
  log.text = '';
  let port = 0; // the system picks a free one; the bridge prints it
  const child = spawn(process.execPath, [path.join(ROOT, 'bridge', 'server.js')], {
    env: {
      ...process.env,
      // throwaway values for a local process -- no real operator key, no real plane
      CT_CHANNEL_OPERATOR_KEY: crypto.randomBytes(32).toString('hex'),
      CT_AGENT_HOSTNAME: 'localhost',
      CT_AGENT_CP_URL: 'http://127.0.0.1:1',
      WEBCONFERENCE_BRIDGE_LISTEN: `127.0.0.1:${port}`,
      WEBCONFERENCE_ACCESS_REQUESTS_FILE: path.join(dir, 'access-requests.json'),
      WEBCONFERENCE_SYNC_STORE_FILE: path.join(dir, 'sync-store.json'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { log.text += d; });
  const ended = new Promise((resolve) => child.on('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('bridge did not start')), 10000);
      let out = '';
      child.stdout.on('data', (d) => {
        const m = /listening on [^ ]*:(\d+) /.exec(out += d);
        if (m) { port = m[1]; clearTimeout(t); resolve(); }
      });
      child.on('exit', (c) => reject(new Error(`bridge exited ${c}`)));
    });
    await fn(`http://127.0.0.1:${port}`, dir);
  } finally {
    child.kill();
    await ended; // it still writes what is waiting
  }
}
