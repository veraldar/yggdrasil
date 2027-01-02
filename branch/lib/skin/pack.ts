/** ygg-skin/1 pack rules the host needs (spec §2, §6): the manifest's shape, which stage file a slot is, and the
 *  two small files a skin may bring (a theme and its words). Pure, no imports: the loader (server), the page
 *  (client) and `node --test` share it. The pack id (spec §2.2) needs node:crypto and lives in
 *  lib/skin/pack-hash.ts, server only. */
import { UI_SETS, type UiSet, uiSetOf } from '@/lib/skin/contract/snapshot';

export type Kind = 'plain' | 'drawn' | 'live';
export type SlotName = 'presence' | 'home' | 'main';
export type Manifest = {
  id: string;
  name: string;
  version?: string;
  kind: Kind;
  slots: SlotName[];
  looks: string[];
  themes: string[];
  default?: string;
  words?: string;
  voice?: Record<string, { voice: string; speed?: number }>;
  preview?: string;
  /** contract 1.3: the skin's picture for the loading screen (lib/skin/wait-look.ts) */
  wait?: string;
  channels: string[];
  poses: string[];
  recede: boolean;
  /** retired (addendum 14, ruling Q): every skin walks root list → MAIN → sessions → a session. Accepted, never read. */
  flow: 'list' | 'main';
  /** the UI set the app dresses this skin's pages in (addendum 14, ruling P): the app's own shapes, never the pack's CSS */
  ui: UiSet;
};

/** the app's three UI sets (ruling P) are the contract's own code (contract/snapshot.ts): a word this app does not have is plain */
export type { UiSet };
export { UI_SETS, uiSetOf };

/** a stage file by its name: `stage/<slot>.html` (drawn) / `stage/<slot>.live.html` (live) — the name IS the declaration */
export const stagePath = (kind: Kind, slot: SlotName): string =>
  `stage/${slot}${kind === 'live' ? '.live' : ''}.html`;

export const hasSlot = (m: Pick<Manifest, 'kind' | 'slots'>, slot: SlotName): boolean =>
  m.kind !== 'plain' && m.slots.includes(slot);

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

const ID = /^[a-z][a-z0-9-]{0,30}$/;
const SLOTS: readonly string[] = ['presence', 'home', 'main'];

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
  if (m.kind !== 'plain' && m.kind !== 'drawn' && m.kind !== 'live') return null;
  const strs = (v: unknown, ok: (s: string) => boolean, max: number): string[] | null => {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > max) return null;
    return v.every((x) => typeof x === 'string' && ok(x)) ? (v as string[]) : null;
  };
  const slots = strs(m.slots, (s) => SLOTS.includes(s), 3);
  const looks = strs(m.looks, (s) => ID.test(s), 12);
  const themes = strs(m.themes, (s) => ID.test(s), 24);
  if (!slots || !looks || !themes) return null;
  // a plain skin has no stage; a drawn/live one names the places it draws
  if (m.kind === 'plain' ? slots.length > 0 : slots.length === 0) return null;
  if (m.default != null && (typeof m.default !== 'string' || !themes.includes(m.default)))
    return null;
  // rev 4: the flow is a string; `main` needs the main slot (an object or any other word refuses the pack)
  if (m.flow != null && m.flow !== 'list' && m.flow !== 'main') return null;
  const flow = m.flow === 'main' ? 'main' : 'list';
  if (flow === 'main' && !slots.includes('main')) return null;
  const out: Manifest = {
    id: m.id,
    name: typeof m.name === 'string' ? m.name.slice(0, 40) : m.id,
    version: typeof m.version === 'string' ? m.version : undefined,
    kind: m.kind,
    slots: slots as SlotName[],
    looks,
    themes,
    ...(typeof m.default === 'string' ? { default: m.default } : {}),
    channels: Array.isArray(m.channels) ? m.channels.filter((c) => typeof c === 'string') : [],
    poses: Array.isArray(m.poses) ? m.poses.filter((c) => typeof c === 'string') : [],
    recede: m.recede === true && slots.includes('main'),
    flow,
    ui: uiSetOf(m.ui),
  };
  if (m.words != null) {
    if (!safePath(m.words)) return null;
    out.words = m.words;
  }
  if (m.preview != null) {
    if (!safePath(m.preview)) return null;
    out.preview = m.preview;
  }
  // a picture this host cannot use is no reason to refuse the pack: the loading screen has drawings of its own
  if (safePath(m.wait) && m.wait.endsWith('.webp')) out.wait = m.wait;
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
  return m.looks.find((l) => l === want) ?? m.looks[0] ?? '';
}

/** the colour scheme of the device (`prefers-color-scheme`) or of a theme (its file's `scheme`) */
export type Scheme = 'light' | 'dark';

/** Which theme a skin wears (rule a, ADDENDUM-20): the id the root stores for THIS skin when the pack has it; else the pack's default when its
 *  scheme matches the device; else the first theme of the device's scheme in the pack's `themes` order; else the default; else none.
 *  `device` and `schemes` (theme id → its file's scheme) are what the host knows of this phone and of the pack's theme files: without them
 *  (not read yet) the answer is the old one — the stored id, else the default. Pure. */
export function themeOf(
  m: Pick<Manifest, 'themes' | 'default'>,
  want: string | null | undefined,
  device?: Scheme | null,
  schemes?: Readonly<Record<string, Scheme | undefined>> | null
): string | null {
  const stored = m.themes.find((t) => t === want);
  if (stored) return stored;
  const dflt = m.default ?? null;
  if (!device || !schemes) return dflt;
  if (dflt && schemes[dflt] === device) return dflt;
  return m.themes.find((t) => schemes[t] === device) ?? dflt;
}

/** a theme file (spec §6, theme.schema.json) is DATA: ten colours, a rule and a tick. The app maps the tokens to its own
 *  `--oz-*` properties itself; a value that does not pass the schema's pattern makes the whole theme unusable (null). */
const TOKEN_COLOUR = /^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\([0-9., %/-]+\))$/;
const COLOUR_TOKENS = [
  'bg',
  'surface',
  'surface-hover',
  'border',
  'text',
  'dim',
  'success',
  'active',
  'danger',
  'info',
] as const;
export type ThemeLook = { id: string; scheme: 'light' | 'dark'; vars: Record<string, string> };
export function cleanTheme(raw: unknown, id?: string): ThemeLook | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  const t = (o?.tokens && typeof o.tokens === 'object' ? o.tokens : null) as Record<
    string,
    unknown
  > | null;
  if (!o || !t || typeof o.id !== 'string' || (id && o.id !== id)) return null;
  if (o.scheme !== 'light' && o.scheme !== 'dark') return null;
  const vars: Record<string, string> = {};
  for (const k of COLOUR_TOKENS) {
    const v = t[k];
    if (typeof v !== 'string' || !TOKEN_COLOUR.test(v.trim())) return null;
    vars[`--oz-${k}`] = v.trim();
  }
  if (!['solid', 'dotted', 'dashed', 'double'].includes(String(t.rule))) return null;
  if (t.tick !== 0 && t.tick !== 1) return null;
  vars['--oz-rule'] = String(t.rule);
  vars['--oz-tick'] = String(t.tick);
  return { id: o.id, scheme: o.scheme, vars };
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
