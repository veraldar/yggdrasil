/** Switch roots by voice — the phone's part (spec artifacts/root-switch-spec.md rev 4; plan
 *  ~/Work/root-switch/PLAN-root-switch.md "The phone's flow", contracts C1–C3).
 *
 *  The voice agent hears "switch to thor" and tells the phone (C1: RPC voice_command
 *  {cmd:"switch", root, home, reachable, heard, lang}). Both handlers — the session page and the
 *  front page's roots bar (lib/roots-voice.ts) — decide here, the same way:
 *   · already on that root's MAIN → "You're already with Thor." No jump.
 *   · the root does not answer (C1's flag, or the app's fresh roots data) →
 *     "Loki isn't answering — you're still on omarchy." No jump; hands-free goes on.
 *   · else the jump: home's MAIN page, or the root's MAIN proxy page (the URL the roots page opens
 *     by hand, `openRemoteMain`), client-side — and at once the ask for that root's own switch line
 *     (C3: POST /api/session/<id>/switch-line). The line is said the moment it lands; a root that
 *     is not there (C3: 502/503/504 without root_status) sends the owner back with the S5a notice;
 *     the phone's own fallback "Thor here. Anything for me?" only for a refusal that is no verdict
 *     or no answer at all within 4.0 s.
 *  A switch in flight lives in this module's memory (it survives the client-side jump) until the
 *  target page says its line.
 *
 *  Every line follows the owner's rule (spec rule 5): the status first, then at most one natural
 *  yes/no question; never an order. Pure: no React, no LiveKit (unit tests: lib/root-switch.test.mjs). */
import { lastHeard } from './heard';
import { slugify } from './slug';

export type Lang = 'en' | 'fr';

/** what C3 is given (lead ruling 12-08: the model answers in p50 1.15 s / p90 1.3 s; the brain keeps
 *  its own hop margin inside it). A LIVE root always answers by this deadline — 200 with its own
 *  fallback when its model is late — so its answer reaches the phone by ~2.5 s. 12-09: 1.8 s left the
 *  roots 1.55 s and glm was over it on many live legs (fallback said); the brain caps at 2.5 s */
export const BRAIN_BUDGET_MS = 2_300;
/** how long the phone waits for C3's answer before its own fallback. Past ~2 s an unanswered C3 is
 *  a root that is not there: home answers 504 "did not answer in time" at its own deadline (budget
 *  + its 1.5 s hop wait ≈ 3.6 s after C1 at a 2.3 s budget) and the phone goes back with the S5a notice — no fallback
 *  said first (plan amendment 4851b828, B4 step 11: a hung root). So the wait covers home's verdict;
 *  only no answer at all by then gives the fallback. (Was: fallback at 1.5–2.0 s, room-ready window.) */
export const LINE_VERDICT_MAX_MS = 4_000;
/** C2: how long a bare "yes"/"no" acts without "over" */
export const YES_TTL_MS = 20_000;
/** a switch whose page never came is forgotten */
const PENDING_MAX_MS = 30_000;
/** fresh enough to decide a switch on (C1's own flag is ≤ 10 s old) */
const TREE_FRESH_MS = 15_000;

/** home's MAIN page */
export const MAIN_PAGE = 'main';

// ── C1 ───────────────────────────────────────────────────────────────────────

export type SwitchCmd = {
  cmd: 'switch' | 'switch_dropped';
  /** the canonical name from home's GET /root */
  root: string;
  /** the target is the home root */
  home: boolean;
  /** /root's word (home: always) */
  reachable: boolean;
  /** what the mic heard ("switch to tour") */
  heard: string;
  lang: Lang;
};

/** C1's payload (already JSON-parsed) → a switch, or null for any other command */
export function parseSwitch(o: unknown): SwitchCmd | null {
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (r.cmd !== 'switch' && r.cmd !== 'switch_dropped') return null;
  const root = typeof r.root === 'string' ? r.root.trim() : '';
  if (!root) return null;
  return {
    cmd: r.cmd,
    root,
    home: r.home === true,
    reachable: r.reachable !== false,
    heard: typeof r.heard === 'string' ? r.heard.replace(/\s+/g, ' ').trim().slice(0, 120) : '',
    lang: r.lang === 'fr' ? 'fr' : 'en',
  };
}

// ── where things are ─────────────────────────────────────────────────────────

