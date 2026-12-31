// scripts/check-host.sh with stand-ins for docker, curl and df: what it says, and what it hands to the bridge for the phones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

test('every new problem is told once, and that it is over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-check-'));
  const stub = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('curl', 'test -e "$DIR/up"');
  stub('df', 'echo header; echo "disk 1 1 1 $(cat "$DIR/used")% /"');
  stub('docker', `case "$1" in
    ps) echo "$*" | sed 's/.*demo-//' ;;
    inspect) echo healthy ;;
    exec) for last; do :; done; echo "$2 $last" >> "$DIR/told" ;;
  esac`);
  const check = ({ up, used }) => {
    fs.rmSync(path.join(dir, 'up'), { force: true });
    if (up) fs.writeFileSync(path.join(dir, 'up'), '');
    fs.writeFileSync(path.join(dir, 'used'), String(used));
    fs.writeFileSync(path.join(dir, 'told'), '');
    const { stdout, status } = spawnSync('bash', [path.join(ROOT, 'scripts', 'check-host.sh'), 'https://example.org'],
      { encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, DIR: dir, XDG_STATE_HOME: dir } });
    assert.equal(status, 0);
    return [stdout.trim().split('\n').length, fs.readFileSync(path.join(dir, 'told'), 'utf8').trim()];
  };
  assert.deepEqual(check({ up: true, used: 50 }), [1, '']); // fine from the start: silence
  assert.deepEqual(check({ up: false, used: 50 }), [2, 'bridge server']);
  assert.deepEqual(check({ up: false, used: 50 }), [1, '']);
  assert.deepEqual(check({ up: false, used: 95 }), [3, 'bridge disk']);
  assert.deepEqual(check({ up: true, used: 95 }), [2, '']);
  assert.deepEqual(check({ up: true, used: 50 }), [1, 'bridge ok']);
});
