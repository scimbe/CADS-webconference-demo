// Messenger/conversation UI: the currently-open conversation pane (right
// pane on desktop, full-screen on mobile below the 859px breakpoint -- see
// index.html's own media query), message bubble rendering (text + file
// attachments), and the blocked-contacts list. Split out of app.js as part
// of the client-code consolidation (CADS-webconference-demo#91); every
// function/const here is a verbatim move, comments included, with no
// behavior change.
//
// Circular with contacts.js, on purpose -- see that module's own header
// comment for the full reasoning (same safe live-binding/hoisted-function
// pattern as everywhere else in this consolidation). dialerChatStore comes
// from chat-glue.js, its permanent home as of that consolidation cycle.

import {
  blockedList, blockedEmpty, dialEmailInput, msgConvPlaceholder, msgConversation,
  messengerShell, convAvatar, convName, convMessages, convStatus, msgCallBtn, msgComposeForm, log,
} from './ui-dom.js';
import { blockedEmails, myContacts, nameOf, canReach, showPresence, setCallNote, outgoingChannel, api, refreshContacts, myEmail, readMarks } from './contacts.js';
import { dialerChatStore } from './chat-glue.js';
import { stickerNode } from './stickers.js';
import { inFamilyApp, canSave, saveToDevice } from './native-app.js';
import { missedSeen } from './missed-calls.js';
import { report } from './reports.js';
import { onPeerNote, takeNote } from './peer-keys.js';
import { kidMode } from './kid-store.js';
import { isGroup, splitMark } from './chatStore.js';
import { groupAt, isMember, authorShown, takeJoined } from './groups.js';
import { authorName, namesOf } from './group-ui.js';
import { loadReactions, onReaction, isSameMessage } from './reactions.js';
import { drawReactions } from './reaction-ui.js';
import { voicePlayer, stopVoice } from './chat-camera.js';
import { t } from './texts.js';

