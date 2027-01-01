// "Phones and tablets" in the menu: the family app's signed-in devices (bridge/device-passes.js), each with a Lock button.
// Admins see everybody's, others their own.
import { t } from './texts.js';
import { showConfirmOverlay, log } from './ui-dom.js';
import { api } from './contacts.js';
import { inFamilyApp } from './native-app.js';

const details = document.getElementById('devices-details');
const list = document.getElementById('devices-list');

function row(text, button) {
  const li = document.createElement('li');
  li.style.cursor = 'default';
  const body = document.createElement('div');
  body.className = 'msg-row-body';
  body.textContent = text;
  li.append(body, ...(button ? [button] : []));
  return li;
}

async function refresh() {
  const resp = await api('/device/list');
  if (resp.error) { log(`device list: ${resp.error}`); list.replaceChildren(row(t('The devices could not be loaded. Please try again later.'))); return; }
  list.replaceChildren(...resp.devices.map((device) => {
    const lock = document.createElement('button');
    lock.type = 'button';
    lock.className = 'decline';
    lock.style.flexShrink = '0';
    lock.textContent = t('Lock');
    lock.addEventListener('click', async () => {
      if (!await showConfirmOverlay({
        title: t('Lock {name}?', { name: device.name }), body: t('It is signed out and can no longer call, chat or ring until somebody signs in there again.'), confirmLabel: t('Lock'),
      })) return;
      lock.disabled = true;
      const result = await api('/device/revoke', { body: { id: device.id } });
      if (result.error) { log(`lock device: ${result.error}`); list.prepend(row(t('{name} could not be locked. Please try again.', { name: device.name }))); } else await refresh();
      lock.disabled = false;
    });
    return row(`${device.name} · ${device.email} · ${device.app ? `Familienruf ${device.app} · ` : ''}${t('last used {date}', { date: new Date(device.lastUsedAt).toLocaleDateString() })}`, lock);
  }));
  if (!resp.devices.length) list.replaceChildren(row(t('No devices.')));
}

function setupDeviceList() {
  details.hidden = inFamilyApp; // a device must not be able to lock the others
  details.addEventListener('toggle', () => { if (details.open) refresh(); });
}

export { setupDeviceList };
