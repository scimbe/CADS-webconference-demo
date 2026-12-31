// See app-login.html. The code goes to the app's package only; it is useless without the secret that app kept.
const challenge = new URLSearchParams(location.search).get('c') || '';
const button = document.getElementById('confirm');
const note = document.getElementById('note');
const start = `/api/device/app-login?c=${encodeURIComponent(challenge)}`;
document.getElementById('other').href =
  `https://bunsenbrenner.org/gate/start?host=${encodeURIComponent(location.host)}&return=${encodeURIComponent(start)}`;

function fail(text, e) {
  console.error('app login:', e.message);
  note.textContent = text;
  note.hidden = false;
}

async function call(path, options) {
  const resp = await fetch(path, { redirect: 'manual', ...options });
  if (resp.type === 'opaqueredirect') { location.href = start; throw new Error('login required'); }
  const body = await resp.json();
  if (!resp.ok) throw new Error(body.error || `http ${resp.status}`);
  return body;
}

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const { code } = await call('/api/device/handover', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ challenge }),
    });
    location.href = `intent://login?code=${code}#Intent;scheme=familienruf;package=org.bunsenbrenner.webconference.family;end`;
  } catch (e) {
    fail('Das hat nicht geklappt. Bitte in der App neu beginnen.', e);
  }
  button.disabled = false;
});

call('/api/whoami').then(({ email }) => {
  if (!email) throw new Error('no account');
  document.getElementById('who').textContent = email;
  button.disabled = false;
}).catch((e) => fail('Die Anmeldung ist gerade nicht erreichbar. Bitte später noch mal versuchen.', e));
