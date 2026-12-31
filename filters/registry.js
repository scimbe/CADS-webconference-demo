// All filters. A filter module only holds its art and logic; this file collects, checks and orders them.
import { filters as tiere } from './group-tiere.js';
import { filters as mimik } from './group-mimik.js';
import { filters as hintergrund } from './group-hintergrund.js';
import { filters as kunst } from './group-kunst.js';
import { filters as classic } from './classic.js';

export const CATEGORIES = [
  { id: 'tiere', name: { de: 'Tiere', en: 'Animals' } },
  { id: 'mimik', name: { de: 'Mimik und Kostüme', en: 'Expressions and costumes' } },
  { id: 'hintergrund', name: { de: 'Hintergründe', en: 'Backgrounds' } },
  { id: 'kunst', name: { de: 'Kunst und Effekte', en: 'Art and effects' } },
];

const byId = new Map();
export const problems = []; // rejected definitions; the test bench fails when this is not empty

export function checkFilter(def) {
  const bad = (why) => `${def?.id ?? 'filter without id'}: ${why}`;
  if (!def || !/^[a-z0-9-]+$/.test(def.id ?? '')) return bad('id must be lower case letters, digits and dashes');
  if (!def.name?.de || !def.name?.en) return bad('name.de and name.en are required');
  if (!def.icon) return bad('icon is required');
  if (!CATEGORIES.some((c) => c.id === def.category)) return bad(`unknown category "${def.category}"`);
  const extra = Object.keys(def.needs ?? {}).filter((k) => !['face', 'mask', 'gl'].includes(k));
  if (extra.length) return bad(`unknown needs: ${extra}`);
  if (typeof def.create !== 'function') return bad('create(ctx) is required');
  return null;
}

export function register(defs, { replace = false } = {}) {
  for (const def of defs) {
    const why = checkFilter(def) ?? (byId.has(def.id) && !replace ? `${def.id}: id is used twice` : null);
    if (why) { problems.push(why); continue; }
    byId.set(def.id, def);
  }
}

for (const group of [tiere, mimik, hintergrund, kunst]) register(group);
register(classic.filter((d) => !byId.has(d.id))); // a newer drawing with the same id wins

export const getFilter = (id) => byId.get(id) ?? null;
// In category order, within a category in the order the group file lists them.
export const listFilters = () => CATEGORIES.flatMap((c) => [...byId.values()].filter((d) => d.category === c.id));
