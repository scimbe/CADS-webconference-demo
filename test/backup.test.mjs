// scripts/backup.sh and restore.sh on throwaway folders: what comes back is what was there, damage is noticed, 14 stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/with-bridge.mjs';

const run = (script, ...args) => spawnSync('bash', [path.join(ROOT, 'scripts', script), ...args], { encoding: 'utf8' });
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const backups = (dir) => fs.readdirSync(dir).filter((f) => /\.(gz|age|enc)$/.test(f)).sort();

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-backup-'));
  const [state, target] = ['state', 'target'].map((d) => { fs.mkdirSync(path.join(dir, d)); return path.join(dir, d); });
  fs.writeFileSync(path.join(state, 'sync-store.json'), '{"oma@x.com":"geheim"}');
  fs.mkdirSync(path.join(state, 'sync-store.json.d'));
  fs.writeFileSync(path.join(state, 'sync-store.json.d', 'abc.json'), '{}');
  fs.mkdirSync(path.join(state, 'mailbox'), { mode: 0o700 });
  fs.writeFileSync(path.join(state, 'mailbox', 'item 1'), Buffer.from([0, 255, 10, 13]));
  return { dir, state, target };
}

function roundTrip(suffix, backupKey, restoreKey) {
  const { dir, state, target } = setup();
  try {
    const keyArgs = (k) => (k ? ['-k', k(dir)] : []);
    const saved = run('backup.sh', ...keyArgs(backupKey), '-s', state, target);
    assert.equal(saved.status, 0, saved.stderr);
    assert.doesNotMatch(saved.stdout + saved.stderr, /geheim|passwort/);
    assert.equal(/not encrypted/.test(saved.stderr), !backupKey);
    const [file] = backups(target);
    assert.ok(file.endsWith(suffix), file);
    if (backupKey) assert.notEqual(spawnSync('tar', ['-tzf', path.join(target, file)]).status, 0, 'readable without the key');
    fs.writeFileSync(path.join(state, 'sync-store.json'), '{}');
    fs.writeFileSync(path.join(state, 'newer.json'), '1');
    const back = run('restore.sh', ...keyArgs(restoreKey), '-s', state, path.join(target, file));
    assert.equal(back.status, 0, back.stderr);
    assert.equal(fs.readFileSync(path.join(state, 'sync-store.json'), 'utf8'), '{"oma@x.com":"geheim"}');
    assert.deepEqual([...fs.readFileSync(path.join(state, 'mailbox', 'item 1'))], [0, 255, 10, 13]);
    const [old] = fs.readdirSync(state).filter((f) => f.startsWith('before-restore-'));
    assert.deepEqual(fs.readdirSync(state).sort(), [old, 'mailbox', 'sync-store.json', 'sync-store.json.d']);
    assert.deepEqual(fs.readdirSync(path.join(state, 'sync-store.json.d')), ['abc.json', 'abc.unsaved']); // see bridge/sync-store.js
    assert.deepEqual(fs.readdirSync(path.join(state, old)).sort(), ['mailbox', 'newer.json', 'sync-store.json', 'sync-store.json.d']);
    fs.appendFileSync(path.join(target, file), 'x');
    assert.match(run('restore.sh', ...keyArgs(restoreKey), '-s', state, path.join(target, file)).stderr, /damaged/);
  } finally { fs.rmSync(dir, { recursive: true }); }
}

test('backup and restore, plain', () => roundTrip('.tar.gz'));

const passphrase = (dir) => { const f = path.join(dir, 'pass'); fs.writeFileSync(f, 'passwort\n'); return f; };
test('backup and restore with openssl', { skip: !has('openssl') }, () => roundTrip('.enc', passphrase, passphrase));

test('backup and restore with age', { skip: !has('age-keygen') }, () => {
  const identity = (dir) => path.join(dir, 'identity');
  roundTrip('.age', (dir) => {
    execFileSync('age-keygen', ['-o', identity(dir)], { stdio: 'ignore' });
    const recipients = path.join(dir, 'recipients');
    fs.writeFileSync(recipients, execFileSync('age-keygen', ['-y', identity(dir)]));
    return recipients;
  }, identity);
});

test('the 14 newest stay, other files are left alone, an empty state is refused', () => {
  const { dir, state, target } = setup();
  try {
    for (let i = 10; i < 30; i++) fs.writeFileSync(path.join(target, `bridge-state-202501${i}T000000Z.tar.gz`), '');
    fs.writeFileSync(path.join(target, 'photos.tar.gz'), '');
    assert.equal(run('backup.sh', '-s', state, target).status, 0);
    const left = backups(target).filter((f) => f.startsWith('bridge-state-'));
    assert.equal(left.length, 14);
    assert.equal(left[0], 'bridge-state-20250117T000000Z.tar.gz');
    assert.ok(fs.existsSync(path.join(target, 'photos.tar.gz')));
    fs.rmSync(state, { recursive: true });
    fs.mkdirSync(state);
    assert.match(run('backup.sh', '-s', state, target).stderr, /empty/);
    assert.equal(backups(target).length, 15);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
