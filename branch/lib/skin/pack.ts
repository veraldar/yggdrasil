/** ygg-skin/1 pack rules the host needs (spec §2, §2.2, §6): which files make a pack, the pack hash, the
 *  manifest's shape, and the two small files a skin may bring (a theme and its words). Pure and
 *  dependency-light (node:crypto only), so the loader route and `node --test` share it.
 *  The host's hash and `kit/pack-hash` (ygg-skin repo) agree on kit/fixtures/hash-vectors.json. */
import { createHash } from 'node:crypto';

export type Kind = 'drawn' | 'live';
export type Manifest = {
  id: string;
  name: string;
  version?: string;
  kind: Kind;
  slots: { presence: string; home?: string };
  looks: { id: string; name: string }[];
  themes?: Record<string, string>;
  words?: string;
  voice?: Record<string, { voice: string; speed?: number }>;
  preview?: string;
  channels?: string[];
};

export const sha256hex = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
export const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/** a path inside a pack: relative, `/` separators, no `.`/`..`/empty parts */
export function safePath(p: unknown): p is string {
  return (
    typeof p === 'string' &&
    p.length > 0 &&
    p.length < 200 &&
    !p.startsWith('/') &&
    !p.includes('\\') &&
    !p.includes('\0') &&
    p.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
  );
}

/** the files that make a pack: skin.json plus what it lists (slots, themes, words, preview), sorted bytewise */
export function packPaths(m: Pick<Manifest, 'slots' | 'themes' | 'words' | 'preview'>): string[] {
  const set = new Set<string>(['skin.json']);
  const add = (p: unknown) => {
    if (p == null) return;
    if (!safePath(p)) throw new Error('unsafe pack path');
    set.add(p);
  };
  for (const p of Object.values(m.slots || {})) add(p);
  for (const p of Object.values(m.themes || {})) add(p);
  add(m.words);
  add(m.preview);
  return [...set].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
}

/** pack hash (spec §2.2) of in-memory files `[path, bytes]` */
export function packHash(entries: [string, Uint8Array][]): string {
  const text = [...entries]
    .sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')))
    .map(([p, b]) => `${p}\t${sha256hex(b)}\n`)
    .join('');
  return sha256hex(text);
}

const ID = /^[a-z][a-z0-9-]{0,30}$/;

/** the manifest, or null when it is not one this host can wear (the static checks of the kit are the brain's) */
export function parseManifest(raw: string | Uint8Array): Manifest | null {
  let j: unknown;
  try {
    j = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const m = j as Record<string, unknown>;
  if (typeof m.id !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(m.id)) return null;
  if (m.kind !== 'drawn' && m.kind !== 'live') return null;
  const slots = m.slots as Record<string, unknown> | undefined;
  if (!slots || !safePath(slots.presence) || !/\.html$/.test(slots.presence as string)) return null;
  if (slots.home != null && (!safePath(slots.home) || !/\.html$/.test(slots.home as string)))
    return null;
  if (!Array.isArray(m.looks) || m.looks.length < 1 || m.looks.length > 12) return null;
  const looks: Manifest['looks'] = [];
  for (const l of m.looks as Record<string, unknown>[]) {
    if (!l || typeof l.id !== 'string' || !ID.test(l.id) || typeof l.name !== 'string') return null;
    looks.push({ id: l.id, name: l.name.slice(0, 40) });
  }
  const out: Manifest = {
    id: m.id,
    name: typeof m.name === 'string' ? m.name.slice(0, 40) : m.id,
    version: typeof m.version === 'string' ? m.version : undefined,
    kind: m.kind,
    slots: {
      presence: slots.presence as string,
      ...(slots.home ? { home: slots.home as string } : {}),
    },
    looks,
    channels: Array.isArray(m.channels) ? m.channels.filter((c) => typeof c === 'string') : [],
  };
  // a listed path that is not a safe path makes the pack unwearable (the brain would never have installed it)
  if (m.themes != null) {
    if (typeof m.themes !== 'object') return null;
    out.themes = {};
    for (const [k, v] of Object.entries(m.themes as Record<string, unknown>)) {
      if (!ID.test(k) || !safePath(v)) return null;
      out.themes[k] = v;
    }
  }
  if (m.words != null) {
    if (!safePath(m.words)) return null;
    out.words = m.words;
  }
  if (m.preview != null) {
    if (!safePath(m.preview)) return null;
    out.preview = m.preview;
  }
  if (m.voice && typeof m.voice === 'object') {
    out.voice = {};
    for (const [k, v] of Object.entries(m.voice as Record<string, unknown>)) {
      const o = v as Record<string, unknown> | null;
      if (!ID.test(k) || !o || typeof o.voice !== 'string') continue;
      const speed =
        typeof o.speed === 'number' && o.speed >= 0.5 && o.speed <= 2 ? o.speed : undefined;
      if (/^[A-Za-z0-9_.-]{1,60}$/.test(o.voice))
        out.voice[k] = { voice: o.voice, ...(speed ? { speed } : {}) };
    }
  }
  try {
    packPaths(out); // every listed path is safe
  } catch {
    return null;
  }
  return out;
}

/** the voice a look asks for (spec §2.1 `voice`), or null: the app keeps its own */
export function voiceOf(
  m: Manifest | null,
  look: string
): { voice: string; speed?: number } | null {
  return m?.voice?.[look] ?? null;
}

/** which look is worn: the chosen one if the pack has it, else the pack's first */
export function lookOf(m: Pick<Manifest, 'looks'>, want: string | null | undefined): string {
  return m.looks.find((l) => l.id === want)?.id ?? m.looks[0].id;
}

/** a theme file (spec §6): `--oz-*` custom properties only; values are colours or lengths, no `url(`.
 *  Returns the clean map; anything that does not pass is dropped, and a file with no good key is null. */
const COLOUR =
  /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([0-9a-zA-Z .,%/+\-:]{1,80}\)|[a-zA-Z]{3,20}|transparent)$/;
const LENGTH = /^-?[0-9]*\.?[0-9]+(px|rem|em|%|vh|vw|ms|s)?$/;
export function cleanTheme(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^--oz-[a-z0-9-]{1,40}$/.test(k) || typeof v !== 'string') continue;
    const t = v.trim();
    if (!t || /url\s*\(|expression|javascript|[;{}<>\\]/i.test(t)) continue;
    if (COLOUR.test(t) || LENGTH.test(t)) out[k] = t;
  }
  return Object.keys(out).length ? out : null;
}

/** a words file (spec §6): `{ "<app string key>": "<the skin's word>" }`; keys the host does not know are
 *  ignored, values are short plain text (never HTML: the app sets them as text) */
export function cleanWords(raw: unknown, keys: readonly string[]): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const known = new Set(keys);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(k) || typeof v !== 'string') continue;
    const t = v
      .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (t && t.length <= 40) out[k] = t;
  }
  return Object.keys(out).length ? out : null;
}
