// Calls nobody answered: a mark at the contact until somebody opens the chat or calls back. The bridge decides what
// counts as missed (cancelled, timed out, busy; never declined). It tells an open client over its socket and the Android
// app by push; the app passes on what came in while this client was not running, so the same call may arrive twice.
import { mapFor } from './kid-store.js';
import { reportMissedSeen } from './native-app.js';

let missed = null; // email -> time of the latest one
let seen = null;   // email -> time of the latest one somebody has seen
let changed = () => {};

function setupMissedCalls(myEmail, onChange) {
  missed = mapFor('missed', myEmail);
  seen = mapFor('missed-seen', myEmail);
  changed = onChange;
}
const missedAt = (email) => missed?.get(email) || null;
function noteMissed(email, at) {
  if (!missed || !Number.isFinite(at) || at <= (seen.get(email) || 0) || at <= (missedAt(email) || 0)) return;
  missed.set(email, at);
  changed();
}
function missedSeen(email) {
  const at = missedAt(email);
  if (!at) return;
  seen.set(email, at);
  missed.set(email, null);
  reportMissedSeen(email.toLowerCase());
  changed();
}

export { setupMissedCalls, missedAt, noteMissed, missedSeen };
