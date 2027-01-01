// node --test test/*.test.mjs -- error reports of the clients (bridge/reports.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { withBridge } from './helpers/with-bridge.mjs';

const { createReports } = createRequire(import.meta.url)('../bridge/reports.js');
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wc-reports-')), 'reports.jsonl');
const read = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const send = (base, body, as) => fetch(`${base}/api/report`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(as && { 'x-gate-email': as }) }, body: JSON.stringify(body),
});

test('a report is kept without names, addresses and keys', async () => {
  const file = tmp();
  await withBridge({ WEBCONFERENCE_REPORTS_FILE: file }, async (base) => {
    assert.equal((await send(base, { kind: 'app-crash' })).status, 401);
    assert.equal((await send(base, { kind: '<script>' }, 'oma@x.com')).status, 400);
    const r = await send(base, {
      kind: 'call-lost', at: 1767200000000, app: 'Familienruf 0.6.3', system: 'Android 14',
      detail: `lost mama@x.com ${'ab'.repeat(32)} at 10.0.0.7`, lines: ['?grant=secret.1&role=callee', 'from oma@x.com'],
    }, 'oma@x.com');
    assert.equal(r.status, 200);
  });
  const [report, ...more] = read(file);
  assert.equal(more.length, 0);
  assert.equal(report.detail, 'lost <mail> <key> at <ip>');
  assert.deepEqual(report.lines, ['?grant=<key>&role=callee', 'from <mail>']);
  assert.ok(!JSON.stringify(report).includes('x.com'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('old reports go, and the file cannot grow without end', () => {
  const file = tmp();
  let time = Date.parse('2026-01-01');
  const reports = createReports({ file, now: () => time });
  reports.add('a@x.com', '', { kind: 'old' });
  time += 31 * 24 * 3600 * 1000;
  reports.add('a@x.com', '', { kind: 'new' });
  reports.sweep();
  assert.deepEqual(read(file).map((r) => r.kind), ['new']);
  for (let i = 0; i < 700; i++) reports.add('a@x.com', '', { kind: 'big', detail: 'x '.repeat(4000) });
  assert.ok(fs.statSync(file).size <= 4 * 1024 * 1024);
});

test('without the variable the route is off', async () => {
  await withBridge({}, async (base) => assert.equal((await send(base, { kind: 'x' }, 'a@x.com')).status, 503));
});

test('IPv6 addresses are masked, times and code positions are not', () => {
  const file = tmp();
  const lines = ['OK relay-only r=2001:db8:85a3:12:34:8a2e:370:7334 sp=0', 'r=2001:db8::1 sp=0', '12:34:56.789 app.js:12:34 2026-01-01T12:34:56Z'];
  createReports({ file }).add('a@x.com', '', { kind: 'x', lines });
  assert.deepEqual(read(file)[0].lines, ['OK relay-only r=<ip> sp=0', 'r=<ip> sp=0', lines[2]]);
});

test('a clean-up that fails does not stop the bridge', async () => {
  const file = tmp();
  fs.writeFileSync(file, `${JSON.stringify({ at: new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString(), kind: 'old' })}\n`);
  fs.mkdirSync(`${file}.tmp`); // as good as a full disk
  const log = {};
  await withBridge({ WEBCONFERENCE_REPORTS_FILE: file }, async (base) => assert.equal((await fetch(`${base}/healthz`)).status, 200), { log });
  assert.match(log.text, /could not clean up the error reports/);
});
