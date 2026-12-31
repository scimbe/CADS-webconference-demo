// Admin-only panel for reviewing/approving/declining login-allowlist access
// requests (people who hit /request-access.html because the gate's
// allowlist rejected them) -- distinct from the separate "contact requests"
// feature (someone wanting to be added as a contact, contacts.js), which
// is a different concept entirely despite the similar name. Split out of
// app.js as part of the client-code consolidation
// (CADS-webconference-demo#91); every function/const here is a verbatim
// move, comments included, with no behavior change.

import { t } from './texts.js';
import { accessRequestsList, accessRequestsEmpty, accessRequestsBadge, msgMenuToggle, showAlertOverlay, showConfirmOverlay, log } from './ui-dom.js';
import { api } from './contacts.js';

const KEYCLOAK_ADMIN_CONSOLE_BASE = 'https://auth.bunsenbrenner.org/admin/master/console/#/ct-demo/users';
function keycloakAdminConsoleLink(email) {
  return `${KEYCLOAK_ADMIN_CONSOLE_BASE}?search=${encodeURIComponent(email)}`;
}

// CADS-webconference-demo#36: admin-only panel listing everyone who hit
// /request-access.html because the login allow-list rejected them.
// Approve grants login (same control-plane call /allowlist/add uses) and
// clears the request; Decline just clears it. Both server-side calls are
// admin-gated independently of this UI (see the bridge's own comment).
async function refreshAccessRequests() {
  const resp = await api('/access-requests');
  if (!resp.error) { renderAccessRequests(resp.requests || [], resp.full); return; }
  accessRequestsEmpty.textContent = t('The access requests could not be loaded.'); // those already shown stay
  accessRequestsEmpty.hidden = false;
}
const failed = () => showAlertOverlay({ title: t('That did not work'), body: t('Please try again later.') });

// Somebody has flooded the list, and the bridge refuses new requests until there is room.
function clearRow() {
  const li = document.createElement('li');
  li.style.cursor = 'default';
  const text = document.createElement('div');
  text.className = 'msg-row-body';
  text.textContent = t('Too many requests. New ones are refused until the list has been cleared.');
  const actions = document.createElement('div');
  actions.className = 'msg-request-actions';
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'decline';
  b.textContent = t('Clear the list');
  b.addEventListener('click', async () => {
    if (!await showConfirmOverlay({ title: t('Clear the list?'), body: t('Whoever really wants to join has to ask again.'), confirmLabel: t('Clear the list') })) return;
    if ((await api('/access-requests/clear', { body: {} })).error) failed();
    refreshAccessRequests();
  });
  actions.append(b);
  li.append(text, actions);
  return li;
}

// Robustness audit finding (proactive review, not yet live-reproduced):
// refreshAccessRequests() isn't only called on demand -- dialer.js runs it
// on a 15s pollEvery poll, entirely independent of any in-flight Approve/
// Dismiss click. renderAccessRequests rebuilds every row from scratch on
// each call, so if that poll lands while a click's own `await api(...)`
// is still pending (a real, non-rare timing coincidence -- roughly a
// multi-second window out of every 15s), the row for that same
// still-pending email gets replaced with a FRESH, enabled pair of
// buttons, silently undoing the disabled-flag guard the click handler had
// just set. The admin (or the same rapid double-click) could then fire a
// second concurrent approve/decline for the same email -- worse, Approve
// and Dismiss are two separate buttons that never checked each other, so
// clicking one and then the other on the same row before the first
// resolves races two different bridge-side mutations (grant-then-delete
// vs. delete-only) against the same pending-request entry. Tracked here
// instead of on the (dialer.js#40-disable-guard-alone) precedent because
// a periodic background render, not just a same-button double-click, is
// what invalidates that guard -- the fix needs state that survives a
// full row rebuild, so it lives in this module-scope Set rather than on
// the (freshly recreated every render) button element itself.
const inFlightRequestActions = new Set(); // emails currently mid-approve/decline

function renderAccessRequests(requests, full = false) {
  accessRequestsList.querySelectorAll('li:not(#access-requests-empty)').forEach((li) => li.remove());
  accessRequestsEmpty.textContent = t('No pending requests.');
  accessRequestsEmpty.hidden = requests.length > 0;
  for (const badge of [accessRequestsBadge, document.getElementById('menu-badge')]) {
    badge.hidden = requests.length === 0;
    badge.textContent = String(requests.length);
  }
  msgMenuToggle.setAttribute('aria-label', requests.length ? t('Menu, access requests: {n}', { n: requests.length }) : t('Menu'));
  if (full) accessRequestsList.append(clearRow());
  for (const { email } of requests) {
    const li = document.createElement('li');
    li.style.cursor = 'default';
    const nameEl = document.createElement('div');
    nameEl.className = 'msg-row-body';
    nameEl.textContent = email;
    const actions = document.createElement('div');
    actions.className = 'msg-request-actions';
    const busy = inFlightRequestActions.has(email); // survives this row being torn down and rebuilt mid-action, see comment above
    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'accept';
    approveBtn.textContent = t('Admit');
    approveBtn.disabled = busy;
    approveBtn.addEventListener('click', async () => {
      inFlightRequestActions.add(email);
      approveBtn.disabled = true;
      declineBtn.disabled = true;
      try {
        // CADS-webconference-demo#41 (finding 1): no callerEmail to send --
        // the bridge derives the admin check from X-Gate-Email itself now,
        // same as /api/is-admin (#46). Never actually a real admin proof to
        // begin with; sending it was misleading.
        const resp = await api('/access-requests/approve', { body: { email } });
        if (resp.error) { log(`couldn't admit ${email}: ${resp.error}`); failed(); }
      } finally {
        inFlightRequestActions.delete(email);
      }
      // Refreshed unconditionally (success or failure) rather than just
      // locally re-enabling the buttons on error -- a failed approve
      // leaves the request still pending server-side, so re-fetching is
      // the authoritative way to get back to a correct, enabled row,
      // instead of assuming local state matches the server's.
      refreshAccessRequests();
    });
    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'decline';
    declineBtn.textContent = t('Dismiss');
    declineBtn.disabled = busy;
    declineBtn.addEventListener('click', async () => {
      inFlightRequestActions.add(email);
      approveBtn.disabled = true;
      declineBtn.disabled = true;
      try {
        if ((await api('/access-requests/decline', { body: { email } })).error) failed();
      } finally {
        inFlightRequestActions.delete(email);
      }
      refreshAccessRequests();
    });
    actions.append(approveBtn, declineBtn);
    li.append(nameEl, actions);
    accessRequestsList.appendChild(li);
  }
}

export {
  KEYCLOAK_ADMIN_CONSOLE_BASE,
  keycloakAdminConsoleLink,
  refreshAccessRequests,
  renderAccessRequests,
};
