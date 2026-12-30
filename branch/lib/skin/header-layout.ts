/** Slice H — the editable header's layout (pure: units hold every rule; React and the store sit above it).
 *
 *  A header has two rows of keys: row 1 is the header row (the title sits in it, fixed), row 2 is the ⋮ bar.
 *  The layout is `{v:1,row1:[ids],row2:[ids]}`, one per skin and per header kind (`list` | `session`), kept on
 *  this device under `ygg.hdr.<skinId>.<kind>`. Ids are OPEN-ENDED strings: a stored id this build does not know
 *  is never rendered, never counted, and survives load → edit → save in its place.
 *  A key that does not apply on the page (e.g. `sessions` off MAIN) is skipped at render, not deleted.
 *  An app's key is `mod:<id>`: it applies while that app is on for the page's root (`avail` says so), so an app that is off,
 *  removed or unknown is skipped and kept, and turning it on again brings its key back where it was.
 *  An app that is on and that no row names stands at the end of row 2 (`withApps`): turning it on is enough to see it. Only the
 *  owner's own × keeps it out; `off` remembers that, until the app is added from the tray or turned off. */

import { HEADER_DEFAULT, LIST_DEFAULT } from './header-default';

export const KEY_IDS = [
  'roots',
  'artifacts',
  'sessions',
  'requests',
  'refresh',
  'search',
  'log',
  'context',
  'incognito',
] as const;
export type KeyId = (typeof KEY_IDS)[number];
export type HeadKind = 'list' | 'session';
/** an app's key in a layout */
export type ModKey = `mod:${string}`;
export type HeadKeyId = KeyId | ModKey;
export const isModKey = (id: unknown): id is ModKey => typeof id === 'string' && /^mod:[a-z0-9-]{1,40}$/.test(id);
export const modKey = (appId: string): ModKey => `mod:${appId}`;
export type OffKey = ModKey | KeyId;
export type Layout = { v: 1; row1: string[]; row2: string[]; /** app keys and late keys the owner took out with × (absent: none) */ off?: OffKey[] };

/** the title is beside row 1's keys, never one of them */
export const MAX_ROW1 = 4;
/** the three default keys and four apps */
export const MAX_ROW2 = 7;
export const maxOf = (row: 1 | 2): number => (row === 1 ? MAX_ROW1 : MAX_ROW2);

export const isKeyId = (id: unknown): id is KeyId =>
  typeof id === 'string' && (KEY_IDS as readonly string[]).includes(id);

/** the key's name as the frames write it (YE1, YE3): the tray's rows and the × badge's aria label */
export const KEY_LABEL: Record<KeyId, string> = {
  roots: 'the root list',
  artifacts: 'artifacts',
  sessions: 'sessions',
  requests: 'requests · what went out',
  refresh: 'refresh',
  search: 'search the transcript',
  log: 'show details',
  context: 'what this session knows',
  incognito: 'incognito',
};
/** keys that arrived after layouts were already saved on phones: a saved row that does not name one still gets it (withLate) */
export const LATE_KEYS: readonly KeyId[] = ['incognito'];

/** the default layout of a header: the constants the app starts from (every UI set draws the same keys; only the set's CSS differs) */
export function defaultLayout(kind: HeadKind): Layout {
  const d: { row1: readonly string[]; row2: readonly string[] } =
    kind === 'list' ? LIST_DEFAULT : HEADER_DEFAULT;
  return { v: 1, row1: [...d.row1], row2: [...d.row2] };
}

export const storeKey = (skinId: string, kind: HeadKind): string => `ygg.hdr.${skinId}.${kind}`;

/** a stored entry → a layout; anything unreadable (not JSON, wrong shape or version) → the fallback.
 *  Non-string ids are dropped and a repeated id keeps its first place (across both rows). */