/** GET /api/roots, as much as a switch needs */
export type RootRow = {
  id?: string;
  name: string;
  reachable?: boolean;
  main?: string | null;
  main_proxy?: string | null;
};
export type RootsTree = { home: { name: string; main?: string | null } | null; roots: RootRow[] };

/** a root's MAIN as home keeps it (root/src/roots.rs ensure_main_proxy titles it "[MAIN] <root>") */
export const proxySlug = (root: string) => slugify(`[MAIN] ${root}`);

/** the page a switch lands on */
export type Target = {
  root: string;
  /** its id, the key its voice is kept under (`root` is the name it wears); '' = home */
  rootId: string;
  home: boolean;
  /** the page's slug: `main`, or the proxy's `main-<root>` */
  slug: string;
  /** the session C3 is asked of: home's MAIN (its id, else `main`), or the root's MAIN proxy */
  id: string;
  href: string;
  reachable: boolean;
  /** no proxy yet: the root's MAIN id home adopts first (the roots page's adoptIfNeeded) */
  adopt?: string;
};

/** the page the owner is on: its slug, the session it pinned, the root its card names */
export type Here = { slug: string; pin?: string; root?: string | null };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const homeOf = (tree: RootsTree | null, homeName: string) => tree?.home?.name || homeName;

/** the target page of a switch, or null when this phone does not know the root */
export function resolveTarget(
  cmd: Pick<SwitchCmd, 'root' | 'home' | 'reachable'>,
  tree: RootsTree | null,
  homeName = ''
): Target | null {
  const hn = homeOf(tree, homeName);
  if (cmd.home || (hn && same(cmd.root, hn))) {
    return {
      root: hn || cmd.root,
      rootId: '',
      home: true,
      slug: MAIN_PAGE,
      id: tree?.home?.main || MAIN_PAGE,
      href: `/session/${MAIN_PAGE}`,
      reachable: true,
    };
  }
  const r = tree?.roots.find((x) => same(x.name, cmd.root) || (!!x.id && same(x.id, cmd.root)));
  if (!r) return null;
  const slug = proxySlug(r.name);
  const proxy = r.main_proxy || '';
  return {
    root: r.name,
    rootId: r.id || r.name,
    home: false,
    slug,
    id: proxy,
    href: proxy ? `/session/${slug}?id=${encodeURIComponent(proxy)}` : `/session/${slug}`,
    reachable: cmd.reachable !== false && r.reachable !== false,
    ...(!proxy && r.main ? { adopt: r.main } : {}),
  };
}

/** the root the page talks to: MAIN's page = home; a root's MAIN proxy = that root; any other
 *  session = the root its card names, else home */
export function currentRoot(tree: RootsTree | null, here: Here, homeName = ''): string {
  const hn = homeOf(tree, homeName) || 'home';
  if (here.slug === MAIN_PAGE) return hn;
  const r = tree?.roots.find(
    (x) => (!!here.pin && x.main_proxy === here.pin) || proxySlug(x.name) === here.slug
  );
  return r?.name || here.root || hn;
}

/** the page is already that root's MAIN (home: MAIN's page; a root: its proxy page) */
export function alreadyThere(t: Target, here: Here): boolean {
  if (t.slug !== here.slug) return false;
  return t.home || !here.pin || !t.id || here.pin === t.id;
}

// ── the lines ────────────────────────────────────────────────────────────────

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export type NoticeKind = 'already' | 'unreachable' | 'dropped' | 'fallback';

/** the fixed lines, said by the phone at once (spec "Every line you hear"): `root` = the root the
 *  command named, `where` = the root you stay on (unreachable) or home (dropped) */
export function notice(kind: NoticeKind, lang: Lang, root: string, where = ''): string {
  const R = cap(root);
  if (lang === 'fr') {
    if (kind === 'already') return `Tu es déjà avec ${R}.`;
    if (kind === 'unreachable') return `${R} ne répond pas — tu es toujours sur ${where}.`;
    if (kind === 'dropped')
      return `${R} ne répond plus ; ça n'a pas été envoyé. On revient sur ${where} ?`;
    return `${R} ici. Quelque chose pour moi ?`;
  }
  if (kind === 'already') return `You're already with ${R}.`;
  if (kind === 'unreachable') return `${R} isn't answering — you're still on ${where}.`;
  if (kind === 'dropped') return `${R} stopped answering; that was not sent. Back to ${where}?`;
  return `${R} here. Anything for me?`;
}

