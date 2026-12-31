// The touch habits people bring from other messengers: hold for a list of actions, swipe between tabs.
const actionSheet = document.getElementById('action-sheet');
const sheetTitle = document.getElementById('action-sheet-title');
const sheetItems = document.getElementById('action-sheet-items');

let opener = null; // the button that had the focus gets it back; a text field would bring up the keyboard
function closeActions() {
  if (actionSheet.hidden) return;
  actionSheet.hidden = true;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}

// actions: [{icon, label, danger, run}]. top: an element above them; a button in it with data-close closes the sheet.
function showActions(title, actions, top) {
  opener = document.activeElement?.closest('button');
  sheetTitle.textContent = title;
  sheetItems.replaceChildren(...actions.filter(Boolean).map(({ icon, label, danger, run }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (danger) btn.className = 'danger';
    const glyph = document.createElement('span');
    glyph.textContent = icon;
    glyph.setAttribute('aria-hidden', 'true');
    btn.append(glyph, label);
    btn.onclick = () => { closeActions(); run(); };
    return btn;
  }));
  if (top) sheetItems.prepend(top);
  actionSheet.hidden = false;
  sheetItems.querySelector('button')?.focus({ preventScroll: true });
}
actionSheet.addEventListener('click', (ev) => { if (ev.target === actionSheet || ev.target.closest('[data-close]')) closeActions(); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeActions(); });

const HOLD_MS = 500;
const STILL_PX = 10;
// Hold with a finger, or right-click. Listens on the container, because its rows are redrawn while somebody holds one.
function onHold(container, selector, run) {
  let timer = null;
  let start = null;
  const stop = () => { clearTimeout(timer); timer = null; };
  container.addEventListener('pointerdown', (ev) => {
    stop();
    const el = ev.pointerType === 'mouse' ? null : ev.target.closest(selector);
    if (!el) return;
    start = ev;
    timer = setTimeout(() => {
      timer = null;
      // lifting the finger still makes a click, which would open what is underneath
      const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
      document.addEventListener('click', swallow, { capture: true, once: true });
      document.addEventListener('pointerdown', () => document.removeEventListener('click', swallow, { capture: true }), { capture: true, once: true });
      run(el);
    }, HOLD_MS);
  });
  document.addEventListener('pointermove', (ev) => {
    if (timer && Math.hypot(ev.clientX - start.clientX, ev.clientY - start.clientY) > STILL_PX) stop();
  });
  document.addEventListener('pointerup', stop);
  document.addEventListener('pointercancel', stop);
  container.addEventListener('contextmenu', (ev) => {
    const el = ev.target.closest(selector);
    if (!el) return;
    ev.preventDefault();
    if (ev.pointerType === 'mouse') run(el);
  });
}

function onSwipe(el, { left, right }) {
  let from = null;
  el.addEventListener('touchstart', (ev) => { from = ev.touches.length === 1 ? ev.touches[0] : null; }, { passive: true });
  el.addEventListener('touchend', (ev) => {
    if (!from) return;
    const dx = ev.changedTouches[0].clientX - from.clientX;
    const dy = ev.changedTouches[0].clientY - from.clientY;
    from = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
    (dx < 0 ? left : right)?.();
  }, { passive: true });
}

export { showActions, closeActions, onHold, onSwipe };