export function parseLayout(raw: string | null | undefined, fallback: Layout): Layout {
  if (raw == null || raw === '') return fallback;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!o || typeof o !== 'object') return fallback;
  const r = o as Record<string, unknown>;
  if (r.v !== 1 || !Array.isArray(r.row1) || !Array.isArray(r.row2)) return fallback;
  const seen = new Set<string>();
  const clean = (a: unknown[]): string[] => {
    const out: string[] = [];
    for (const x of a) {
      if (typeof x !== 'string' || x === '' || seen.has(x)) continue;
      seen.add(x);
      out.push(x);
    }
    return out;
  };
  const row1 = clean(r.row1);
  const row2 = clean(r.row2);
  const off = Array.isArray(r.off) ? clean(r.off).filter(mayBeOff) : [];
  return layoutOf(row1, row2, off);
}

/** what "taken out by the owner" is remembered for: a key that would otherwise come back by itself */
const mayBeOff = (id: unknown): id is OffKey =>
  isModKey(id) || (LATE_KEYS as readonly string[]).includes(id as string);

/** `off` is only there when it says something: a layout without one reads and writes as it always did */
const layoutOf = (row1: string[], row2: string[], off: OffKey[] = []): Layout =>
  off.length ? { v: 1, row1, row2, off } : { v: 1, row1, row2 };

export const serializeLayout = (l: Layout): string => JSON.stringify(layoutOf(l.row1, l.row2, l.off));

export const sameLayout = (a: Layout, b: Layout): boolean =>
  JSON.stringify(a.row1) === JSON.stringify(b.row1) &&
  JSON.stringify(a.row2) === JSON.stringify(b.row2);

/** an id this build can draw: one of its own keys, or an app's */
const isKey = (id: unknown): id is HeadKeyId => isKeyId(id) || isModKey(id);