/** the line under the dock (spec S1c, S5a, S5b): a glyph + the words, never colour alone */
export type Note = { glyph: '→' | '×'; text: string };
export const heardNote = (heard: string, root: string): Note => ({
  glyph: '→',
  text: heard ? `“${heard}” · ${root}` : root,
});
export const noteOf = (kind: NoticeKind, root: string, heard = ''): Note =>
  kind === 'unreachable'
    ? { glyph: '×', text: `${root} isn't answering · still here` }
    : kind === 'dropped'
      ? { glyph: '×', text: `${root} stopped answering · not sent` }
      : kind === 'already'
        ? { glyph: '→', text: `${heard ? `“${heard}” · ` : ''}${root} · already here` }
        : heardNote(heard, root);

// ── the decision ─────────────────────────────────────────────────────────────

export type Decision =
  | { kind: 'already' | 'unreachable'; root: string; say: string; note: Note }
  | { kind: 'jump'; target: Target; from: string; note: Note };

/** what a C1 `switch` does on this page (plan steps 2–4) */
export function decide(
  cmd: SwitchCmd,
  tree: RootsTree | null,
  here: Here,
  homeName = ''
): Decision {
  const where = currentRoot(tree, here, homeName);
  const t = resolveTarget(cmd, tree, homeName);
  const root = t?.root || cmd.root;
  if (t && alreadyThere(t, here))
    return {
      kind: 'already',
      root,
      say: notice('already', cmd.lang, root),
      note: noteOf('already', root, cmd.heard),
    };
  // unknown here (no roots data), off, or no MAIN to land on: no jump
  if (!t || !t.reachable || (!t.id && !t.adopt))
    return {
      kind: 'unreachable',
      root,
      say: notice('unreachable', cmd.lang, root, where),
      note: noteOf('unreachable', root),
    };
  return { kind: 'jump', target: t, from: where, note: heardNote(cmd.heard, root) };
}

/** C1 `switch_dropped` (S5b): the notice, and home asks "back to ‹home›?" (C2 then:"switch") */
export function dropped(cmd: SwitchCmd, tree: RootsTree | null, homeName = '') {
  const home = homeOf(tree, homeName) || 'home';
  return {
    say: notice('dropped', cmd.lang, cmd.root, home),
    note: noteOf('dropped', cmd.root),
    yes: { then: 'switch', root: home, ttl_ms: YES_TTL_MS } as const,
  };
}

/** C2 after a switch line: a bare "yes"/"no" goes to the MAIN that asked */
export const YES_SEND = { then: 'send', ttl_ms: YES_TTL_MS } as const;

// ── C3: the root's own line, its verdict, or the fallback ───────────────────

export type LineAnswer = {
  line: string;
  id?: string;
  fallback: boolean;
  waiting: number;
  /** C3 says the ROOT did not answer (502/503 without `root_status`): no line, go back (S5a) */
  dead?: true;
};
export type Line = {
  text: string;
  /** brain: C3 answered in time (its own fallback included); phone: the phone's fallback */
  from: 'brain' | 'phone';
  fallback: boolean;
  /** C3's message id: marked heard, never auto-spoken */
  id?: string;
  /** the root is dead (C3's word): `text` is the S5a notice, said where the owner came from */
  dead?: true;
};

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** this device's heard watermark for a page (C3 counts the replies after it) */
export const heardAfter = (slug: string): number | null => lastHeard(slug) || null;

/** C3 through the app (POST /api/session/<id>/switch-line): the answer, or null (not 200, no
 *  line, a failure) — the phone then says its own fallback */
export async function askLine(
  id: string,
  body: { heard_after: number | null; lang: Lang; from: string; heard: string; budget_ms: number },
  f: Fetch = (u, i) => fetch(u, i)
): Promise<LineAnswer | null> {
  try {
    const r = await f(`/api/session/${encodeURIComponent(id)}/switch-line`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    const d = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r.ok) {
      // the root itself did not answer — an older root says root_status (404), a late one is 504
      // a live root always answers by its own deadline (200, fallback:true when its model is late):
      // home's 502/503/504 WITHOUT root_status is a root that is not there (a hung one: a sleeping
      // Mac, a silent cut → 504 after ~3 s). An older root says root_status (404); the app route's
      // own failures say via:"app" — both give the fallback line (plan amendment 4851b828)
      const dead =
        (r.status === 502 || r.status === 503 || r.status === 504) &&
        d?.root_status === undefined &&
        d?.via !== 'app';
      return dead ? { line: '', fallback: true, waiting: 0, dead: true } : null;
    }
    const line = typeof d?.line === 'string' ? d.line.trim() : '';
    if (!line) return null;
    return {
      line,
      ...(typeof d?.id === 'string' && d.id ? { id: d.id } : {}),
      fallback: d?.fallback === true,
      waiting: Number(d?.waiting) || 0,
    };
  } catch {
    return null;
  }
}

