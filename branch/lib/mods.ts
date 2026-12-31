/** Apps on the phone (APPS-BUILD, spec §11): the brain's records, and every word and rule bifrost draws from them. Pure.
 *  The visible word is "app"; ids, routes and files say `mod`. The words are the drawings' (skin-wireframes-mods D1–D12). */

export type ModUpdate = { sha256: string; version: string; wants: string[]; sites: string[] };
/** one pack of the library (`GET /mods`) */
export type ModInfo = {
  id: string;
  name: string;
  version: string;
  sha256: string;
  state: 'offered' | 'installed';
  built_by: string;
  scope: string;
  wants: string[];
  sites: string[];
  icon: string;
  page: string;
  update: ModUpdate | null;
  roots: Record<string, { sha256: string }>;
};
export type Grants = Record<string, { at: number }>;
/** what one root has on (`GET /root/{name}/mods`) */
export type RootMods = {
  root: string;
  rev: number;
  mods: Record<string, { sha256: string; version: string; name: string; grants: Grants }>;
};
export type Offer = {
  oid: string;
  id: string;
  name: string;
  version: string;
  sha256: string;
  built_by: string;
  /** who offered it, when the brain says so (the card shows in that root's MAIN too) */
  by?: string;
  for: string;
  wants: string[];
  sites: string[];
  at: number;
  state: 'open' | 'on' | 'dismissed';
};
/** an app that is on for a root, as the header and the app page need it */
export type RootApp = {
  id: string;
  name: string;
  version: string;
  sha: string;
  builtBy: string;
  wants: string[];
  sites: string[];
  /** same-origin paths of its pack's files, by hash */
  icon: string;
  page: string;
  grants: Grants;
};

export const fileUrl = (sha: string, p: string) => `/api/mod/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`;

export const permsOf = (m: { wants: string[]; sites: string[] }): string[] => [
  ...m.wants,
  ...m.sites.map((s) => `net.read:${s}`),
];

/** the permission a call needs; null = none (its own notes, or a call bifrost or the brain answers for itself) */
export function permForCall(call: string, args: unknown): string | null {
  if (call === 'sessions.list') return 'sessions.read';
  if (call === 'roots.sessions') return 'sessions.read.all';
  if (call === 'usage.get') return 'usage.read';
  if (call === 'releases.get' || call === 'releases.ask') return 'releases.read';
  if (call === 'releases.choose') return 'releases.choose';
  if (call === 'net.get') {
    const site = (args as { site?: unknown } | null)?.site;
    return typeof site === 'string' ? `net.read:${site}` : null;
  }
  return null;
}

const SITE = 'net.read:';
const SHORT: Record<string, string> = {
  'sessions.read': 'read sessions',
  'sessions.read.all': 'read sessions on every root',
  'usage.read': 'read harness usage',
  'releases.read': 'read the release plan',
  'releases.choose': 'choose when work ships',
};
/** in the app's bar and under its row: the site itself for a site */
export const permShort = (p: string): string => (p.startsWith(SITE) ? p.slice(SITE.length) : (SHORT[p] ?? p));
/** on the permissions page (D8) */
export const permRow = (p: string): string => (p.startsWith(SITE) ? `read from ${p.slice(SITE.length)}` : permShort(p));

/** what a permission reads, for `root`: the words after "wants to" */
function readWhat(p: string, root: string): string {
  if (p === 'sessions.read') return `read ${root}’s sessions`;
  if (p.startsWith(SITE)) return `read from ${p.slice(SITE.length)}`;
  return permShort(p);
}

/** the offer card and the turn-on sheet (D1B, D1C, D1D): "wants to read …" */
export function wantsLine(wants: string[], sites: string[], root: string): string {
  const all = permsOf({ wants, sites });
  if (!all.length) return 'reads nothing of yours';
  const words = all.map((p, i) => (i ? readWhat(p, root).replace(/^read (from )?/, '') : readWhat(p, root)));
  return `wants to ${words.join(' and ')}`;
}

/** the turn-on sheet (D1C): "It wants to <this>. You are asked about that the first time it opens." '' = nothing */
export const askedAtOpen = (wants: string[], sites: string[], root: string): string =>
  permsOf({ wants, sites }).length ? wantsLine(wants, sites, root).replace(/^wants to /, '') : '';

/** the offers a root's MAIN shows: open, made for that root, or made by it for another one (D1D). A brain that records
 *  who offered (`by`) is believed over `built_by`. */
export const offersFor = (all: Offer[], root: string): Offer[] =>
  root ? all.filter((o) => o.state === 'open' && (o.for === root || (o.by ?? o.built_by) === root)) : [];

