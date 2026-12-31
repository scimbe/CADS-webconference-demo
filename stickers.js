// Stickers are ordinary messages: one to three emoji, or one of the captions below. So they need no files, look at home
// on every device, and an older client still shows them as text.
import { t } from './texts.js';

// The captions are the messages themselves, so they are never translated.
const GROUPS = [
  ['❤️', t('Love'), ['❤️', '🥰', '😘', '😍', '🤗', '🫶', '💋', '💖', '💝', '💐', '🌹', '🧸', '🐻❤️', '🐰💕', '🐱💗', '🐶❤️', '🦄💜', '👧💗', '👦💙', '👵❤️', '👴❤️', '👶💛', '🌈❤️', '⭐❤️']],
  ['💬', t('Sayings'), ['Hab dich lieb 🥰', 'Gute Nacht 🌙😴', 'Guten Morgen ☀️🐓', 'Hallo 👋😀', 'Tschüss 👋🐘', 'Danke 🙏💐', 'Bitte bitte 🥺', 'Toll gemacht 👏🌟', 'Super 👍😎', 'Ja 👍', 'Nein 👎', 'Komm bald heim 🏠❤️', 'Ich vermisse dich 🥹', 'Ruf mich an 📞', 'Hunger 🍕😋', 'Alles Gute 🎂🎉', 'Entschuldigung 😔💐', 'Bis gleich ⏰😊', 'Ich bin da 🙋', 'Spielst du mit? 🎲', 'Quatschkopf 🤪', 'Hihi 🤭', 'Pupsalarm 💨😂', 'Küsschen 😘💋']],
  ['😂', t('Funny'), ['😂', '🤣', '😜', '🤪', '😝', '🥳', '🤩', '😎', '🤓', '🥸', '🤠', '🤡', '👻', '👽', '🤖', '👾', '💩', '🙈', '🙉', '🙊', '😱', '🤯', '🫣', '🫠', '😇', '😈', '🤫', '🥱', '😴', '🤔', '😮', '🙃']],
  ['😢', t('Feelings'), ['😀', '😊', '😌', '😢', '😭', '🥺', '😔', '😡', '😤', '😬', '😳', '🤒', '🤕', '🤧', '🤢', '🥶', '🥵', '😨', '😕', '🥲', '💪', '👍', '👎', '👏', '🙌', '✌️', '🤞', '👋', '🫂', '💔']],
  ['🐶', t('Animals'), ['🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔', '🐧', '🐤', '🦆', '🦉', '🐴', '🐝', '🦋', '🐌', '🐞', '🐢', '🐍', '🐙', '🦀', '🐠', '🐬', '🐳', '🦈', '🐘', '🦒', '🦓', '🦔', '🦥', '🐿️', '🦩']],
  ['🦄', t('Fantasy'), ['🦄', '🐉', '🦖', '🦕', '🧚', '🧜‍♀️', '🧞', '🧙', '🦸', '🦹', '🧛', '🧟', '👸', '🤴', '🥷', '🧝', '🏰', '🔮', '🪄', '👑', '🏴‍☠️', '🗝️', '💎', '🚀', '🛸', '🪐', '🌟', '✨']],
  ['🍕', t('Food'), ['🍕', '🍟', '🍔', '🌭', '🍝', '🥞', '🧇', '🥨', '🍓', '🍌', '🍎', '🍉', '🍇', '🍒', '🍍', '🥕', '🌽', '🥦', '🍦', '🍩', '🍪', '🎂', '🧁', '🍫', '🍬', '🍭', '🍿', '🧃']],
  ['🚒', t('Vehicles'), ['🚒', '🚓', '🚑', '🚜', '🚗', '🏎️', '🚌', '🚚', '🚂', '🚄', '🚲', '🛴', '🏍️', '✈️', '🚁', '⛵', '🚢', '🚀', '🚧', '🛞']],
  ['⚽', t('Playing'), ['⚽', '🏀', '🏐', '🎾', '🏓', '🏊', '🤸', '⛸️', '🛷', '🛹', '🎨', '🎵', '🎸', '🥁', '🎹', '🎤', '🎧', '📚', '🧩', '🎲', '🎮', '🪁', '🎪', '🎠', '🏆', '🥇', '🔦', '🏕️']],
  ['🎄', t('Outdoors and parties'), ['☀️', '🌈', '⛄', '❄️', '🌧️', '⚡', '🌙', '🌻', '🌷', '🍀', '🍁', '🌳', '🌊', '🏖️', '🎄', '🎅', '🎁', '🐣', '🎃', '🎈', '🎉', '🎊', '🎆', '🎇']],
];

const PICTURE = '(?:\\p{Regional_Indicator}{2}|\\p{Extended_Pictographic}[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]*(?:\\u200D[\\p{Extended_Pictographic}\\u2640\\u2642][\\uFE0F\\u{1F3FB}-\\u{1F3FF}]*)*)';
const EACH_PICTURE = new RegExp(PICTURE, 'gu');
const ONLY_PICTURES = new RegExp(`^(?:${PICTURE}\\s?){1,3}$`, 'u');
const CAPTIONED = new Map(GROUPS[1][2].map((text) => {
  const at = text.search(/\p{Extended_Pictographic}/u);
  return [text, { caption: text.slice(0, at).trim(), picture: text.slice(at) }];
}));

// The sticker as an element, or null if this text is an ordinary message.
function stickerNode(text) {
  const known = CAPTIONED.get(text);
  if (!known && !(typeof text === 'string' && text.length < 60 && ONLY_PICTURES.test(text))) return null;
  const e = document.createElement('span');
  e.className = 'sticker';
  const picture = document.createElement('span');
  picture.className = 'sticker-picture';
  picture.textContent = known ? known.picture : text;
  picture.dataset.pictures = picture.textContent.match(EACH_PICTURE)?.length || 1; // the choice shows pairs smaller
  e.append(picture);
  if (known) {
    const caption = document.createElement('span');
    caption.className = 'sticker-caption';
    caption.textContent = known.caption;
    e.append(caption);
  }
  return e;
}

// Fills `box` with a row of groups and the stickers of the chosen one.
function openStickerPicker(box, onPick) {
  const tabs = document.createElement('div');
  tabs.className = 'sticker-tabs';
  const grid = document.createElement('div');
  grid.className = 'sticker-grid';
  const show = (index) => {
    [...tabs.children].forEach((t, i) => t.setAttribute('aria-pressed', String(i === index)));
    grid.replaceChildren(...GROUPS[index][2].map((text) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sticker-choice';
      b.setAttribute('aria-label', text);
      b.append(stickerNode(text));
      b.onclick = () => onPick(text);
      return b;
    }));
    grid.scrollTop = 0;
  };
  tabs.append(...GROUPS.map(([icon, name], i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sticker-tab';
    b.textContent = icon;
    b.setAttribute('aria-label', name);
    b.onclick = () => show(i);
    return b;
  }));
  box.replaceChildren(tabs, grid);
  show(0);
}

export { GROUPS, stickerNode, openStickerPicker };