function formatMsgTime(ts) {
  const d = new Date(ts);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function renderBlockedList() {
  blockedList.querySelectorAll('li:not(#blocked-empty)').forEach((li) => li.remove());
  const blocked = blockedEmails.all();
  blockedEmpty.hidden = blocked.length > 0;
  for (const email of blocked) {
    const li = document.createElement('li');
    li.style.cursor = 'default';
    const nameEl = document.createElement('div');
    nameEl.className = 'msg-row-body';
    nameEl.textContent = nameOf(email);
    const unblockBtn = document.createElement('button');
    unblockBtn.type = 'button';
    unblockBtn.className = 'decline';
    unblockBtn.style.flexShrink = '0';
    unblockBtn.textContent = t('Unblock');
    unblockBtn.addEventListener('click', () => {
      blockedEmails.remove(email);
      // Whether they landed on the block list via the conversation's Block
      // button or an admin's Revoke action, unblocking always means "back
      // in my contacts" -- it does NOT restore server login access on its
      // own if that was also revoked (see the revoke panel's own note).
      myContacts.add(email);
      renderBlockedList();
      refreshContacts();
    });
    li.append(nameEl, unblockBtn);
    blockedList.appendChild(li);
  }
}

// State for the currently-open conversation (messenger shell's right pane /
// mobile full-screen conversation view). null when nothing is selected.
let currentConversationEmail = null;
// CADS-webconference-demo#59: every blob: URL appendConvMessage creates for
// a file message is tracked here so it can be revoked before the next
// render replaces it -- without this, URL.createObjectURL was never
// balanced by a revokeObjectURL anywhere, so re-opening an attachment-heavy
// conversation leaked a fresh, unreclaimable set of blob URLs (each pinning
// up to MAX_FILE_BYTES of decrypted bytes) every single time.
let convBlobUrls = [];
function revokeConvBlobUrls() {
  for (const url of convBlobUrls) URL.revokeObjectURL(url);
  convBlobUrls = [];
}

// Robustness audit finding (proactive review, not yet live-reproduced):
// rapidly opening two different conversations (contact A, then contact B
// before A's own presence/history awaits resolve) had no re-entrancy
// guard -- A's call could resume AFTER B's already finished, overwriting
// convStatus with A's stale presence and, worse, clearing convMessages
// and re-rendering A's history into what's now supposed to be B's
// conversation pane, while currentConversationEmail correctly still says
// B. Same class of stale-async-resolution race this codebase has fixed
// several times elsewhere (dialer.js's incomingSocketGeneration,
// contacts.js's refreshContactsInFlight) -- same fix shape: a generation
// counter, checked after each await, so a superseded call's continuation
// never touches UI state a newer call already owns.
let conversationGeneration = 0;
// Robustness audit finding (round 3 spot-check, not yet live-reproduced --
// needs two tabs/devices open for the same identity, one with a
// conversation open, while a message for that same peer is recorded by
// the OTHER tab or relayed via background chat delivery): chatStore.js's
// own header comment already promises "switching tabs shows a
// live-updating, consistent history" via its BroadcastChannel -- but
// nothing in this messenger pane ever subscribed to
// dialerChatStore.onMessage the way chat-glue.js's setupChatChannel
// already does for the in-call chat panel. A message recorded in another
// tab (or by mergeEncryptedRow's own cross-device sync merge, in THIS
// tab) never appeared live in an already-open conversation -- only after
// closing and reopening it (which re-reads history()). Registered once,
// lazily, the first time a conversation is opened (dialerChatStore
// doesn't exist yet at module load time -- see chat-glue.js's own
// setDialerChatStore comment); reuses appendConvMessage's own (from,seq)
// dedupe guard, so this can never double-render a message the initial
// history() load, or backgroundChatSession's own direct call, already
// rendered.
let liveUpdatesRegistered = false;
function ensureLiveUpdatesRegistered() {
  if (liveUpdatesRegistered || !dialerChatStore) return;
  liveUpdatesRegistered = true;
  dialerChatStore.onMessage((msg) => {
    if (msg.peerEmail === currentConversationEmail) appendConvMessage(msg);
  });
  onReaction((which) => redrawReactions((message) => isSameMessage(message, which)));
}
const messages = new WeakMap(); // bubble -> its message
const messageOf = (bubble) => messages.get(bubble);
function redrawReactions(wanted) {
  const atEnd = convMessages.scrollHeight - convMessages.scrollTop - convMessages.clientHeight < 8;
  for (const bubble of convMessages.children) {
    const message = messageOf(bubble);
    if (message && wanted(message)) drawReactions(bubble, message);
  }
  if (atEnd) convMessages.scrollTop = convMessages.scrollHeight;
}
// Name, members and what is possible in the open group; again whenever the group changes.
function showGroupTitle(group) {
  convAvatar.textContent = group.emoji;
  convName.textContent = group.name;
  convStatus.textContent = namesOf(group.members.filter((e) => e !== myEmail.toLowerCase()));
  convStatus.dataset.online = '0';
}
function showGroupHeader() {
  const group = currentConversationEmail && groupAt(currentConversationEmail);
  if (!group) return;
  showGroupTitle(group);
  const member = isMember(group);
  const over = !member || group.members.length === 1; // left, taken out or dissolved
  if (over && !msgComposeForm.hidden) systemLine(member ? t('Nobody can write in it any more. The messages stay.') : t('You are no longer in this group.'));
  const changed = over !== msgComposeForm.hidden;
  msgComposeForm.hidden = over;
  if (changed) redrawReactions(() => true); // whoever cannot write cannot react either
  const joined = takeJoined(group.address);
  if (joined.length) systemLine(t('New in the group: {names}', { names: namesOf(joined) }));
}
function systemLine(text, className = '') {
  const line = document.createElement('div');
  line.className = `chat-msg system ${className}`;
  line.textContent = text;
  convMessages.append(line);
  line.scrollIntoView({ block: 'nearest' });
  return line;
}
// Where the open chat stays while pictures load and the keyboard comes and goes, until somebody scrolls: at its end or at
// the line above the new messages. null: wherever it was scrolled to.
let hold = null;
let newLine = null;
let placed = 0; // where that was last; the pane being anywhere else means that somebody has scrolled
const isAtEnd = () => convMessages.scrollHeight - convMessages.scrollTop - convMessages.clientHeight < 8;
const atEnd = () => { convMessages.scrollTop = convMessages.scrollHeight; };
// The last message that has been read stays in sight above the line, or at least its end.
const atNewLine = () => {
  const read = newLine.previousElementSibling;
  const room = Math.min(read ? read.offsetHeight + 24 : 0, convMessages.clientHeight * 0.4);
  convMessages.scrollTop += newLine.getBoundingClientRect().top - convMessages.getBoundingClientRect().top - room;
};
const place = () => { if (!hold) return; hold(); placed = convMessages.scrollTop; };
// The browser's own way of keeping the place would look like somebody scrolling, so it is only on without `hold`.
const stay = (where) => { hold = where; convMessages.style.overflowAnchor = hold ? 'none' : ''; place(); };
const resized = new ResizeObserver(place);
function dropNewLine() {
  newLine?.remove();
  newLine = null;
  if (hold === atNewLine) stay(isAtEnd() ? atEnd : null);
}
function putNewLine(bubble) {
  dropNewLine();
  newLine = document.createElement('div');
  newLine.className = 'msg-new';
  newLine.setAttribute('role', 'separator');
  newLine.textContent = t('New messages');
  bubble.before(newLine);
}
convMessages.addEventListener('scroll', () => {
  if (hold && Math.abs(convMessages.scrollTop - placed) < 2) return;
  stay(isAtEnd() ? atEnd : null);
}, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) dropNewLine(); else place(); });
// The oldest message of the history that has not been read, by the same rule as the number in the list.
function firstUnread(history, since) {
  let first = null;
  for (const m of [...history].reverse()) {
    if (m.from === 'me' || m.ts <= since) break;
    if (!m.author || authorShown(m.author)) first = m;
  }
  return first && convMessages.querySelector(`.chat-msg.peer[data-seq="${CSS.escape(String(first.seq))}"]`);
}
// While a chat is being opened: what is to happen to its messages once the history is there, else null. What arrives
// meanwhile belongs below it.
let afterHistory = null;
// `email`: a person or the address of a group.
async function openConversation(email) {
  const group = isGroup(email) ? groupAt(email) : null;
  if (isGroup(email) && !group) return;
  const myGeneration = ++conversationGeneration;
  // What became of a call to somebody else does not belong into this chat; a call that still rings keeps its note.
  if (email !== currentConversationEmail && !outgoingChannel) setCallNote('', '');
  const since = myEmail ? readMarks().readUntil(email) : Infinity; // before the list marks it as read
  currentConversationEmail = email;
  afterHistory = dialerChatStore ? [] : null;
  ensureLiveUpdatesRegistered();
  missedSeen(email);
  dialEmailInput.value = group ? '' : email; // dial-form's existing submit handler reads this as the call target
  msgCallBtn.hidden = !!group;
  msgComposeForm.hidden = false;
  msgConvPlaceholder.hidden = true;
  msgConversation.hidden = false;
  messengerShell.dataset.conversationOpen = '1';
  if (group) showGroupTitle(group);
  else {
    convAvatar.textContent = (nameOf(email)[0] || '?').toUpperCase();
    convName.textContent = nameOf(email); // CADS-webconference-demo#54
    const there = canReach(email) ?? (await api(`/presence?email=${encodeURIComponent(email)}`)).online;
    if (myGeneration !== conversationGeneration) return; // superseded by a newer openConversation call while this one was in flight
    showPresence(there);
  }
  stopVoice();
  revokeConvBlobUrls(); // #59 -- release the previous render's file-attachment blob URLs before creating new ones
  convMessages.innerHTML = '';
  hold = newLine = null;
  resized.disconnect();
  resized.observe(convMessages);
  if (dialerChatStore) {
    const [history] = await Promise.all([dialerChatStore.history(email), loadReactions(email)])
      .catch((e) => { log(`history not readable: ${e.message || e}`); return [[]]; });
    if (myGeneration !== conversationGeneration) return; // superseded again during the history load -- don't render into a pane a newer call already owns
    const waiting = afterHistory;
    afterHistory = null;
    for (const m of history) appendConvMessage(m, false);
    for (const run of waiting) run();
    if (group) { showGroupHeader(); group.members.forEach(showPeerNote); } else showPeerNote(email);
    const first = firstUnread(history, since);
    if (first) putNewLine(first);
    stay(newLine ? atNewLine : atEnd); // once, not for every message: that takes long
  }
  await refreshContacts(); // updates the .active row highlight
}

