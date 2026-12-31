// The filter picker: one swipe strip with categories, built from the registry list. Used in the call and in practice
// mode. It only shows state and reports taps; video-filters.js decides what happens.
const TEXTS = {
  de: {
    title: 'Videofilter', categories: 'Kategorien', none: 'Ohne', loadingList: 'Filter werden geladen…', retry: 'Nochmal versuchen',
    listFailed: 'Die Filter konnten nicht geladen werden.', blocked: 'Bei dieser Direktverbindung gehen Filter leider nicht, das Bild würde einfrieren.',
    off: 'Kein Filter', loading: (n) => `${n} wird geladen…`, on: (n) => `${n} ist an`,
    failed: (n) => `${n} konnte nicht geladen werden. Zum Wiederholen nochmal antippen.`, unsupported: (n) => `${n} geht auf diesem Gerät leider nicht.`,
    reload: () => 'Die Filter gehen erst wieder, wenn die Seite neu geladen wird.',
  },
  en: {
    title: 'Video filters', categories: 'Categories', none: 'None', loadingList: 'Loading filters…', retry: 'Try again',
    listFailed: 'The filters could not be loaded.', blocked: 'Filters do not work on this direct connection, the picture would freeze.',
    off: 'No filter', loading: (n) => `Loading ${n}…`, on: (n) => `${n} is on`,
    failed: (n) => `${n} could not be loaded. Tap it again to retry.`, unsupported: (n) => `${n} does not work on this device.`,
    reload: () => 'Filters will work again after the page is reloaded.',
  },
};

export const pickLanguage = (tag) => (/^de\b/i.test(tag ?? '') ? 'de' : 'en');

function el(tag, className, props = {}, ...children) {
  const e = document.createElement(tag);
  e.className = className;
  for (const [k, v] of Object.entries(props)) if (k in e) e[k] = v; else e.setAttribute(k, v);
  e.append(...children);
  return e;
}

