// The picker of the kids' mode: a few big picture buttons, nothing to read or scroll. Same interface as picker.js.
const CHOICE = [
  ['', '🚫', 'Ohne'], ['bunny', '🐰', 'Hase'], ['sparkle', '✨', 'Glitzer'], ['princess', '👸', 'Prinzessin'], ['ice-princess', '❄️', 'Eisprinzessin'],
  ['snowman', '⛄', 'Schneemann'], ['mouse-ears', '🐭', 'Maus'], ['pup', '🐶', 'Hund'], ['braid', '🪢', 'Zöpfe'], ['ladybug', '🐞', 'Marienkäfer'],
];

export function createKidPicker(root, { load, onPick }) {
  let state = { wanted: null, active: null, failed: null, blocked: false };
  let listed = false;
  const buttons = CHOICE.map(([id, icon, name]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'kid-filter';
    b.dataset.style = id;
    b.textContent = icon;
    b.setAttribute('aria-label', name);
    b.onclick = () => { if (!state.blocked && ((id || null) !== state.wanted || state.failed)) onPick(id || null); };
    return b;
  });
  const half = (from) => {
    const d = document.createElement('div');
    d.className = 'kid-filters';
    d.append(...buttons.slice(from, from + 5));
    return d;
  };
  root.lang = 'de';
  root.replaceChildren(half(0), half(5));

  function render() {
    for (const b of buttons) {
      const mine = b.dataset.style === (state.wanted ?? '');
      b.setAttribute('aria-pressed', String(mine));
      b.toggleAttribute('data-loading', mine && state.wanted !== state.active);
      b.toggleAttribute('data-failed', !!state.failed && b.dataset.style === state.failed.id);
      b.disabled = state.blocked;
    }
  }
  // Hides what this device cannot run. If the list does not load, all stay: the tap itself reports the failure.
  async function open() {
    if (listed) return true;
    try {
      const can = new Set((await load()).filters.map((f) => f.id));
      for (const b of buttons) b.hidden = !!b.dataset.style && !can.has(b.dataset.style);
      listed = true;
    } catch (_) {}
    return listed;
  }
  const focus = () => { buttons.find((b) => b.getAttribute('aria-pressed') === 'true')?.focus({ preventScroll: true }); return true; };
  function update(next) { state = { ...state, ...next }; render(); }
  render();
  return { open, update, focus };
}