// Shared by history load (openConversation) and a just-composed message
// (msgComposeForm below) so both render identically. `pending` (queued,
// not yet sent over any live channel -- see chatStore's outbox) shows a
// dimmed bubble with "sending…" instead of "you". data-seq (only set for
// my own messages, where seq is always present and unique per
// conversation) lets markConvMessageDelivered below find this exact bubble
// again later and flip it live -- see #49's comment on flushOutbox's
// onDelivered for why that's needed now.
// CADS-webconference-demo#50: formats a byte count the same way any real
// file-transfer UI does (nearest sensible unit, not a raw byte count).
// CADS-webconference-demo#58: an explicit allowlist of raster formats that
// can NEVER carry executable content, not a blocklist of the one bad case
// found so far. `startsWith('image/')` let image/svg+xml through -- SVG is
// XML, can embed <script>, and blob: URLs inherit the ORIGIN of the page
// that created them (this app's own origin). The inline <img src=blob:>
// itself is safe (browsers sandbox SVG loaded that way, no script runs) --
// the actual hole was the "open full-size" link doing a top-level
// target=_blank NAVIGATION to that same blob: URL, which for an SVG
// document DOES execute its script, in this app's own origin, with full
// access to localStorage (identity private keys), IndexedDB, and the gate
// session. A real PoC confirmed this exfiltrates ct-webconference-
// identity:<email> (holderPriv/noisePriv) via one click on a peer-sent
// "image". Anything not in this allowlist (SVG included) now falls
// through to the existing download-only branch below, which never
// navigates to or renders the blob at all -- safe regardless of content,
// same as any other unrecognized file type already was.
const SAFE_INLINE_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif', 'image/x-icon']);
const SAFE_INLINE_VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp']);
const mediaViewer = document.getElementById('media-viewer');
let viewerUrl = null;
// A tap on a picture closes it; a film needs its taps for its own controls.
mediaViewer.onclick = (ev) => {
  if (ev.target.closest('video,.media-note')) return;
  mediaViewer.querySelector('video')?.pause();
  mediaViewer.hidden = true;
  mediaViewer.replaceChildren();
  if (viewerUrl) URL.revokeObjectURL(viewerUrl);
  viewerUrl = null;
};
// Large and playing at once. It has its own address for the film: the chat behind it may be drawn anew meanwhile.
function viewVideo(blob, name) {
  if (viewerUrl) URL.revokeObjectURL(viewerUrl);
  viewerUrl = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.controls = video.playsInline = video.autoplay = true;
  video.setAttribute('aria-label', name);
  video.onerror = () => {
    if (!video.isConnected) return; // closed meanwhile
    report('video', `cannot be played: ${video.error?.code} ${video.error?.message || ''}, ${blob.type}, ${blob.size} bytes`);
    const note = document.createElement('div');
    note.className = 'media-note';
    note.textContent = t('⚠ This device cannot play the video here.');
    if (canSave()) note.append(saveButtonFor(blob, name));
    video.replaceWith(note);
  };
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'media-close';
  close.textContent = '✕';
  close.setAttribute('aria-label', t('Close'));
  video.src = viewerUrl;
  mediaViewer.replaceChildren(video, close);
  mediaViewer.hidden = false;
}
function saveButtonFor(blob, name) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chat-file-load chat-file-save';
  button.textContent = t('💾 Save on this device');
  button.onclick = async () => {
    button.disabled = true;
    const ok = await saveToDevice(blob, name);
    button.textContent = ok ? t('✓ Saved') : t('⚠ Could not be saved');
    button.disabled = ok;
  };
  return button;
}
function viewImage(url, name) {
  const img = document.createElement('img');
  img.src = url;
  img.alt = name;
  mediaViewer.replaceChildren(img);
  mediaViewer.hidden = false;
}
function formatFileSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
const MARKS = { pending: ['🕓', t('waiting to be delivered')], delivered: ['✓', t('sent')] };
function setMeta(meta, time, state) {
  meta.dataset.time = time;
  meta.textContent = time;
  if (!state) return;
  const mark = document.createElement('span');
  [mark.textContent, mark.title] = MARKS[state];
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', mark.title);
  meta.append(' ', mark);
}
// For my message in a group: 🕓 while nobody has it, then ✓ and who is still missing. Without `of` it is a private one.
function setDelivery(meta, time, { waiting, todo = [], of }) {
  setMeta(meta, time, (of ? todo.length >= of : waiting) ? 'pending' : 'delivered');
  if (!of || !todo.length || todo.length >= of) return;
  const missing = document.createElement('span');
  missing.className = 'not-yet';
  missing.textContent = t('not yet: {names}', { names: namesOf(todo) });
  meta.append(' ', missing);
}
function appendDayLine(ts) {
  const day = new Date(ts).toDateString();
  const lines = convMessages.querySelectorAll('.msg-day');
  if (lines.length && lines[lines.length - 1].dataset.day === day) return;
  const line = document.createElement('div');
  line.className = 'msg-day';
  line.dataset.day = day;
  line.textContent = day === new Date().toDateString() ? t('Today')
    : new Date(ts).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  convMessages.appendChild(line);
}
function appendConvMessage(message, scroll = true) {
  if (afterHistory) { afterHistory.push(() => appendConvMessage(message, scroll)); return; }
  let { from, text, ts = Date.now(), pending, corrupted, seq, kind, fileName, fileMimeType, fileSize, blob, load, author, todo, of } = message;
  // Robustness audit finding (round 3 spot-check, not yet live-reproduced --
  // needs a message to arrive via background chat delivery (chat-glue.js's
  // backgroundChatSession, the only caller of this function outside this
  // module) in the same narrow window as openConversation's own presence-
  // fetch/history-load awaits for the SAME peer): a message already captured
  // by openConversation's own dialerChatStore.history() read (because
  // chatStore.record() had already persisted it by then) could ALSO reach
  // this function via that direct, generation-counter-unaware call site,
  // rendering the exact same message as two separate bubbles. data-seq used
  // to be tracked only for 'me' messages (for markConvMessageDelivered's own
  // lookup); tracking it for 'peer' messages too lets a genuine duplicate be
  // detected and skipped here -- (from, seq) is the same dedupe key
  // chatStore.js's own dedupeKey already uses for this exact purpose
  // (peerEmail is implicit: this is always the single currently-open
  // conversation's own pane).
  // CADS-webconference-demo#167: seq ultimately originates from a peer
  // envelope (validated upstream now, but belt-and-suspenders here too --
  // CSS.escape keeps an unexpected value from breaking the selector's
  // syntax instead of throwing and killing the receive loop that called
  // this function).
  const shown = seq != null && convMessages.querySelector(`.chat-msg.${from}[data-seq="${CSS.escape(String(seq))}"]`);
  if (shown && (corrupted || !shown.dataset.corrupted)) return;
  if (!shown) appendDayLine(ts);
  const before = (shown ? shown.previousElementSibling : convMessages.lastElementChild)?.dataset.author;
  if (from === 'peer' && author && !authorShown(author)) {
    if (before === `hidden ${author}`) return; // once is enough
    systemLine(t('Hidden: a message from {name}, who is not one of your contacts.', { name: authorName(author) })).dataset.author = `hidden ${author}`;
    return;
  }
  // From a client that took a group message for a private one: the name of the group stands in front.
  const { mark } = splitMark(kind === 'file' ? fileName : text);
  if (mark && kind === 'file') fileName = splitMark(fileName).rest;
  else if (mark) text = splitMark(text).rest;
  const div = document.createElement('div');
  div.className = `chat-msg ${from}${pending && !(of && todo.length < of) ? ' pending' : ''}`;
  if (seq != null) div.dataset.seq = seq;
  if (from === 'peer' && author) div.dataset.author = author;
  const heading = mark || (from === 'peer' && author && before !== author && authorName(author));
  if (heading) {
    const who = document.createElement('div');
    who.className = 'chat-author';
    who.textContent = heading;
    div.append(who);
  }
  const body = document.createElement('div');
  if (corrupted) {
    // CADS-webconference-demo#24: a record chatStore.history() couldn't
    // decrypt (corrupted/tampered row) comes back with corrupted:true and
    // no text -- show that honestly instead of rendering an empty bubble
    // as if it were a genuine blank message.
    body.textContent = t('⚠ this message could not be decrypted');
    body.style.opacity = '.6';
    div.dataset.corrupted = '1';
  } else if (kind === 'file') {
    // CADS-webconference-demo#50: an image renders inline (click to open
    // full-size in a new tab, same pattern any real messenger uses);
    // anything else renders as a filename + size + download link -- no
    // in-page preview attempted for arbitrary file types.
    const fill = (blob) => {
    const url = URL.createObjectURL(blob);
    convBlobUrls.push(url); // #59 -- revoked by revokeConvBlobUrls() on the next render or conversation close
    body.replaceChildren();
    if (SAFE_INLINE_IMAGE_MIME_TYPES.has(fileMimeType || '')) {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (inFamilyApp) link.onclick = (ev) => { ev.preventDefault(); viewImage(url, fileName || t('image')); }; // it has no tabs
      const img = document.createElement('img');
      img.src = url;
      img.alt = fileName || t('image');
      img.className = 'chat-file-image';
      link.appendChild(img);
      body.appendChild(link);
    } else {
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || 'file';
      link.className = 'chat-file-link';
      link.textContent = `📎 ${fileName || t('file')}`;
      const size = document.createElement('span');
      size.className = 'chat-file-size';
      size.textContent = formatFileSize(fileSize);
      body.append(link, size);
      if (inFamilyApp) link.onclick = (ev) => { ev.preventDefault(); body.append(saveButton); saveButton.click(); }; // a WebView downloads nothing itself
    }
    const saveButton = saveButtonFor(blob, fileName);
    if (canSave()) body.append(saveButton);
    };
    // Big ones are decrypted when somebody wants to see them: a picture once it is on the screen, the rest on a tap.
    if (SAFE_INLINE_VIDEO_MIME_TYPES.has(fileMimeType || '')) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'chat-video';
      play.setAttribute('aria-label', t('Play video {name}', { name: fileName || '' }));
      const label = document.createElement('span');
      const ready = `${t('Video')} · ${formatFileSize(fileSize)}`;
      label.textContent = ready;
      play.append(label);
      const mine = conversationGeneration;
      play.onclick = async () => {
        play.disabled = true;
        label.textContent = t('Loading…');
        const film = blob || await load().catch((e) => { report('video', `not readable: ${e?.message || e}, ${fileSize} bytes`); return null; });
        play.disabled = false;
        label.textContent = film ? ready : t('⚠ Could not be opened -- tap to try again');
        if (!film || mine !== conversationGeneration) return;
        viewVideo(film, fileName || t('Video'));
        if (canSave() && !body.querySelector('.chat-file-save')) body.append(saveButtonFor(film, fileName));
      };
      body.append(play);
    } else if (fileMimeType?.startsWith('audio/')) {
      body.append(voicePlayer(() => blob || load(), (sound) => {
        if (body.childElementCount > 1) return;
        if (canSave()) { body.append(saveButtonFor(sound, fileName)); return; }
        if (inFamilyApp) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(sound);
        convBlobUrls.push(link.href);
        link.download = fileName || 'audio';
        link.className = 'chat-file-link';
        link.textContent = t('💾 Save on this device');
        body.append(link);
      }));
    } else if (blob) fill(blob);
    else {
      const show = document.createElement('button');
      show.type = 'button';
      show.className = 'chat-file-load';
      show.textContent = `${fileMimeType?.startsWith('image/') ? '🖼' : '📎'} ${fileName || t('file')} (${formatFileSize(fileSize)})`;
      const mine = conversationGeneration;
      show.onclick = async () => {
        show.disabled = true;
        const loaded = await load().catch(() => null);
        if (mine !== conversationGeneration) return;
        if (loaded) fill(loaded); else body.textContent = t('⚠ this message could not be decrypted');
      };
      body.append(show);
      if (SAFE_INLINE_IMAGE_MIME_TYPES.has(fileMimeType || '')) {
        const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { seen.disconnect(); show.click(); } });
        seen.observe(show);
      }
    }
  } else {
    const sticker = stickerNode(text);
    body.className = 'text';
    if (sticker) { div.classList.add('has-sticker'); body.append(sticker); } else body.textContent = text;
  }
  const meta = document.createElement('div');
  meta.className = 'meta';
  const time = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (from === 'me' && of !== 0) setDelivery(meta, time, { waiting: pending, todo, of }); else setMeta(meta, time);
  div.append(body, meta);
  messages.set(div, message);
  drawReactions(div, message);
  resized.observe(div);
  if (shown) { shown.replaceWith(div); return; } // the readable copy came after all
  const sawEnd = scroll && (hold === atEnd || isAtEnd());
  convMessages.appendChild(div);
  if (!scroll) return;
  if (from === 'me') { dropNewLine(); stay(atEnd); return; }
  if (!document.hidden && sawEnd) { stay(atEnd); return; }
  // Nobody is pulled away from what they are reading further up.
  if (!newLine) putNewLine(div);
  if (document.hidden && sawEnd) stay(atNewLine); else place();
}

