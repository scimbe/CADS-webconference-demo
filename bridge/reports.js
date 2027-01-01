// Error reports of the family's clients: crashes, a page that hung, calls that did not end properly (reports.js of the
// web client, Reports.kt of the Android app). Technical figures only; addresses and keys are masked there and here again.
const crypto = require('crypto');
const fs = require('fs');

const KEEP_MS = 30 * 24 * 3600 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_DETAIL = 8000;
const MAX_LINES = 60;
const MAX_LINE = 300;

const mask = (text, max) => String(text ?? '').slice(0, max * 2)
  .replace(/[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/g, '<mail>').replace(/\b(grant|holderPriv|noisePriv|token|key|code)=[^&\s"]+/gi, '$1=<key>')
  .replace(/\b[0-9a-f]{24,}\b/gi, '<key>').replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
  .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4}:?)*/gi, '<ip>').slice(0, max);

// Tells people apart in reports and logs, names nobody.
const who = (email) => crypto.createHash('sha256').update(email).digest('hex').slice(0, 8);

// Without `file` reports are off and the route answers 503.
function createReports({ file, now = Date.now }) {
  const read = () => {
    try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  function sweep() {
    const lines = read();
    let rest = lines.filter((l) => { try { return now() - Date.parse(JSON.parse(l).at) < KEEP_MS; } catch (_) { return false; } });
    while (rest.length && rest.reduce((n, l) => n + l.length + 1, 0) > MAX_BYTES) rest = rest.slice(Math.ceil(rest.length / 4));
    if (rest.length === lines.length) return;
    fs.writeFileSync(`${file}.tmp`, rest.map((l) => `${l}\n`).join(''), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  // -> null, or what is wrong with it
  function add(email, device, { kind, at, app, system, detail, lines }) {
    if (!/^[a-z-]{1,30}$/.test(kind || '')) return 'bad kind';
    const report = {
      at: new Date(now()).toISOString(),
      happened: Number.isFinite(at) && at > 0 && at < 8e15 ? new Date(at).toISOString() : undefined,
      who: who(email),
      device: device && mask(device, 80), kind, app: mask(app, 40), system: mask(system, 300), detail: mask(detail, MAX_DETAIL),
      lines: Array.isArray(lines) ? lines.slice(-MAX_LINES).map((l) => mask(l, MAX_LINE)) : [],
    };
    fs.appendFileSync(file, `${JSON.stringify(report)}\n`, { mode: 0o600 });
    if (fs.statSync(file).size > MAX_BYTES) sweep();
    return null;
  }
  return { enabled: !!file, add, sweep };
}

module.exports = { createReports, who };
