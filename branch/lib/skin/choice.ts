/** Which skin a root wears (spec §7.1): the root's snapshot says `skin: { id, sha256, look, theme }` and `skin_rev` —
 *  read like `theme` / `theme_rev`. A root with no skin of its own wears the built-in `yggdrasil` (the app's own look, in
 *  the root's world): that is no skin to load. Pure; the brain's answers are untrusted text. */
import { isSha } from '@/lib/skin/pack';

export const BUILTIN_SKIN = 'yggdrasil';
export type SkinChoice = { id: string; sha256: string; look: string; theme: string };

const ID = /^[a-z][a-z0-9-]{0,30}$/;
/** one root's `skin` field → the choice, or null (the built-in, none, or not one this host would load) */
export function readSkinChoice(v: unknown): SkinChoice | null {
  const o = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!o || typeof o.id !== 'string' || !isSha(o.sha256)) return null;
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(o.id) || o.id === BUILTIN_SKIN) return null;
  return {
    id: o.id,
    sha256: o.sha256,
    look: typeof o.look === 'string' && ID.test(o.look) ? o.look : '',
    theme: typeof o.theme === 'string' && ID.test(o.theme) ? o.theme : '',
  };
}

/** The theme each skin keeps on a root (`skin_themes`, root.json): `{ "<skin id>": "<theme id>" | null }`, null = "as the phone". yggdrasil's own
 *  theme is the root's world (`theme`), never an entry here. Pure; the brain's answer is untrusted text. */
export type SkinThemes = Record<string, string | null>;
export function readSkinThemes(v: unknown): SkinThemes {
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const out: SkinThemes = {};
  for (const [k, t] of Object.entries(o).slice(0, 64)) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(k) || k === BUILTIN_SKIN) continue;
    if (t === null) out[k] = null;
    else if (typeof t === 'string' && ID.test(t)) out[k] = t;
  }
  return out;
}
/** the store reducer: wearing `id` in `theme` sets only that skin's entry (null = as the phone); every other skin's entry stays, and so does
 *  yggdrasil's world (it is not an entry). */
export function withSkinTheme(t: SkinThemes, id: string, theme: string | null): SkinThemes {
  return id === BUILTIN_SKIN ? { ...t } : { ...t, [id]: theme };
}

/** what a root's brain can pass on (spec §3.2 `caps`, the brain's `GET /root` caps): absent = an older
 *  brain, which sends none of the new run-event lines */
export type RootCaps = {
  skins: number;
  delegating: boolean;
  error: boolean;
  fileIn: boolean;
  fileOut: boolean;
};

export function readRootCaps(v: unknown): RootCaps | null {
  const o = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!o) return null;
  return {
    skins: typeof o.skins === 'number' ? o.skins : 0,
    delegating: o.delegating === true,
    error: o.error === true,
    fileIn: o.fileIn === true,
    fileOut: o.fileOut === true,
  };
}

/** the one root this page is about, from the roots tree (`/api/roots`): home when `rootId` is null or
 *  home's own name */
export type TreeLike = {
  home?: {
    name?: string | null;
    skin?: unknown;
    skin_rev?: number;
    skin_themes?: unknown;
    caps?: unknown;
    counts?: unknown;
  } | null;
  roots?: Array<{
    id?: string;
    name?: string;
    skin?: unknown;
    skin_rev?: number;
    skin_themes?: unknown;
    caps?: unknown;
  }>;
};
export function skinInTree(
  tree: TreeLike | null | undefined,
  rootId: string | null
): {
  choice: SkinChoice | null;
  caps: RootCaps | null;
  rev: number;
  counts: RootCounts | null;
  /** the theme each skin keeps on this root */
  themes: SkinThemes;
} {
  const home = tree?.home ?? null;
  const r =
    !rootId || rootId === home?.name ? home : tree?.roots?.find((x) => (x.id || x.name) === rootId);
  if (!r) return { choice: null, caps: null, rev: 0, counts: null, themes: {} };
  return {
    choice: readSkinChoice(r.skin),
    themes: readSkinThemes((r as { skin_themes?: unknown }).skin_themes),
    caps: readRootCaps(r.caps),
    rev: r.skin_rev ?? 0,
    counts: r === home ? readCounts((r as { counts?: unknown }).counts) : null,
  };
}

/** GET /root `counts`: `{ main, subs, needs }` — what a page that opens now reads, then it follows the lines */
export type RootCounts = { main: string | null; subs: number; needs: number };
export function readCounts(v: unknown): RootCounts | null {
  const o = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!o) return null;
  const n = (x: unknown) =>
    typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.min(99, Math.floor(x)) : 0;
  return { main: typeof o.main === 'string' ? o.main : null, subs: n(o.subs), needs: n(o.needs) };
}

/** The word a list shows for a worn skin (ADDENDUM-13 A): the pack's display NAME from skin.json (`GET /skins`), never its id —
 *  the owner reads "Mochi", not "blob". The installed pack with the same hash first, else one with the same id; the id only
 *  when the pack is not installed here (or its name is not plain text). Pure; `installed` is untrusted. */
export function skinDisplayName(c: SkinChoice, installed: unknown): string {
  const list = Array.isArray(installed) ? (installed as Record<string, unknown>[]) : [];
  const plain = (n: unknown) =>
    typeof n === 'string' && n.trim() && n.length <= 40 && !/[<>\u0000-\u001f]/.test(n)
      ? n.trim()
      : '';
  const hit = list.find((x) => x && x.sha256 === c.sha256) ?? list.find((x) => x && x.id === c.id);
  return plain(hit?.name) || c.id;
}

/** The brain's answer when a root did not take a skin choice. */
export type SkinRefusal = {
  error?: string;
  outdated?: boolean;
  too_old?: boolean;
  needs_update?: boolean;
  peer?: string;
};
/** Why it did not: 'old' = that root's brain has no skins at all (no such route); 'update' = it has them, but asks for the pack's own
 *  bytes, which live at home (joined roots up to 033a3ee4; owner 12-26: sigyn said "too old for skins"); '' = its own words, shown as they are. */
export function refusalKind(status: number, d: SkinRefusal | null): 'old' | 'update' | '' {
  if (d?.needs_update || d?.peer?.includes('is not installed on the home root')) return 'update';
  if (d?.too_old || d?.outdated) return 'old';
  return (status === 404 || status === 405 || status === 409) && !d?.error ? 'old' : '';
}
