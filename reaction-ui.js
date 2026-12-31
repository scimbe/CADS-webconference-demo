// Reactions in the grown-ups' chat: the chips in a bubble, the button beside it, and the sheet to choose from.
import { REACTIONS, canReact, react, reactionsTo } from './reactions.js';
import { authorName } from './group-ui.js';
import { splitMark } from './chatStore.js';
import { myEmail } from './contacts.js';
import { showActions } from './touch.js';
import { showAlertOverlay, log } from './ui-dom.js';
import { t } from './texts.js';

const nameOfEmoji = (emoji) => REACTIONS.find(([e]) => e === emoji)[1];
const peopleOf = ({ people }) => people.map((e) => (e === myEmail.toLowerCase() ? t('You') : authorName(e))).join(', ');

function button(className, emoji, label, run) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.setAttribute('aria-label', label);
  const glyph = document.createElement('span'); // what is seen is smaller than what can be touched
  glyph.textContent = emoji;
  b.append(glyph);
  b.onclick = run;
  return b;
}

// Only the reactions of a bubble; everything else in it stays as it is.
function drawReactions(bubble, message) {
  const old = bubble.querySelector('.reactions');
  const focused = old?.contains(document.activeElement) && document.activeElement.dataset.emoji;
  old?.remove();
  let add = bubble.querySelector('.react-btn');
  const can = canReact(message);
  bubble.classList.toggle('can-react', can);
  if (!can) add?.remove();
  else if (!add) {
    add = button('react-btn', '🙂', t('Send a heart or a thumbs up'), () => openReactions(message));
    bubble.append(add);
  }
  const all = reactionsTo(message);
  if (all.length) {
    const chips = document.createElement('div');
    chips.className = 'reactions';
    chips.append(...all.map((r) => {
      const chip = button(`reaction${r.mine ? ' mine' : ''}`, r.people.length > 1 ? `${r.emoji} ${r.people.length}` : r.emoji,
        `${nameOfEmoji(r.emoji)}: ${peopleOf(r)}`, () => openReactions(message));
      chip.dataset.emoji = r.emoji;
      return chip;
    }));
    bubble.querySelector('.meta').after(chips);
  }
  if (focused) ([...bubble.querySelectorAll('.reaction')].find((c) => c.dataset.emoji === focused) || add)?.focus({ preventScroll: true });
}

function titleOf(m) {
  if (m.kind !== 'file') return splitMark(m.text).rest;
  const [type] = (m.fileMimeType || '').split('/');
  return { audio: t('Voice message'), image: t('Photo'), video: t('Video') }[type] || m.fileName || t('file');
}

function choose(message, emoji) {
  react(message, emoji).catch((e) => {
    log(`reaction: ${e.message || e}`);
    showAlertOverlay({ title: t('That did not work'), body: t('Please try again later.') });
  });
}

const line = (className, text) => {
  const p = document.createElement('p');
  p.className = className;
  p.textContent = text;
  return p;
};

// What can be done with a message: react, see who did, copy. Nothing of it, no sheet.
function openReactions(message) {
  const can = canReact(message);
  const all = reactionsTo(message);
  const text = message.kind !== 'file' && !message.corrupted && splitMark(message.text).rest;
  if (!can && !all.length && !text) return;
  const top = document.createElement('div');
  if (can) {
    const row = document.createElement('div');
    row.className = 'react-row';
    const mine = all.find((r) => r.mine)?.emoji;
    row.append(...REACTIONS.map(([emoji, name]) => {
      const b = button('', emoji, name, () => choose(message, emoji));
      b.dataset.close = '';
      b.setAttribute('aria-pressed', String(emoji === mine));
      return b;
    }));
    top.append(row);
    if (mine) top.append(line('react-hint', t('Tap it again to take it back.')));
  }
  top.append(...all.map((r) => line('react-who', `${r.emoji} ${peopleOf(r)}`)));
  showActions(can ? t('Send a heart or a thumbs up') : titleOf(message), [
    text && { icon: '📋', label: t('Copy'), run: () => navigator.clipboard.writeText(text).catch((e) => log(`copy failed: ${e.message || e}`)) },
  ], top);
}

export { drawReactions, openReactions };
