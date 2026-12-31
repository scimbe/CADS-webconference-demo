// The family app keeps this page for days, so a new version of the website would only show after the app was closed
// completely. /web-version.txt (made by Caddy.Dockerfile) changes with every release; a page that is older than it
// loads itself again -- on "Check for updates", or by itself when nobody is using it.
const LOOK_EVERY_MS = 10 * 60 * 1000;
const AWAY_MS = 5 * 60 * 1000; // shorter absences are a file picker or a glance at another app
const HANDS_OFF_MS = 1500;

let mine = null;
let usedAt = 0;
let hiddenSince = document.hidden ? Date.now() : 0;

async function onServer() {
  try {
    const r = await fetch('/web-version.txt', { cache: 'no-store' });
    const text = r.ok ? (await r.text()).trim() : '';
    return /^[0-9a-f]{12,64}$/.test(text) ? text : null;
  } catch (_) { return null; }
}
async function isNewWebThere() {
  const now = await onServer();
  mine ??= now;
  return !!now && now !== mine;
}
// Somebody, or the app on somebody's behalf, is doing something: not the moment to load anew.
const inUse = () => { usedAt = Date.now(); };

// idle(): nothing is open, running or half written.
async function keepWebFresh(idle) {
  for (const kind of ['pointerdown', 'keydown']) document.addEventListener(kind, inUse, { capture: true, passive: true });
  mine = await onServer();
  setInterval(async () => {
    if (document.hidden && Date.now() - hiddenSince >= AWAY_MS && idle() && await isNewWebThere() && document.hidden && idle()) location.reload();
  }, LOOK_EVERY_MS);
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { hiddenSince = Date.now(); return; }
    const back = Date.now();
    if (back - hiddenSince < AWAY_MS || !await isNewWebThere()) return;
    await new Promise((r) => setTimeout(r, HANDS_OFF_MS));
    if (!document.hidden && usedAt < back && idle()) location.reload();
  });
}

export { keepWebFresh, isNewWebThere, inUse };