/** what a row shows: known ids that apply here, each once, the first `max` of them */
export type Shown = { row1: HeadKeyId[]; row2: HeadKeyId[] };
export function shown(l: Layout, avail: ReadonlySet<string>): Shown {
  const seen = new Set<string>();
  const pick = (a: string[], max: number): HeadKeyId[] => {
    const out: HeadKeyId[] = [];
    for (const id of a) {
      if (!isKey(id) || !avail.has(id) || seen.has(id)) continue;
      if (out.length >= max) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  };
  const row1 = pick(l.row1, MAX_ROW1);
  const row2 = pick(l.row2, MAX_ROW2);
  return { row1, row2 };
}

/** the layout as the page draws it: an app that is on here and that the layout does not name gets the end of row 2, while there is
 *  room (past that it waits in the tray). Nothing to add → the same object. */
export function withApps(l: Layout, avail: ReadonlySet<string>): Layout {
  const named = new Set<string>([...l.row1, ...l.row2, ...(l.off ?? [])]);
  const room = Math.max(0, MAX_ROW2 - shown(l, avail).row2.length);
  const add = [...avail].filter((id) => isModKey(id) && !named.has(id)).slice(0, room);
  return add.length ? { ...l, row2: [...l.row2, ...add] } : l;
}

/** a late key the page has and no row names goes to the front of row 2, where the default has it — only where the header's
 *  default (`base`) holds it in row 2, so a list's header row never grows a ⋮ by itself. Taken out with × → it stays out. */
export function withLate(l: Layout, base: Layout, avail: ReadonlySet<string>): Layout {
  const named = new Set<string>([...l.row1, ...l.row2, ...(l.off ?? [])]);
  const add = LATE_KEYS.filter((id) => base.row2.includes(id) && avail.has(id) && !named.has(id));
  const room = Math.max(0, MAX_ROW2 - shown(l, avail).row2.length);
  return add.length && room ? { ...l, row2: [...add.slice(0, room), ...l.row2] } : l;
}

/** the app was turned off: that the owner once took its key out no longer counts, so turning it on again shows it */
export const forgetOff = (l: Layout, id: string): Layout =>
  layoutOf(l.row1, l.row2, (l.off ?? []).filter((x) => x !== id));

/** the keys the "+" tray offers: they apply on this page and no row shows them (KEY_IDS order, then this root's apps) */
export function trayKeys(l: Layout, avail: ReadonlySet<string>): HeadKeyId[] {
  const s = shown(l, avail);
  const on = new Set<string>([...s.row1, ...s.row2]);
  return [...KEY_IDS, ...[...avail].filter(isModKey)].filter((id) => avail.has(id) && !on.has(id));
}

export type Change =
  { layout: Layout; ok: true } | { layout: Layout; ok: false; why: 'full' | 'unknown' };

/** take `id` out of both rows (every copy) */
const without = (l: Layout, id: string): Layout =>
  forgetOff({ ...l, row1: l.row1.filter((x) => x !== id), row2: l.row2.filter((x) => x !== id) }, id);

/** the storage index in `row` that sits right before the `at`-th SHOWN key of that row (so unknown ids keep their places); the end when `at` is past the last */
function storageIndex(
  row: string[],
  avail: ReadonlySet<string>,
  other: string[],
  at: number
): number {
  let n = 0;
  const seen = new Set<string>(other.filter(isKey));
  for (let i = 0; i < row.length; i++) {
    const id = row[i];
    if (!isKey(id) || !avail.has(id) || seen.has(id)) continue;
    if (n === at) return i;
    n++;
  }
  return row.length;
}

/** move a shown key to `toRow` at position `at` (counted in that row's shown keys); refused when the row is full */
export function moveKey(
  l: Layout,
  avail: ReadonlySet<string>,
  id: string,
  toRow: 1 | 2,
  at: number
): Change {
  if (!isKey(id) || !avail.has(id)) return { layout: l, ok: false, why: 'unknown' };
  const rest = without(l, id);
  const s = shown(rest, avail);
  const target = toRow === 1 ? s.row1 : s.row2;
  if (target.length >= maxOf(toRow)) return { layout: l, ok: false, why: 'full' };
  const row = (toRow === 1 ? rest.row1 : rest.row2).slice();
  const index = storageIndex(row, avail, [], Math.max(0, Math.min(at, target.length)));
  row.splice(index, 0, id);
  return { layout: toRow === 1 ? { ...rest, row1: row } : { ...rest, row2: row }, ok: true };
}

/** the key goes to the tray (every copy is removed); the title cannot be removed (it is not a key id). An app's key only
 *  where the page draws it (`avail`): a stored one this page does not know is left alone */
export function removeKey(l: Layout, id: string, avail?: ReadonlySet<string>): Change {
  if (!isKeyId(id) && !(isModKey(id) && avail?.has(id))) return { layout: l, ok: false, why: 'unknown' };
  const rest = without(l, id);
  return { layout: mayBeOff(id) ? layoutOf(rest.row1, rest.row2, [...(rest.off ?? []), id]) : rest, ok: true };
}

/** a tray key lands at the end of the row; refused when the row is full or the key is not offered here */
export function addKey(l: Layout, avail: ReadonlySet<string>, id: string, toRow: 1 | 2): Change {
  if (!isKey(id) || !avail.has(id)) return { layout: l, ok: false, why: 'unknown' };
  const s = shown(l, avail);
  if ([...s.row1, ...s.row2].includes(id)) return { layout: l, ok: false, why: 'unknown' };
  return moveKey(l, avail, id, toRow, (toRow === 1 ? s.row1 : s.row2).length);
}

/** ⋮ shows only while row 2 has at least one key */
export const showsMore = (s: Shown): boolean => s.row2.length > 0;

/** where a dragged key drops: how many of the target row's OTHER keys come before the pointer, in reading order.
 *  `at` = those keys' centres AS THEY STOOD WHEN THE DRAG BEGAN — the drop slot moves the keys, so measuring them live
 *  made a key brought back to its own place land somewhere else. A wrapped row: the line nearest the pointer counts. */
export function dropIndex(at: ReadonlyArray<{ x: number; y: number }>, x: number, y: number): number {
  let line = 0;
  let best = Infinity;
  for (const c of at) {
    const d = Math.abs(c.y - y);
    if (d < best) (best = d), (line = c.y);
  }
  return at.filter((c) => c.y < line - LINE || (Math.abs(c.y - line) <= LINE && c.x < x)).length;
}
/** centres this close are on one line (px) */
const LINE = 8;