// CADS-webconference-demo#49: flips a specific "sending…" bubble to
// delivered once flushOutbox's onDelivered callback confirms its ack --
// finds it by the data-seq appendConvMessage sets above. No-ops quietly if
// the bubble isn't on screen right now (a different conversation is open,
// or this pane hasn't been opened at all this session) -- chatStore itself
// already has the correct pending:false state either way; this only keeps
// whatever's currently rendered in sync with it.
// In a group `todo` are those of its `of` members who do not have it yet, and `final` says that nobody tries any more.
function markConvMessageDelivered(seq, { todo = [], of = 0, final = true } = {}) {
  if (afterHistory) { afterHistory.push(() => markConvMessageDelivered(seq, { todo, of, final })); return; }
  const bubble = convMessages.querySelector(`.chat-msg.me[data-seq="${CSS.escape(String(seq))}"]`);
  if (!bubble) return;
  bubble.classList.toggle('pending', of ? todo.length >= of : !final);
  const meta = bubble.querySelector('.meta');
  if (meta) setDelivery(meta, meta.dataset.time, { waiting: !final, todo, of });
  if (bubble === convMessages.lastElementChild) bubble.scrollIntoView({ block: 'nearest' }); // it may have grown a line
}

const peerNoteText = (note, name) => (note === 'new'
  ? t('{name} is using a new device. Nothing to do if you know about it.', { name })
  : t('It is not certain that this really came from {name}. If something seems odd, please call back.', { name }));

