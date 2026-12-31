// "Phones and tablets" in the menu: the family app's signed-in devices (bridge/device-passes.js), each with a Lock button.
// Admins see everybody's, others their own.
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
  if (resp.error) { list.replaceChildren(row(`Couldn't load the devices: ${resp.error}`)); return; }
  list.replaceChildren(...resp.devices.map((device) => {
    const lock = document.createElement('button');
    lock.type = 'button';
    lock.className = 'decline';
    lock.style.flexShrink = '0';
    lock.textContent = 'Lock';
    lock.addEventListener('click', async () => {
      lock.disabled = true;
      const result = await api('/device/revoke', { body: { id: device.id } });
      if (result.error) list.prepend(row(`Couldn't lock ${device.name}: ${result.error}`));
      else await refresh();
      lock.disabled = false;
    });
    return row(`${device.name} · ${device.email} · last used ${new Date(device.lastUsedAt).toLocaleDateString()}`, lock);
  }));
  if (!resp.devices.length) list.replaceChildren(row('No devices.'));
}

function setupDeviceList() {
  details.hidden = inFamilyApp; // a device must not be able to lock the others
  details.addEventListener('toggle', () => { if (details.open) refresh(); });
}

export { setupDeviceList };