/** where an offer's card sits: before the owner's first message after it (a session's report or the brain's own
 *  line is not one), else at the end. A message just sent from here has no time yet and counts as after. */
export function offerSlot(msgs: { role: string; time?: number; from?: unknown; auto?: unknown }[], at: number): number {
  const i = msgs.findIndex((m) => m.role === 'user' && !m.from && !m.auto && (!m.time || m.time > at));
  return i < 0 ? msgs.length : i;
}

/** the first-use sheet (D3, D11): "<app> wants to <what>" */
export function askWords(app: string, perm: string, root: string): { what: string; detail: string; note: string } {
  const detail = perm.startsWith(SITE)
    ? `This site only. It sees what ${app} asks it for and your home’s internet address. It never gets your sessions, a cookie or a key.`
    : perm === 'sessions.read'
      ? 'titles, roles and states · never messages, never other roots'
      : perm === 'sessions.read.all'
        ? 'titles, roles and states · never messages'
        : perm === 'usage.read'
          ? 'how much of each engine’s limit is used · never messages or keys'
          : perm === 'releases.read'
            ? 'what ships and when, its checks, each root’s version, and answers to what you ask about it · never messages'
            : perm === 'releases.choose'
              ? 'now, tonight or hold, for one line at a time · never past a red check, never a yes in your name'
              : '';
  return {
    what: readWhat(perm, root),
    detail,
    note: `asked by bifrost, outside the app’s page; change it later in ${root}’s settings`,
  };
}

/** the version a root has on, when the library still has its words; null = a root on another version than these */
export const packOn = (m: ModInfo, sha256: string): ModInfo | ModUpdate | null =>
  m.sha256 === sha256 ? m : m.update?.sha256 === sha256 ? m.update : null;

/** what the app asks for and does not have: asked when it opens */
export const notYet = (m: { wants: string[]; sites: string[] }, on: { grants: Grants }): string[] =>
  permsOf(m).filter((p) => !(p in on.grants));

/** D2: the line under an app's name in a root's apps block. `on` = that root's record, null = off there. `m` null = what
 *  that root's version asks for is not known here: only what it was given is said */
export function blockLine(m: { wants: string[]; sites: string[] } | null, on: { grants: Grants } | null): string {
  if (on) {
    const parts = Object.keys(on.grants).map(permShort);
    if (!m) return parts.join(' · ') || 'nothing allowed yet';
    const wait = notYet(m, on);
    if (wait.length) parts.push(`not allowed yet: ${wait.map(permShort).join(', ')}`);
    return parts.join(' · ') || 'reads nothing of yours';
  }
  if (!m) return 'off here';
  const reads = m.sites.length
    ? m.sites.length === 1
      ? 'reads one site'
      : `reads ${m.sites.length} sites`
    : m.wants.map((w) => permShort(w).replace(/^read /, 'reads ')).join(' · ');
  return reads ? `off here · ${reads}` : 'off here';
}

const ASK = 'build an app that ';
/** D1A: "ask <home>" puts the start of the message in MAIN's box; a draft already there is kept, this goes on a new line */
export function draftWithAsk(draft: string): string {
  if (!draft.trim()) return ASK;
  if (draft === ASK || draft.endsWith(`\n${ASK}`)) return draft;
  return `${draft.replace(/\n+$/, '')}\n${ASK}`;
}

/** D1: a newer pack was offered and some root that has the app on is still on an older one */
export const updatable = (m: ModInfo): boolean =>
  !!m.update && Object.values(m.roots).some((r) => r.sha256 !== m.update!.sha256);
/** what the newer pack wants that the current one does not */
export function updateNews(m: ModInfo): string[] {
  if (!m.update) return [];
  const now = new Set(permsOf(m));
  return permsOf(m.update).filter((p) => !now.has(p));
}

/** the apps on for a root: each in the version that root has, from the library (an app the library lost is left out) */
export function appsOn(root: RootMods | null, library: ModInfo[]): RootApp[] {
  if (!root) return [];
  const out: RootApp[] = [];
  for (const [id, on] of Object.entries(root.mods)) {
    const m = library.find((x) => x.id === id);
    if (!m) continue;
    const pack = m.update && on.sha256 === m.update.sha256 ? m.update : m;
    out.push({
      id,
      name: on.name || m.name,
      version: on.version || pack.version,
      sha: on.sha256,
      builtBy: m.built_by,
      wants: pack.wants,
      sites: pack.sites,
      icon: fileUrl(on.sha256, m.icon),
      page: fileUrl(on.sha256, m.page),
      grants: on.grants ?? {},
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
/** D8: "since 24 Dec 17:02" */
export function since(at: number): string {
  const d = new Date(at);
  return `since ${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