// Said once, to grown-ups only.
// In their own chat or in that of a group they are in, whichever is open first.
function showPeerNote(email) {
  if (kidMode() || (currentConversationEmail !== email && !groupAt(currentConversationEmail)?.members.includes(email))) return;
  const note = takeNote(dialerChatStore.identity.email, email);
  if (!note) return;
  systemLine(peerNoteText(note, nameOf(email)), 'peer-note');
}
onPeerNote(showPeerNote);

function closeConversation() {
  conversationGeneration++; // supersedes any still-in-flight openConversation() -- see its own comment; otherwise a pending call's continuation could re-render a conversation the user just explicitly closed
  stopVoice();
  revokeConvBlobUrls(); // #59 -- nothing left open to re-render into, so release now rather than waiting for the next openConversation
  currentConversationEmail = null;
  afterHistory = null;
  messengerShell.dataset.conversationOpen = '0';
  // data-conversation-open only gates layout below the 859px breakpoint
  // (index.html's media query) -- on desktop's always-visible split pane,
  // these two hidden flags are the only thing selecting placeholder vs.
  // conversation, so both paths need resetting here too.
  msgConvPlaceholder.hidden = false;
  msgConversation.hidden = true;
}

export {
  formatMsgTime,
  renderBlockedList,
  currentConversationEmail,
  openConversation,
  showGroupHeader,
  formatFileSize,
  appendConvMessage,
  messageOf,
  markConvMessageDelivered,
  closeConversation,
  peerNoteText,
};