/** the line to say: C3's line the moment it lands; a dead root (C3's verdict) → the S5a notice; a
 *  refusal that is no verdict (an older root, the app's own failure, 400) → the phone's fallback at
 *  once; no answer at all within `maxMs` of the command (`at`) → the fallback. */
export function raceLine(
  answer: Promise<LineAnswer | null>,
  o: {
    root: string;
    lang: Lang;
    at: number;
    /** where the owner came from (the S5a notice of a dead root names it) */
    from?: string;
    maxMs?: number;
    now?: () => number;
  }
): Promise<Line> {
  const now = o.now ?? Date.now;
  const fb = (): Line => ({
    text: notice('fallback', o.lang, o.root),
    from: 'phone',
    fallback: true,
  });
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number) =>
    new Promise<void>((done) => timers.push(setTimeout(done, Math.max(0, o.at + ms - now()))));
  const late = after(o.maxMs ?? LINE_VERDICT_MAX_MS).then(fb);
  const said = answer.then(
    (a): Line =>
      a?.dead
        ? {
            text: notice('unreachable', o.lang, o.root, o.from || 'home'),
            from: 'phone',
            fallback: true,
            dead: true,
          }
        : a
          ? { text: a.line, from: 'brain', fallback: a.fallback, ...(a.id ? { id: a.id } : {}) }
          : fb(),
    () => fb()
  );
  return Promise.race([said, late]).finally(() => timers.forEach(clearTimeout));
}

/** a root whose MAIN has no stand-in at home yet: home adopts it (POST /api/roots/<root>/adopt,
 *  the roots page's adoptIfNeeded) — the proxy's id, or null */