// load() -> {categories, filters}; onPick(id or null). update(state) takes {wanted, active, failed: {id, why} | null, blocked}.
export function createFilterPicker(root, { load, onPick, lang = pickLanguage(navigator.language) }) {
  const T = TEXTS[lang];
  let state = { wanted: null, active: null, failed: null, blocked: false };
  let items = [], groups = [], names = new Map(), listing = null, listFailed = false, needsReload = false;

  const tabs = el('div', 'filter-tabs', { role: 'group', 'aria-label': T.categories });
  const strip = el('div', 'filter-strip', { role: 'listbox', 'aria-label': T.title, 'aria-orientation': 'horizontal' });
  const message = el('span', 'filter-message', { role: 'status' });
  const retry = el('button', 'filter-retry', { type: 'button', textContent: T.retry, hidden: true });
  root.lang = lang;
  root.setAttribute('aria-label', T.title);
  root.classList.add('filter-picker');
  root.replaceChildren(el('div', 'filter-status', {}, message, retry), tabs, strip);

  function item(id, icon, name) {
    const b = el('button', 'filter-menu-item', { type: 'button', role: 'option', tabIndex: -1 },
      el('span', 'filter-icon', { 'aria-hidden': 'true', textContent: icon }), el('span', 'filter-name', { textContent: name }));
    b.dataset.style = id;
    names.set(id, name);
    items.push(b);
    return b;
  }

  function build({ categories, filters }) {
    items = []; groups = []; names = new Map();
    const off = item('', '🚫', T.none);
    off.classList.add('filter-off');
    const parts = [off];
    const buttons = [];
    for (const c of categories) {
      const own = filters.filter((f) => f.category === c.id);
      if (!own.length) continue;
      const group = el('div', 'filter-group', { role: 'group', 'aria-label': c.name[lang] }, ...own.map((f) => item(f.id, f.icon, f.name[lang])));
      const tab = el('button', 'filter-tab', { type: 'button', textContent: c.name[lang] });
      tab.onclick = () => {
        focusable(group.firstElementChild);
        scrollStrip(group.offsetLeft - off.offsetWidth - 8);
      };
      groups.push({ group, tab });
      parts.push(group); buttons.push(tab);
    }
    strip.replaceChildren(...parts);
    tabs.replaceChildren(...buttons);
  }

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const scrollStrip = (left, smooth = true) => strip.scrollTo({ left, behavior: smooth && !calm.matches ? 'smooth' : 'instant' });
  const reveal = (b, smooth) => { if (b && !b.classList.contains('filter-off')) scrollStrip(b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2, smooth); };
  function focusable(b) { for (const i of items) i.tabIndex = i === b ? 0 : -1; }
  const current = () => items.find((i) => i.dataset.style === (state.wanted ?? ''));

  function markCategory() {
    if (!groups.length) return;
    const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2 && strip.scrollLeft > 0;
    const edge = strip.scrollLeft + strip.clientWidth * 0.4;
    const now = atEnd ? groups.at(-1) : groups.filter((g) => g.group.offsetLeft <= edge).at(-1) ?? groups[0];
    for (const g of groups) {
      if (g !== now) { g.tab.removeAttribute('aria-current'); continue; }
      if (g.tab.hasAttribute('aria-current')) continue;
      g.tab.setAttribute('aria-current', 'true');
      tabs.scrollTo({ left: g.tab.offsetLeft - (tabs.clientWidth - g.tab.offsetWidth) / 2, behavior: calm.matches ? 'instant' : 'smooth' });
    }
  }

  function render() {
    const { wanted, active, failed, blocked } = state;
    const loading = wanted !== null && wanted !== active;
    for (const i of items) {
      const mine = i.dataset.style === (wanted ?? '');
      i.setAttribute('aria-selected', String(mine));
      i.setAttribute('aria-disabled', String(blocked));
      i.toggleAttribute('data-loading', mine && loading);
      i.toggleAttribute('data-failed', !!failed && i.dataset.style === failed.id);
    }
    const name = (id) => names.get(id) ?? id;
    message.textContent = listFailed ? (needsReload ? T.reload() : T.listFailed) : !items.length ? T.loadingList : blocked ? T.blocked
      : failed ? T[failed.why](name(failed.id)) : wanted === null ? T.off : (loading ? T.loading : T.on)(name(wanted));
    retry.hidden = !listFailed || needsReload;
    root.toggleAttribute('data-problem', listFailed || blocked || !!failed);
    root.setAttribute('aria-busy', String(loading || (!items.length && !listFailed)));
  }

  // Loads the list once; a failure can be retried.
  function open() {
    if (items.length) { focusable(current()); reveal(current(), false); markCategory(); return Promise.resolve(true); }
    listFailed = false;
    render();
    listing ??= load().then((list) => {
      build(list);
      render();
      focusable(current());
      reveal(current(), false);
      markCategory();
      return true;
    }, (e) => { listFailed = true; needsReload = !!e?.reload; render(); return false; }).finally(() => { listing = null; });
    return listing;
  }

  retry.onclick = () => open().then((ok) => { if (ok) focus(); });
  strip.onclick = (ev) => {
    const b = ev.target.closest('.filter-menu-item');
    if (!b) return;
    focusable(b);
    const id = b.dataset.style || null;
    if (state.blocked || (id === state.wanted && !state.failed)) return;
    onPick(id);
  };
  // Arrows only move the focus: choosing starts models and is left to Enter and the space bar.
  strip.onkeydown = (ev) => {
    const at = items.indexOf(document.activeElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 }[ev.key];
    if (at < 0 || to === undefined || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    const b = items[Math.max(0, Math.min(items.length - 1, to))];
    focusable(b);
    b.focus({ preventScroll: true });
    reveal(b, true);
  };
  strip.onscroll = markCategory;
  // A mouse wheel only scrolls vertically, the strip only horizontally.
  strip.onwheel = (ev) => {
    if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX) || ev.ctrlKey) return;
    const end = strip.scrollWidth - strip.clientWidth;
    if (ev.deltaY < 0 ? strip.scrollLeft <= 0 : strip.scrollLeft >= end - 1) return; // the page may scroll on
    ev.preventDefault();
    strip.scrollLeft += ev.deltaMode === 1 ? ev.deltaY * 30 : ev.deltaY;
  };

  function focus() {
    const to = current() ?? (listFailed && !needsReload ? retry : null);
    to?.focus({ preventScroll: true });
    return !!to;
  }
  function update(next) { state = { ...state, ...next }; render(); }

  render();
  return { open, update, focus };
}
