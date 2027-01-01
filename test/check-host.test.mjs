// scripts/check-host.sh with stand-ins for docker, curl and df: what it says, and what it hands to the bridge for the phones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

// -> check(what is wrong this time): what the script prints and what the stand-ins were told
function host() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-check-'));
  const stub = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('sleep', '');
  stub('curl', `for url; do :; done
  case "$*" in
    *--location*|*' -L '*) exit 2 ;;
    *'-X OPTIONS https://example.org/api/play/status') printf %s "$BRIDGE" ;;
    *https://example.org/api/whoami) printf %s "$GATE" ;;
    *https://example.org/web-version.txt) test -n "$UP" && printf 200 ;;
    *) exit 2 ;;
  esac`);
  stub('df', 'echo header; echo "disk 1 1 1 $USED% /"');
  stub('docker', `case "$1" in
    ps) echo "$*" | sed 's/.*demo-//' ;;
    inspect) for last; do :; done; if [ "$last" = bridge ]; then echo "$HEALTH"; else echo healthy; fi ;;
    restart) echo "$*" >> "$DIR/told" ;;
    exec) case "$*" in *healthz*) exit "$HEALTHZ" ;; esac; for last; do :; done; echo "$2 $last" >> "$DIR/told" ;;
  esac`);
  return ({ up = true, used = 50, bridge = 204, gate = 302, health = 'healthy', healthz = 0 } = {}) => {
    fs.writeFileSync(path.join(dir, 'told'), '');
    const { stdout, status } = spawnSync('bash', [path.join(ROOT, 'scripts', 'check-host.sh'), 'https://example.org'], {
      encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, DIR: dir, XDG_STATE_HOME: dir, UP: up ? '1' : '', USED: String(used), BRIDGE: String(bridge), GATE: String(gate), HEALTH: health, HEALTHZ: String(healthz) },
    });
    assert.equal(status, 0);
    return { text: stdout.trim(), lines: stdout.trim().split('\n').length, told: fs.readFileSync(path.join(dir, 'told'), 'utf8').trim() };
  };
}

test('every new problem is told once, and that it is over', () => {
  const run = host();
  const check = (state) => { const { lines, told } = run(state); return [lines, told]; };
  assert.deepEqual(check({ up: true, used: 50 }), [1, '']); // fine from the start: silence
  assert.deepEqual(check({ up: false, used: 50 }), [2, 'bridge server']);
  assert.deepEqual(check({ up: false, used: 50 }), [1, '']);
  assert.deepEqual(check({ up: false, used: 95 }), [3, 'bridge disk']);
  assert.deepEqual(check({ up: true, used: 95 }), [2, '']);
  assert.deepEqual(check({ up: true, used: 50 }), [1, 'bridge ok']);
});

test('a page that is there does not hide a bridge that refuses or a login gate that is broken', () => {
  const check = host();
  assert.match(check({ bridge: 403 }).text, /problem:\n- the bridge does not take requests from the page$/);
  assert.match(check({ gate: 502 }).text, /problem:\n- the login gate does not answer as it should$/);
  assert.match(check({ gate: 200 }).text, /^$/); // open to everybody is just as wrong, and the same line
  assert.equal(check({ up: false, bridge: 502, gate: 502 }).lines, 2); // nothing answers: one line, not three
});

test('a bridge that hangs is restarted once per incident, one that answers never', () => {
  const check = host();
  const hangs = { health: 'unhealthy', healthz: 7 };
  const first = check(hangs);
  assert.equal(first.told, 'restart bridge\nbridge server');
  assert.match(first.text, /did not answer at all/);
  assert.deepEqual(check(hangs), { text: '', lines: 1, told: '' });
  assert.deepEqual(check({ health: 'unhealthy', healthz: 0 }), { text: '', lines: 1, told: '' });
  assert.equal(check().told, 'bridge ok');
  assert.match(check(hangs).told, /^restart bridge/); // a new incident

  for (const healthz of [0, 1, 126]) { // it answers, for example with 503; or docker itself fails
    const other = host()({ health: 'unhealthy', healthz });
    assert.equal(other.told, 'bridge server');
    assert.match(other.text, /bridge is running but not healthy/);
  }
  assert.equal(host()({ healthz: 7 }).told, ''); // healthy: nobody even asks
});