export async function adoptMain(
  root: string,
  id: string,
  f: Fetch = (u, i) => fetch(u, i)
): Promise<string | null> {
  try {
    const r = await f(`/api/roots/${encodeURIComponent(root)}/adopt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(4_000),
    });
    const d = (await r.json().catch(() => ({}))) as { proxy?: unknown };
    return r.ok && typeof d.proxy === 'string' && d.proxy ? d.proxy : null;
  } catch {
    return null;
  }
}

// ── a switch in flight ───────────────────────────────────────────────────────

export type Pending = {
  root: string;
  rootId: string;
  home: boolean;
  slug: string;
  id: string;
  lang: Lang;
  heard: string;
  /** when the command came (ms epoch) */
  at: number;
  /** this device's heard watermark for the target before the switch: replies after it are
   *  counted ("catch up" reads them), never read out on arrival */
  heardBefore: number;
  /** what to say on arrival: C3's line, a dead root's notice, or the fallback (≤ 4.0 s) */
  line: Promise<Line>;
  /** the root the owner came from, and the page (path + query) to go back to if the root is dead */
  from: string;
  back: Back;
  /** C3 itself, late or not: its message id is marked heard */
  answer: Promise<LineAnswer | null>;
};

let pending: Pending | null = null;

/** fire C3 at once and remember the switch for the page it lands on (plan step 4) */
export function startSwitch(
  t: Target,
  cmd: SwitchCmd,
  from: string,
  at: number,
  deps: { fetch?: Fetch; now?: () => number; back?: Back } = {}
): Pending {
  const heardBefore = lastHeard(t.slug);
  // a dead root is only a root: home's own MAIN never sends the owner back
  const answer = askLine(
    t.id,
    {
      heard_after: heardBefore || null,
      lang: cmd.lang,
      from,
      heard: cmd.heard,
      budget_ms: BRAIN_BUDGET_MS,
    },
    deps.fetch
  ).then((a) => (a?.dead && t.home ? null : a));
  const p: Pending = {
    root: t.root,
    rootId: t.rootId,
    home: t.home,
    slug: t.slug,
    id: t.id,
    lang: cmd.lang,
    heard: cmd.heard,
    at,
    heardBefore,
    line: raceLine(answer, { root: t.root, lang: cmd.lang, at, from, now: deps.now }),
    from,
    back: deps.back ?? { path: '' },
    answer,
  };
  pending = p;
  return p;
}

/** the switch that landed on this page, if any (the page's slug and pinned session) */
export function pendingFor(slug: string, pin = '', now = Date.now()): Pending | null {
  const p = pending;
  if (!p) return null;
  if (now - p.at > PENDING_MAX_MS) {
    pending = null;
    return null;
  }
  if (p.slug !== slug) return null;
  if (!p.home && pin && p.id && pin !== p.id) return null;
  return p;
}

/** a page to go back to: a session page (its slug + pinned session) or another path (the roots
 *  bar's home screen) */
export type Back = { path: string; slug?: string; pin?: string };

type BackNotice = { text: string; note: Note; back: Back; at: number };
let backNotice: BackNotice | null = null;

/** C3 says the root is dead (plan C3 dead-root rule): the owner goes back to `back`, where this
 *  notice is said ("‹Root› isn't answering — you're still on ‹current›.") */
export function goBackNotice(p: Pending, text: string, now = Date.now()): Back {
  backNotice = { text, note: noteOf('unreachable', p.root), back: p.back, at: now };
  return p.back;
}

/** the page the owner came back to takes its notice — once, within 15 s */
export function takeBackNotice(
  here: { slug?: string; pin?: string; path?: string },
  now = Date.now()
) {
  const b = backNotice;
  if (!b || now - b.at > 15_000) return null;
  const mine = b.back.slug
    ? here.slug === b.back.slug && (!b.back.pin || !here.pin || here.pin === b.back.pin)
    : !!here.path && here.path === b.back.path;
  if (!mine) return null;
  backNotice = null;
  return b;
}

/** the page said its line (or gave up): the switch is over */
export function clearPending(p: Pending | null): void {
  if (p && pending === p) pending = null;
}

// ── home's root list, kept warm ──────────────────────────────────────────────

let tree: { at: number; tree: RootsTree } | null = null;
let treeP: Promise<RootsTree | null> | null = null;

/** GET /api/roots, at most `maxAgeMs` old; a failed read keeps the last one */
export function rootsTree(
  maxAgeMs = TREE_FRESH_MS,
  f: Fetch = (u, i) => fetch(u, i),
  now: () => number = Date.now
): Promise<RootsTree | null> {
  if (tree && now() - tree.at <= maxAgeMs) return Promise.resolve(tree.tree);
  if (!treeP) {
    treeP = f('/api/roots', { cache: 'no-store', signal: AbortSignal.timeout(2_500) })
      .then(async (r) => {
        const t = r.ok ? ((await r.json().catch(() => null)) as RootsTree | null) : null;
        if (t && Array.isArray(t.roots)) tree = { at: now(), tree: t };
        return tree?.tree ?? null;
      })
      .catch(() => tree?.tree ?? null)
      .finally(() => {
        treeP = null;
      });
  }
  return treeP;
}

/** tests: forget the cached root list and any switch in flight */
export function resetRootSwitch(): void {
  tree = null;
  treeP = null;
  pending = null;
  backNotice = null;
  note = null;
}

// ── the line under the dock ──────────────────────────────────────────────────

let note: (Note & { until: number }) | null = null;
const noteSubs = new Set<() => void>();
const emitNote = () => noteSubs.forEach((f) => f());

/** show `n` under the dock for `ms` — on this page and on the page a jump lands on */
export function showNote(n: Note, ms = 6_000): void {
  const mine = { ...n, until: Date.now() + ms };
  note = mine;
  emitNote();
  setTimeout(() => {
    if (note !== mine) return;
    note = null;
    emitNote();
  }, ms);
}
export const getNote = (): Note | null => note;
export const getNoteServer = (): Note | null => null;
export function subscribeNote(f: () => void): () => void {
  noteSubs.add(f);
  return () => void noteSubs.delete(f);
}

// ── after the line ───────────────────────────────────────────────────────────

/** resolves once the deck that is speaking now (or about to) goes quiet — or after `maxMs` */
export function afterSpeech(
  get: () => { phase: string },
  subscribe: (f: () => void) => () => void,
  maxMs = 60_000
): Promise<void> {
  return new Promise((done) => {
    let started = get().phase !== 'idle';
    let off: () => void = () => {};
    const end = () => {
      clearTimeout(t);
      off();
      done();
    };
    const t = setTimeout(end, maxMs);
    off = subscribe(() => {
      if (get().phase !== 'idle') started = true;
      else if (started) end();
    });
    // nothing to say (an empty line) — nothing to wait for
    if (!started) setTimeout(() => !started && end(), 1_500);
  });
}
