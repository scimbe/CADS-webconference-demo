// The native agent and the browser half speak the same protocol: their pins must not move apart (issue #29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

const FILES = ['Agent.Dockerfile', 'build-wasm.sh', 'compose.webconference-demo.yml', 'compose.webconference-demo.selfservice.yml'];
const refs = (dir) => FILES.map((f) => /CT_AGENT_REF(?:=|:-)([0-9a-f]{40})/.exec(fs.readFileSync(path.join(dir, f), 'utf8'))?.[1]);

test('all four ct-agent pins agree and the binary has a checksum here', () => {
  assert.ok(refs(ROOT)[0]);
  assert.deepEqual(refs(ROOT), Array(4).fill(refs(ROOT)[0]));
  assert.match(fs.readFileSync(path.join(ROOT, 'Agent.Dockerfile'), 'utf8'), /^ARG CT_AGENT_SHA256=[0-9a-f]{64}$/m);
});

test('bump-ct-agent.sh moves version, commit and checksum together', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-pins-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    for (const f of [...FILES, 'scripts/bump-ct-agent.sh']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
    execFileSync('bash', [path.join(dir, 'scripts/bump-ct-agent.sh'), 'v9.8.7', 'a'.repeat(40), 'b'.repeat(64)]);
    assert.deepEqual(refs(dir), Array(4).fill('a'.repeat(40)));
    assert.match(fs.readFileSync(path.join(dir, 'Agent.Dockerfile'), 'utf8'), new RegExp(`VERSION=v9.8.7\nARG CT_AGENT_REF=a{40}\nARG CT_AGENT_SHA256=b{64}\n`));
    assert.deepEqual(fs.readdirSync(dir).sort(), [...FILES, 'scripts'].sort());
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('base images are pinned by digest', () => {
  for (const f of ['Agent.Dockerfile', 'Caddy.Dockerfile', 'bridge/Dockerfile']) {
    for (const line of fs.readFileSync(path.join(ROOT, f), 'utf8').match(/^FROM .*/gm)) assert.match(line, /@sha256:[0-9a-f]{64}/, f);
  }
});
