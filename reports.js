// Error reports to the family's own bridge (bridge/reports.js), sent by themselves: a call that did not end properly and
// errors of this page. What people say, write or show is never in them; addresses and keys are masked before they leave.
// The Android app reports its own crashes itself.
const QUEUE_KEY = 'ct-webconference-reports';
const CALL_KEY = 'ct-webconference-open-call';
const MAX_QUEUED = 5;
const MAX_ERRORS = 3; // per page load
const LINES = 40;

const mask = (text) => String(text).replace(/[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/g, '<mail>')
  .replace(/\b(grant|holderPriv|noisePriv|token|key|code)=[^&\s"]+/gi, '$1=<key>')
  .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4}:?)*/gi, '<ip>') // needs more colons than a time of day has
  .replace(/\b[0-9a-f]{24,}\b/gi, '<key>').replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, '<ip>');
const readJson = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } };
const recentLines = () => [...document.getElementById('log').children].slice(-LINES).map((e) => mask(e.textContent).slice(0, 300));

let appVersion = '';
const setAppVersion = (version) => { appVersion = `Familienruf ${version}`; };

function report(kind, detail, { at = Date.now(), lines = recentLines() } = {}) {
  try {
    const queue = [...(readJson(QUEUE_KEY) || []), { kind, at, detail: mask(detail).slice(0, 4000), lines }].slice(-MAX_QUEUED);
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (_) { return; }
  void sendReports();
}
let sending = false;
async function sendReports() {
  if (sending) return;
  sending = true;
  try {
    for (;;) {
      const [first, ...rest] = readJson(QUEUE_KEY) || [];
      if (!first) return;
      const r = await fetch('/api/report', {
        method: 'POST', redirect: 'manual', keepalive: true, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...first, app: appVersion || 'browser', system: navigator.userAgent }),
      });
      if (!r.ok && r.status !== 400 && r.status !== 503) return; // signed out or no network: with the next page
      localStorage.setItem(QUEUE_KEY, JSON.stringify(rest));
    }
  } catch (_) { /* no network: with the next page */ } finally { sending = false; }
}

// ---- One call. While it runs, its last lines are kept on this device, in case this page never gets to say how it ended.
let call = null; // {startedAt, bad}
const keep = () => { try { localStorage.setItem(CALL_KEY, JSON.stringify({ at: call.startedAt, seen: Date.now(), lines: recentLines() })); } catch (_) {} };
function callStarted() {
  if (call) return; // the same call goes on over the direct channel
  call = { startedAt: Date.now(), bad: null };
  keep();
  call.timer = setInterval(keep, 10000);
}
const callWentWrong = (reason) => { if (call) call.bad ??= reason; };
function callEnded() {
  if (!call) return;
  const { startedAt, bad, timer } = call;
  clearInterval(timer);
  call = null;
  localStorage.removeItem(CALL_KEY);
  if (bad) report('call-lost', `${bad} -- after ${Math.round((Date.now() - startedAt) / 1000)} s`);
}
// Closing the tab or reloading is somebody's decision; a crash never gets here.
window.addEventListener('pagehide', () => { if (call) callEnded(); });

function reportLastCall() {
  const left = readJson(CALL_KEY);
  if (left && !call && Date.now() - left.seen > 15000) { // younger: may be running in another tab
    localStorage.removeItem(CALL_KEY);
    report('call-cut-off', `the page went away during a call, last seen ${Math.round((left.seen - left.at) / 1000)} s after its start`, { at: left.seen, lines: left.lines });
  }
  void sendReports();
}

let errors = 0;
const pageError = (what) => { if (errors++ < MAX_ERRORS) report('page-error', what); };
window.addEventListener('error', (e) => { if (e.message) pageError(`${e.message} at ${e.filename}:${e.lineno}\n${e.error?.stack || ''}`); });
window.addEventListener('unhandledrejection', (e) => pageError(`unhandled: ${e.reason?.stack || e.reason}`));

// Filters that load and then do nothing leave no error behind. One report per page load.
let filtersReported = false;
const reportFilters = (what) => { if (!filtersReported) { filtersReported = true; report('filters', what); } };

export { report, reportFilters, setAppVersion, callStarted, callWentWrong, callEnded, reportLastCall };
