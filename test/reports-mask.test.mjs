// What reports.js masks before a report leaves the device.
import test from 'node:test';
import assert from 'node:assert/strict';

const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) };
globalThis.window = { addEventListener() {} };
globalThis.fetch = async () => ({ ok: false, status: 401 }); // signed out: everything stays in the queue
const { report } = await import(`data:text/javascript,${encodeURIComponent((await import('node:fs')).readFileSync(new URL('../reports.js', import.meta.url), 'utf8'))}`);
const masked = (line) => {
  stored.clear();
  report('page-error', line, { lines: [] });
  return JSON.parse([...stored.values()][0])[0].detail;
};

test('addresses of both kinds are masked', () => {
  assert.equal(masked('ack r=2001:db8:85a3:12:34:8a2e:370:7334 sp=0'), 'ack r=<ip> sp=0');
  assert.equal(masked('ack r=2001:db8::1 sp=0'), 'ack r=<ip> sp=0');
  assert.equal(masked('ack r=192.0.2.4 sp=0'), 'ack r=<ip> sp=0');
});
test('times and places in the code stay readable', () => {
  for (const line of ['[12:34:56.789] joined', 'at app.js:12:34', '2026-01-02T12:34:56.789Z']) assert.equal(masked(line), line);
});
