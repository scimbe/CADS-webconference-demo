// "Back" as in any messenger: the phone's back gesture closes the topmost open thing (dialog, menu, chat) and only
// leaves the app when nothing is open. What is open is read from the page itself, so whoever opens or closes something
// does not have to tell this module.
// Android app: it asks here on every back gesture (native-app.js). Browser: one extra history entry while something is
// open, which the back gesture then uses up instead of leaving the page.
import {
  messengerShell, msgMenu, msgBackBtn, tabChats, tabRequests, practiceScreen, practiceDoneBtn, callScreen,
  incomingCard, filterMenu,
} from './ui-dom.js';
import { inFamilyApp, setBackAvailable } from './native-app.js';
import { closeFilterMenu } from './video-filters.js';
import { kidLayer } from './kid.js';
import { postLayer } from './kid-post.js';
import { cameraLayer } from './chat-camera.js';
import { groupLayer } from './group-ui.js';
import { closeActions } from './touch.js';

const confirmOverlay = document.getElementById('confirm-overlay');
const confirmCancel = document.getElementById('confirm-overlay-cancel');
const confirmOk = document.getElementById('confirm-overlay-ok');
const mediaViewer = document.getElementById('media-viewer');
const stickerPanel = document.getElementById('msg-sticker-panel');
const actionSheet = document.getElementById('action-sheet');
const phoneLayout = matchMedia('(max-width:859px)');

const msgConversationHidden = () => document.getElementById('msg-conversation').hidden;
const messenger = () => !messengerShell.hidden && callScreen.hidden;
// topmost first
const LAYERS = [
  { open: () => !confirmOverlay.hidden, close: () => (confirmCancel.hidden ? confirmOk : confirmCancel).click() },
  { open: () => !actionSheet.hidden, close: closeActions },
  { open: () => !mediaViewer.hidden, close: () => mediaViewer.click() },
  cameraLayer,
  groupLayer,
  postLayer,
  kidLayer,
  { open: () => !practiceScreen.hidden, close: () => practiceDoneBtn.click() },
  { open: () => !callScreen.hidden && !filterMenu.hidden, close: closeFilterMenu },
  { open: () => messenger() && !msgMenu.hidden, close: () => { msgMenu.hidden = true; } },
  { open: () => messenger() && !msgConversationHidden() && !stickerPanel.hidden, close: () => { stickerPanel.hidden = true; } },
  { open: () => messenger() && phoneLayout.matches && messengerShell.dataset.conversationOpen === '1', close: () => msgBackBtn.click() },
  { open: () => messenger() && tabRequests.classList.contains('active'), close: () => tabChats.click() },
];
// A ringing call is answered or declined on purpose, never by a back gesture.
const topLayer = () => (incomingCard.hidden ? LAYERS.find((l) => l.open()) : undefined);

function goBack() {
  topLayer()?.close();
}

let entry = !inFamilyApp && !!history.state?.wcLayer; // left over from before a reload
let leaving = false;
function sync() {
  const open = !!topLayer();
  if (inFamilyApp) { setBackAvailable(open); return; }
  if (leaving || open === entry) return;
  entry = open;
  if (open) history.pushState({ wcLayer: true }, '');
  else { leaving = true; history.back(); }
}

function setupNavigation() {
  if (!inFamilyApp) {
    window.addEventListener('popstate', () => {
      if (leaving) leaving = false; // our own history.back()
      else if (entry) { entry = false; goBack(); }
      sync();
    });
  }
  const watch = new MutationObserver(sync);
  for (const el of [confirmOverlay, actionSheet, document.getElementById('kid-stage'), document.getElementById('kid-post'), document.getElementById('chat-camera'), document.getElementById('group-dialog'), mediaViewer, stickerPanel, practiceScreen, callScreen, filterMenu, msgMenu, messengerShell, incomingCard, tabRequests]) {
    watch.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'data-conversation-open'] });
  }
  phoneLayout.addEventListener('change', sync);
  sync();
}

export { setupNavigation, goBack };
