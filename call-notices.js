// Large notices over the picture of the other side. On phones the chat, where such things used to stand, is hidden during
// a call, and the own picture is far too small for text.
import { t } from './texts.js';
import { localEmpty, remoteEmpty } from './ui-dom.js';
import { inFamilyApp, openAppSettings } from './native-app.js';
import { kidMode } from './kid-store.js';

const BIG = 'color:#fff;font:600 1.4rem/1.4 system-ui,sans-serif;text-align:center;';

// media: what getLocalMedia() gave. Says so if somebody has forbidden camera or microphone: nothing else on the screen
// tells why the other side sees nothing, and after two refusals Android does not ask again.
function showOwnMedia(media) {
  if (media.kind !== 'media') localEmpty.textContent = t('No camera');
  document.getElementById('media-denied')?.remove(); // the call may have switched to the other transport
  if (media.reason !== 'NotAllowedError' || kidMode()) return; // a child can neither read nor change it
  const box = document.createElement('div');
  box.id = 'media-denied';
  box.setAttribute('role', 'alert');
  box.style.cssText = `${BIG}position:absolute;left:1rem;right:1rem;bottom:22%;z-index:1;padding:1rem;border-radius:14px;background:rgba(0,0,0,.8)`;
  box.textContent = media.kind === 'media'
    ? t('The camera is not allowed. Nobody can see you.')
    : t('Camera and microphone are not allowed. Nobody can see or hear you.');
  if (inFamilyApp) {
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.textContent = t('Allow');
    allow.style.cssText = 'display:block;margin:.9rem auto 0;padding:.8rem 2rem;border:0;border-radius:99px;background:#fff;color:#000;font:inherit;cursor:pointer';
    allow.onclick = () => openAppSettings('app');
    box.append(allow);
  }
  document.getElementById('remote-tile').append(box);
}

function showPeerNotice(text) {
  remoteEmpty.textContent = text;
  remoteEmpty.style.cssText = `${BIG}padding:1.5rem`;
}

export { showOwnMedia, showPeerNotice };
