// Every file a page or the bridge loads is copied into its image: a forgotten COPY line shows only after a deployment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

// import, export from, import(), require(), new URL(), src= and href= with a file of ours
const LOADS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*|new URL\(\s*|\b(?:src|href)=)['"]((?:\.{1,2}\/|\/(?!\/))?[\w./-]+\.(?:m?js|css|html))['"]/g;

// -> what is loaded from `starts` on, and what of it the Dockerfile does not copy
function check(dir, dockerfile, starts) {
  const read = (f) => fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
  const copied = [...read(dockerfile).matchAll(/^COPY (?!--)(.+) \S+$/gm)].flatMap((m) => m[1].split(/\s+/));
  const loaded = new Set(starts);
  for (const file of loaded) { // grows while it runs
    if (/^(vendor|pkg)\//.test(file)) continue; // whole folders, not our code
    for (const [, to] of read(file).matchAll(LOADS)) {
      if (to.startsWith('/')) loaded.add(to.slice(1));
      else if (to.startsWith('.') || file.endsWith('.html')) loaded.add(path.join(path.dirname(file), to));
    }
  }
  return { loaded, missing: [...loaded].filter((f) => !copied.some((c) => f === c || f.startsWith(`${c}/`))) };
}

test('the origin image has every file the pages load', () => {
  const { loaded, missing } = check('.', 'Caddy.Dockerfile', ['index.html', 'app-login.html', 'request-access.html', 'play-frame.html']);
  assert.deepEqual(missing, []);
  for (const f of ['app.js', 'reactions.js', 'filters/engine.js', 'request-access.js']) assert.ok(loaded.has(f), `${f} was not even found`);
});

test('the bridge image has every module the bridge loads', () => {
  const { loaded, missing } = check('bridge', 'Dockerfile', ['server.js']);
  assert.deepEqual(missing, []);
  assert.ok(loaded.has('state-file.js'));
});
