'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { usePathname, useRouter } from 'next/navigation';
import { ContinueTerminal } from '@/components/app/continue-claude';
import { HomeBand, HomeHead, ListHead, listSub } from '@/components/app/home-parts';
import { type Swipe, SwipeRow } from '@/components/app/swipe-row';
import { TodoCountTag } from '@/components/app/todo-list';
import { ColdSeed } from '@/components/cold-seed';
import { LineIcon } from '@/components/line-icon';
import { MainBar } from '@/components/main-bar';
import { Marked } from '@/components/marked';
import { ModelTag } from '@/components/model-tag';
import { HOME_ROOT_KEY, type Tree } from '@/components/roots-sheet';
import { RoleTag } from '@/components/skin/role-tag';
import { useUiSet } from '@/components/skin/skin-provider';
import { Door } from '@/components/tree-door';
import { engineWord } from '@/lib/agents';
import { countUnseen, seenInit } from '@/lib/artifact-read';
import type { ArtifactEntry } from '@/lib/artifacts';
import { CARD_ST, type Card, type Runs, modelTag, rowState } from '@/lib/card';
import { ROOTS_PATH, homePathOf } from '@/lib/home-path';
import { countAsks } from '@/lib/needs-count';
import { askedSessions, clearAsked, notifyReply } from '@/lib/notify';
import { lastRead, markRead } from '@/lib/read';
import { CLOSED_PAGE, type Suggested } from '@/lib/session-close';
import { topicAt } from '@/lib/session-list-pick';
import { useNewHeader } from '@/lib/skin/header';
import { slugify } from '@/lib/slug';
import type { TodoCount } from '@/lib/todo';
import { DOOR_KEY, MAIN_SLUG, isMainSlug, isOnboardPrompt } from '@/lib/tree-first';
import { VOICE_TEST_SLUG, voiceTestOn } from '@/lib/voice-test';
import { cacheTreeThemes, cachedRootTheme, chosenWorld } from '@/lib/worlds';

// open-question circles go stale after this long
const OPEN_QUESTION_TTL_MS = 48 * 60 * 60 * 1000;

/** localStorage: which branches the user folded/unfolded, per session id
 *  (`closed:<id>` = that parent's closed sessions shown) */
const TREE_OPEN_KEY = 'oz-tree-open';

type Sess = {
  id: string;
  title: string;
  // set on sub-sessions: the session that spawned them (via an agent task).
  // Children never sort the list themselves — they nest under their parent
  parentId?: string | null;
  preview: string;
  updated: number;
  lastRole?: string;
  lastAt?: number;
  /** when the owner last wrote in it (their own newest message orders the list) */
  userAt?: number;
  /** the newest owner-side time anywhere in its sub-tree, hidden sub-sessions included */
  topicAt?: number;
  lastHasQ?: boolean;
  msgs?: number;
  pending?: boolean;
  /** its role (the badge) — the brain's `agent` field */
  agent?: string | null;
  /** what runs it (the small grey word; none on the root): root · claude · antigravity · … */
  engine?: string | null;
  /** the owner's own terminal conversation continued here: its kind (badge [TRM]), else null */
  harness?: string | null;
  card?: Card | null;
  archived?: boolean; // closed by its parent — hidden behind "N closed"
  /** what effectively runs it, as the brain says (12-01): held while a quota reset holds it */
  runs?: Runs | null;
  /** MAIN suggests closing it: who, when, why */
  suggested?: Suggested | null;
  /** a lead's kept to-do list: how far it is */
  todo?: TodoCount;
  /** a closed row: how many sub-sessions closed with it */
  closedBelow?: number;
};

type GHit = {
  id: string;
  title: string;
  hits: number;
  lastHit: number;
  snippets: { role: string; time: number; text: string }[];
};

/** Compact row stamp: clock time for today, short date for older — Discord style. */
function fmtListTime(t?: number): string {
  if (!t) return '';
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** MAIN would close it: its own section on top, a swipe decides */
const isSuggested = (s: Sess) => !!s.suggested && !s.archived;

/** the list's order (owner 11-17): when the owner last wrote in it — never a reply's time */
const byOwner = (s: { userAt?: number; updated?: number }) => s.userAt || s.updated || 0;

/** working = a run in flight (pending) or the brain's card says so — a card can be
 *  working with no run this proxy sees (a voice run, a run on another root). The one
 *  truth for the rows' green dot, the band chip's count and the working filter, so
 *  the chip's number is exactly what the rows show */
const isWorking = (s: Sess) => rowState(s).working; // (a quota-held turn is not working, 12-01)

type Act = 'close' | 'reopen' | 'keep';
/** the line at the bottom after a swipe: what was done and its undo, or a question first */
type Toast = { text: string; key: number; label?: string; act?: () => void; stay?: boolean };
const TOAST_MS = 6000;
/** suggested rows shown before "N more" */
const SUGGESTED_SHOWN = 4;

/** a row as it reads once `act` is done, before the brain has answered */
function acted(s: Sess, act: Act): Sess {
  if (act === 'keep') return { ...s, suggested: null };
  return { ...s, archived: act === 'close', suggested: act === 'close' ? s.suggested : null };
}

export default function SessionsPage() {
  const router = useRouter();
  // the UI set this page wears (the root's skin, addendum 14, P): plain = today's list
  const ui = useUiSet();
  const newHead = useNewHeader();
  const pathname = usePathname();
  const { setTheme } = useTheme();
  // the door, per device (never the server store): not walked yet → the
  // tree alone. Unknown until the first client render — so the server HTML
  // IS the door (it paints before any script), and the layout's boot script
  // hides it before paint on a device that walked it (brand.css § door)
  const [tf, setTf] = useState<'first' | 'done' | null>(null);
  // voice tests on (settings): the roots carry the voice-test room instead
  const [vt, setVt] = useState(false);
  useEffect(() => {
    try {
      const walked = !!localStorage.getItem(DOOR_KEY);
      setTf(walked ? 'done' : 'first');
      // the bare `/` is the door's address; a device that walked it goes on to the roots list
      // (the layout's boot script does the same before first paint on a full load)
      if (walked && window.location.pathname === '/') {
        router.replace(ROOTS_PATH + window.location.search + window.location.hash);
      }
    } catch {
      setTf('done'); // private mode can't keep the flag — never trap it on the tree
    }
    setVt(voiceTestOn());
  }, [router]);
  // instant paint on back-navigation: the last fetched list is cached in
  // sessionStorage (per-tab), so the rows are there before the first fetch
  // answers — the fresh fetch then updates/corrects underneath
  const [sessions, setSessions] = useState<Sess[]>(() => {
    try {
      const raw = sessionStorage.getItem('oz-sessions');
      return raw ? (JSON.parse(raw) as Sess[]) : [];
    } catch {
      return [];
    }
  });
  // artifacts the agents left unseen — drives the header bell badge;
  // counted on the same load/poll cycle as the session list
  const [unseenArts, setUnseenArts] = useState(0);
  // the band chip ("N working") taps to a working-only list; tap again clears
  // it — and it clears itself when nothing works any more (never a zero list)
  const [onlyWorking, setOnlyWorking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  // the terminal's sessions (Claude Code, Antigravity, opencode): watch live, continue here
  const [continuing, setContinuing] = useState(false);
  // the roots sheet (every computer of the tree) and this computer's name — a row of another
  // computer carries its name as a tag; unknown ('') = every row with a computer carries it
  const [homeRoot, setHomeRoot] = useState('');
  // /<name> is the home root's screen: any other name (or an old bookmark of a renamed root) goes
  // to the roots list once the home root's name is known
  useEffect(() => {
    if (!homeRoot || pathname === '/') return;
    if (pathname !== homePathOf(homeRoot) && pathname !== `${homePathOf(homeRoot)}/`) {
      router.replace(ROOTS_PATH);
    }
  }, [homeRoot, pathname, router]);
  const [pendingJoins, setPendingJoins] = useState(0);
  // how many roots run another build than home: a mark on the roots key
  const [rootsBehind, setRootsBehind] = useState(0);
  const [rootThemes, setRootThemes] = useState<Record<string, string | null>>({});
  // root id → the name the owner reads (a v1 id is thor-2 or rt_…; its name is thor, sigyn)
  const [rootNames, setRootNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const loadInFlightRef = useRef(false);
  const loadAgainRef = useRef(false); // asked for while one was on its way: one more after it
  // a swipe acts at once and the toast takes it back: closing keeps the session (12-30; it erased
  // it before), so there is nothing to hold back. `acts` = how a swiped row reads until a list asked for
  // after the brain's answer is here: an older one on its way must not bring the row back
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const acts = useRef(new Map<string, { as: (s: Sess) => Sess; done: number }>());
  // the closed sessions: how many, and the newest of them (the list carries only open ones)
  const [closed, setClosed] = useState<{ total: number; rows: Sess[] }>({ total: 0, rows: [] });
  const closedLimit = useRef(0);
  const [closedOpen, setClosedOpen] = useState(false); // folded on every visit
  const [allSuggested, setAllSuggested] = useState(false);

  // sub-sessions group under their parent at render time, to any depth; the
  // parent list's sort order is untouched. Children whose parent is gone
  // (deleted) fall back to the top level — nothing silently disappears
  const kidsById = useMemo(() => {
    const m = new Map<string, Sess[]>();
    for (const s of sessions) {
      if (!s.parentId || isSuggested(s)) continue; // listed apart, never twice
      const arr = m.get(s.parentId);
      if (arr) arr.push(s);
      else m.set(s.parentId, [s]);
    }
    for (const arr of m.values()) arr.sort((a, b) => byOwner(b) - byOwner(a));
    return m;
  }, [sessions]);
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  // every ancestor of something in flight: `work` = a run or a working card
  // below (the folded pill shows it green), `hot` = that or a blocked card —
  // a hot branch opens by default, a calm one folds
  const below = useMemo(() => {
    const work = new Set<string>();
    const hot = new Set<string>();
    for (const s of sessions) {
      if (s.archived) continue;
      const st = s.card?.status;
      const w = isWorking(s);
      if (!w && st !== 'blocked') continue;
      const seen = new Set<string>();
      for (let p = s.parentId; p && !seen.has(p); p = byId.get(p)?.parentId) {
        seen.add(p);
        hot.add(p);
        if (w) work.add(p);
      }
    }
    return { work, hot };
  }, [sessions, byId]);
  // MAIN is not a row: it is the roots (MAINFRAME-C) — with voice tests on,
  // the roots carry voice-test (and MAIN, unreachable then, stays out too).
  // MAIN's own sub-sessions surface at the top: nothing silently disappears
  const rootsSlug = vt ? VOICE_TEST_SLUG : MAIN_SLUG;
  const inRoots = (s: Sess) => {
    const sl = slugify(s.title || '');
    return isMainSlug(sl) || sl === rootsSlug;
  };
  const mainRow = useMemo(
    () => sessions.find((s) => slugify(s.title || '') === rootsSlug),
    [sessions, rootsSlug]
  );
  const tops = useMemo(() => {
    const held = new Set(sessions.filter(inRoots).map((s) => s.id));
    return sessions.filter(
      (s) =>
        !held.has(s.id) &&
        !isSuggested(s) &&
        (!s.parentId || !byId.has(s.parentId) || held.has(s.parentId))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, byId, rootsSlug]);
  // the roots walk while MAIN works — the band then shares its clock
  const [rootsWorking, setRootsWorking] = useState(false);

  // which parents have their sub-tree expanded — what the user chose, per
  // id, kept on the device; unchosen branches follow `below.hot`
  const [subsOpen, setSubsOpen] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(TREE_OPEN_KEY) || '{}') as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const isOpen = (id: string) => subsOpen[id] ?? below.hot.has(id);
  function setSubOpen(id: string, open: boolean) {
    setSubsOpen((o) => {
      const next = { ...o, [id]: open };
      try {
        localStorage.setItem(TREE_OPEN_KEY, JSON.stringify(next));
      } catch {
        /* private mode / quota — the choice lasts this visit */
      }
      return next;
    });
  }
  function toggleSubs(id: string, dflt = below.hot.has(id)) {
    setSubOpen(id, !(subsOpen[id] ?? dflt));
  }

  // global transcript search — lives on home because "where did I talk about
  // X?" starts from the session list; results replace the list while active
  const [gOpen, setGOpen] = useState(false);
  const [gq, setGq] = useState('');
  const [gHits, setGHits] = useState<GHit[] | null>(null);
  const [gBusy, setGBusy] = useState(false);
  // one live search at a time: a newer keystroke ABORTS the in-flight query
  // instead of being dropped — the old guard swallowed everything typed while
  // a slow (50-session fan-out) search ran, leaving results for "y" showing
  // under an input that said "yggdrasil"
  const gAbort = useRef<AbortController | null>(null);
  const gqRef = useRef('');

  useEffect(() => {
    const q = gq.trim();
    gqRef.current = q;
    // 1-char queries scan every session for noise — don't fire them
    if (!gOpen || q.length < 2) {
      setGHits(null);
      return;
    }
    const t = setTimeout(() => {
      gAbort.current?.abort();
      const ctrl = new AbortController();
      gAbort.current = ctrl;
      setGBusy(true);
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then((r) => r.json())
        .then((d) => {
          if (gqRef.current === q) setGHits(d.sessions || []);
        })
        .catch(() => {
          if (!ctrl.signal.aborted && gqRef.current === q) setGHits([]);
        })
        .finally(() => {
          if (gAbort.current === ctrl) setGBusy(false);
        });
    }, 350);
    return () => clearTimeout(t);
  }, [gq, gOpen]);

  const loadClosed = useCallback(async (limit = closedLimit.current) => {
    closedLimit.current = limit;
    try {
      const r = await fetch(`/api/session/closed?limit=${limit}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const d = await r.json();
      if (r.ok && Array.isArray(d?.rows)) setClosed({ total: Number(d.total) || 0, rows: d.rows });
    } catch {
      /* transient — keep showing what is there */
    }
  }, []);

  const loadRef = useRef<() => Promise<void>>(async () => {});
  const load = useCallback(async () => {
    // backgrounded mobile tabs freeze in-flight polls for minutes and then
    // fail on resume — bound each request, never overlap, never throw
    if (loadInFlightRef.current) {
      loadAgainRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    const asked = Date.now();
    setLoading(true);
    // artifact count rides along in parallel — its failure never touches
    // the session list
    const artsP = fetch('/api/artifact', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then((r) => r.json() as Promise<ArtifactEntry[]>)
      .catch(() => null);
    if (!document.hidden) void loadClosed(); // nobody reads the count in the background
    try {
      const r = await fetch('/api/session', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const list: Sess[] = await r.json();
      for (const [id, a] of acts.current) if (a.done && a.done <= asked) acts.current.delete(id);
      // another computer's MAIN lives in the roots sheet, not on the list
      const visible = list
        .filter((x) => x.card?.kind !== 'root-main')
        .map((x) => acts.current.get(x.id)?.as(x) ?? x);
      setSessions(visible);
      try {
        sessionStorage.setItem('oz-sessions', JSON.stringify(visible));
      } catch {
        /* quota — skip cache */
      }
      // first run after this feature shipped: treat everything currently in
      // the list as read — a wall of unread dots helps nobody
      if (!localStorage.getItem('oz-read-init')) {
        for (const s of list) markRead(slugify(s.title || s.id), s.lastAt || 0);
        localStorage.setItem('oz-read-init', '1');
      }
      // sessions the user asked a question in: when a reply lands, it's
      // their turn again — notify (even from the background). pending=false
      // proves the run actually finished (mid-run steps also end in an
      // assistant message)
      for (const s of list) {
        const slug = slugify(s.title || s.id);
        if (!askedSessions().includes(slug)) continue;
        if (s.lastRole === 'assistant' && !s.pending) {
          clearAsked(slug);
          void notifyReply(slug);
        }
      }
    } catch {
      /* transient — keep showing the stale list */
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
      if (loadAgainRef.current) {
        loadAgainRef.current = false;
        void loadRef.current();
      }
    }
    // first run after this feature ships: everything already on disk counts
    // as seen — a bell opening at "167" helps nobody
    const arts = await artsP;
    if (Array.isArray(arts)) {
      seenInit(arts);
      setUnseenArts(countUnseen(arts));
    }
  }, [loadClosed]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const onTree = useCallback(
    (t: Tree) => {
      setPendingJoins(t.joins?.length ?? 0);
      setRootsBehind((t.roots ?? []).filter((r) => r.behind).length);
      cacheTreeThemes(t);
      // only worlds someone picked (theme_rev > 0): an unpicked one is the brain's name-hashed
      // default, and adopting it flipped the owner's light app to dark aether (11-23 22:17)
      const map: Record<string, string | null> = {};
      for (const r of t.roots ?? []) {
        if (r.id) map[r.id] = chosenWorld(r.theme, r.theme_rev);
      }
      setRootThemes((prev) => ({ ...prev, ...map }));
      const names: Record<string, string> = {};
      for (const r of t.roots ?? []) if (r.id && r.name) names[r.id] = r.name;
      setRootNames((prev) => ({ ...prev, ...names }));
      const homeWorld = chosenWorld(t.home?.theme, t.home?.theme_rev);
      if (homeWorld) setTheme(homeWorld);
      const n = t.home?.name || '';
      if (!n) return;
      setHomeRoot(n);
      try {
        localStorage.setItem(HOME_ROOT_KEY, n);
      } catch {
        /* private mode — known for this visit */
      }
    },
    [setTheme]
  );
  useEffect(() => {
    try {
      setHomeRoot(localStorage.getItem(HOME_ROOT_KEY) || '');
      const sp = new URLSearchParams(window.location.search);
      // an old link to the sheet (`/?roots=1`) is the roots page now
      if (sp.get('roots') === '1') router.replace(ROOTS_PATH);
    } catch {
      /* private mode */
    }
    fetch('/api/roots', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? (r.json() as Promise<Tree>) : null))
      .then((t) => t && onTree(t))
      .catch(() => {});
  }, [onTree, router]);

  useEffect(() => {
    load();
    // background watcher for "my turn" across sessions
    const t = setInterval(() => {
      if (document.hidden) void load();
    }, 8000);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  async function create() {
    const title = name.trim() || `session ${new Date().toLocaleString()}`;
    const r = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: title }),
    });
    const s = await r.json();
    if (s.id) router.push(`/session/${slugify(s.title)}?id=${s.id}`);
    setCreating(false);
    setName('');
  }

  function say(next: Omit<Toast, 'key'> | null) {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = null;
    setToast(next && { ...next, key: Date.now() });
    if (next && !next.stay) toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    []
  );

  /** one act on the brain; false = it did not happen (the toast says why) */
  async function post(s: Sess, act: Act, undo = false): Promise<boolean> {
    const as = undo
      ? (x: Sess) => ({ ...x, archived: s.archived, suggested: s.suggested })
      : (x: Sess) => acted(x, act);
    const entry = { as, done: 0 };
    acts.current.set(s.id, entry);
    let why = '';
    try {
      const r = await fetch(`/api/session/${s.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ do: act, undo }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) why = String((await r.json().catch(() => ({})))?.error || `error ${r.status}`);
    } catch {
      why = 'no answer';
    }
    entry.done = Date.now();
    if (why && acts.current.get(s.id) === entry) acts.current.delete(s.id);
    if (why) say({ text: `not done: “${s.title}”: ${why}` });
    await load();
    return !why;
  }

  const patch = (id: string, f: (s: Sess) => Sess) =>
    setSessions((list) => list.map((x) => (x.id === id ? f(x) : x)));

  /** a swipe: the row moves at once, the brain is told, the toast can take it back */
  function swipe(s: Sess, act: Act) {
    const name = s.title || s.id;
    const known = sessions.some((x) => x.id === s.id);
    // closing the last open sub folds the parent's sub-tree so the closed child hides behind its
    // "N closed" pill instead of staying unfolded (!liveKids shows closed rows when opened)
    const foldedParent =
      act === 'close' &&
      !!s.parentId &&
      !(kidsById.get(s.parentId) || []).some((k) => k.id !== s.id && !k.archived);
    if (foldedParent && s.parentId) setSubOpen(s.parentId, false);
    if (known) patch(s.id, (x) => acted(x, act));
    else if (act === 'reopen') setSessions((l) => [...l, acted(s, act)]);
    if (act === 'reopen' && !s.parentId)
      setClosed((c) => ({
        total: Math.max(0, c.total - 1),
        rows: c.rows.filter((x) => x.id !== s.id),
      }));
    if (act === 'close' && !s.parentId) setClosed((c) => ({ ...c, total: c.total + 1 }));
    const done = post(s, act);
    if (foldedParent && s.parentId) {
      const pid = s.parentId;
      void done.then((ok) => {
        if (!ok) setSubOpen(pid, true);
      });
    }
    say({
      text: `${act === 'close' ? 'closed' : act === 'keep' ? 'kept' : 'reopened'} “${name}”`,
      label: 'undo',
      act: () => {
        say(null);
        // never before the act itself has landed
        void done.then((ok) => {
          if (!ok) return;
          if (foldedParent && s.parentId) setSubOpen(s.parentId, true);
          patch(s.id, () => s);
          return post(s, act === 'close' ? 'reopen' : act === 'keep' ? 'keep' : 'close', true);
        });
      },
    });
  }

  /** closing stops what runs in it: a working one asks first */
  function close(s: Sess) {
    if (!isWorking(s) && !below.work.has(s.id)) return swipe(s, 'close');
    say({
      text: `“${s.title || s.id}” is working. Stop it and close?`,
      label: 'close',
      act: () => swipe(s, 'close'),
      stay: true,
    });
  }

  const isUnread = (s: Sess) =>
    s.lastRole === 'assistant' && (s.lastAt || 0) > lastRead(slugify(s.title || s.id));

  // the caption counts every run on the box (MAIN's too); the crown walks
  // for the branches only — MAIN's run walks the roots
  const working = sessions.filter(isWorking).length;
  const askCount = countAsks(sessions);
  const branchWorking = sessions.some((s) => s.pending && !inRoots(s));
  // the filter never lies about the live list: nothing working → the filter
  // lifts itself (the chip reads "all quiet", there is nothing to show)
  useEffect(() => {
    if (onlyWorking && working === 0) setOnlyWorking(false);
  }, [onlyWorking, working]);

  /** working-only view: every working session (closed ones included — the
   *  closed key still gates them, the filter does not swallow rows) with the
   *  ancestors it hangs from, so a nested child stays visible under its
   *  parent. Nothing else changes: order law, closed/hidden handling. */
  const shownTops = useMemo(() => {
    if (!onlyWorking) return tops;
    const keep = new Set<string>();
    for (const s of sessions) {
      if (!isWorking(s)) continue;
      keep.add(s.id);
      for (let p = s.parentId; p && !keep.has(p); p = byId.get(p)?.parentId) keep.add(p);
    }
    return tops.filter((s) => keep.has(s.id));
  }, [onlyWorking, tops, sessions, byId]);

  // the list's order law (owner 11-17): the session with the newest message first — a running
  // or unread one shows its dot, it does not jump the order. Per topic (owner 12-24, "order
  // topics"): a top row and everything under it is one topic, placed by the owner's newest word
  // anywhere in it (lib/session-list-pick topicAt)
  // (the top row shows that time, so the order reads on the screen)
  const topicTime = useMemo(
    () =>
      new Map(
        tops.map((s) => [
          s.id,
          topicAt(
            s,
            (id) => kidsById.get(id),
            (x) => Math.max(byOwner(x), x.topicAt || 0)
          ),
        ])
      ),
    [tops, kidsById]
  );
  const sortTop = (list: Sess[]) =>
    [...list].sort((a, b) => (topicTime.get(b.id) || 0) - (topicTime.get(a.id) || 0));

  /** One level of the tree: its open sessions, then — behind a small
   *  "N closed" key (`key` remembers it) — the closed ones. Top level rows
   *  are <li>s; nested ones sit in their parent's .oz-kids */
  function group(list: Sess[], key: string, depth = 0, showClosed = false) {
    const open = list.filter((s) => !s.archived);
    // the top's closed ones are in the closed section at the end of the list
    const closed = depth ? list.filter((s) => s.archived) : [];
    const shown = showClosed || !!subsOpen[key];
    const Item = depth ? 'div' : 'li';
    return (
      <>
        {open.map((s) => (
          <Item key={s.id}>{branch(s, depth)}</Item>
        ))}
        {closed.length > 0 && !showClosed && (
          <Item>
            <button
              aria-expanded={shown}
              onClick={() => toggleSubs(key, false)}
              className={`oz-closed ${shown ? 'open' : ''}`}
            >
              {closed.length} closed
            </button>
          </Item>
        )}
        {shown && closed.map((s) => <Item key={s.id}>{branch(s, depth)}</Item>)}
      </>
    );
  }

  /** what MAIN would close, on top: a swipe closes or keeps each */
  function suggestedSection() {
    const list = sortTop(sessions.filter((s) => isSuggested(s) && (!onlyWorking || isWorking(s))));
    if (!list.length) return null;
    const shown = allSuggested ? list : list.slice(0, SUGGESTED_SHOWN);
    return (
      <>
        <li className="oz-sec ask" data-testid="suggested-head">
          suggested to close · {list.length}
        </li>
        {shown.map((s) => (
          <li key={s.id} data-testid="suggested-row">
            {branch(s, 0)}
          </li>
        ))}
        {list.length > shown.length && (
          <li>
            <button onClick={() => setAllSuggested(true)} className="oz-closed">
              {list.length - shown.length} more
            </button>
          </li>
        )}
        <li className="oz-hint">← swipe left to close · swipe right to keep →</li>
        <li className="oz-sec">open</li>
      </>
    );
  }

  /** the closed sessions, folded on every visit: a swipe right opens one again */
  function closedSection() {
    // the ones this page knows of itself (just closed, or a list that still carries them) first
    const mine = shownTops.filter((s) => s.archived);
    const ids = new Set(sessions.map((s) => s.id));
    const rows = [...mine, ...closed.rows.filter((s) => !ids.has(s.id) && !onlyWorking)];
    const total = onlyWorking ? rows.length : Math.max(closed.total, rows.length);
    if (!total) return null;
    return (
      <>
        <li>
          <button
            aria-expanded={closedOpen}
            onClick={() => {
              if (!closedOpen && !closedLimit.current) void loadClosed(CLOSED_PAGE);
              setClosedOpen((o) => !o);
            }}
            className={`oz-closed all ${closedOpen ? 'open' : ''}`}
            data-testid="closed-key"
          >
            <span>closed · {total}</span>
            <span>{closedOpen ? 'hide' : 'show'}</span>
          </button>
        </li>
        {closedOpen && (
          <>
            <li className="oz-hint">swipe right to reopen →</li>
            {rows.map((s) => (
              <li key={s.id} data-testid="closed-row">
                {branch(s, 0)}
              </li>
            ))}
            {total > rows.length && (
              <li>
                <button
                  onClick={() => void loadClosed(closedLimit.current + CLOSED_PAGE)}
                  className="oz-closed"
                >
                  {total - rows.length} more
                </button>
              </li>
            )}
          </>
        )}
      </>
    );
  }

  /** a session row, then (unfolded) its sub-tree. The card speaks first:
   *  its status as a dot/word, its question ("asks: …") or headline as the
   *  subtitle; without a card the row reads as it always did */
  function branch(s: Sess, depth: number) {
    const kids = kidsById.get(s.id) || [];
    const liveKids = kids.filter((k) => !k.archived).length;
    const open = kids.length > 0 && isOpen(s.id);
    const kidLive = below.work.has(s.id);
    const unread = isUnread(s);
    // last assistant message still asks something and no reply followed →
    // outlined circle; decays after 48h. lastHasQ is computed server-side on
    // the FULL message text — the 80-char preview usually ends before it
    const openQ =
      s.lastRole === 'assistant' &&
      !s.pending &&
      !!s.lastHasQ &&
      Date.now() - (s.lastAt || 0) < OPEN_QUESTION_TTL_MS;
    const st = CARD_ST[rowState(s).key];
    const working = isWorking(s);
    const needs = (s.card?.needs || '').trim();
    const sub = isSuggested(s) ? (
      <>
        <span className="oz-by">{s.suggested!.by}</span> {s.suggested!.why || s.card?.headline}
      </>
    ) : needs ? (
      <>
        <span className="oz-asks">asks:</span> {needs}
      </>
    ) : (
      s.card?.headline ||
      (isOnboardPrompt(s.preview || '') // the brain's setup brief, never for eyes
        ? 'setup'
        : s.preview)
    );
    const dot = depth ? 'text-[10px]' : '';
    // left closes, right keeps a suggested one and opens a closed one again; MAIN does neither
    const fixed = isMainSlug(slugify(s.title || ''));
    const left: Swipe | undefined =
      fixed || s.archived ? undefined : { word: 'close', act: () => close(s) };
    const right: Swipe | undefined = fixed
      ? undefined
      : s.archived
        ? { word: 'reopen', act: () => swipe(s, 'reopen') }
        : isSuggested(s)
          ? { word: 'keep', act: () => swipe(s, 'keep') }
          : undefined;
    const onRoot = s.card?.root && s.card.root !== homeRoot ? s.card.root : null;
    const rootWorld = !onRoot
      ? null
      : onRoot in rootThemes
        ? rootThemes[onRoot]
        : cachedRootTheme(onRoot);
    return (
      <>
        <SwipeRow
          compact={depth > 0}
          unread={unread}
          rs={
            needs ? 'asks' : working ? 'working' : s.card?.status === 'failed' ? 'failed' : 'quiet'
          }
          onOpen={() => router.push(`/session/${slugify(s.title || s.id)}?id=${s.id}`)}
          left={left}
          right={right}
        >
          {/* state law: working is green and breathes, unread is weight + a
              text-colored dot, the open question rings ○; a card that is
              blocked/failed takes the dot in its own color */}
          <div className="oz-r1">
            {working ? (
              <span
                className={`oz-breathe ${dot} text-[var(--oz-success)]`}
                aria-label="working"
                data-dot=""
              >
                ●
              </span>
            ) : st?.dot ? (
              <span className={dot} style={{ color: st.c }} aria-hidden="true" data-dot="">
                ●
              </span>
            ) : openQ ? (
              <span aria-label="open question" data-dot="">
                ○
              </span>
            ) : unread ? (
              <span className={dot} aria-label="unread" data-dot="">
                ●
              </span>
            ) : null}
            <span className={`t ${depth ? 'opacity-85' : ''}`}>
              {/* the badge is the role (roles rework 11-22): [MAI] [LEA] [BUI] [FIX] [REV] [RES],
                  [TRM] for the owner's own terminal conversation — never the engine */}
              <RoleTag s={s} isMain={isMainSlug(slugify(s.title || ''))} ui={ui} />
              {/* it runs on another computer: that computer's name, + its world's swatch when
                  a world was picked for it (rows only render client-side: the server pass is
                  the door, so reading the paint cache here cannot split hydration) */}
              {onRoot && (
                <>
                  <span className="mr-1 opacity-60" data-testid="root-tag">
                    [{rootNames[onRoot] || onRoot}]
                  </span>
                  {rootWorld && (
                    <span
                      className="oz-swt mr-1"
                      data-theme={rootWorld}
                      data-testid="root-tag-swatch"
                      aria-hidden="true"
                    >
                      <i style={{ background: 'var(--oz-bg)' }} />
                      <i style={{ background: 'var(--oz-success)' }} />
                      <i style={{ background: 'var(--oz-info)' }} />
                    </span>
                  )}
                </>
              )}
              {s.title || s.id}
            </span>
            {kids.length > 0 && (
              // tap target for the sub-tree only — the row itself still
              // opens the session; work anywhere below shows green while
              // folded, so activity is visible even then
              <span
                role="button"
                aria-expanded={open}
                aria-label={
                  liveKids
                    ? `${liveKids} sub-session${liveKids === 1 ? '' : 's'}`
                    : `${kids.length} closed sub-session${kids.length === 1 ? '' : 's'}`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSubs(s.id);
                }}
                className={`oz-subs ${open ? 'open' : kidLive ? 'live' : ''}`}
              >
                {liveKids ? `${liveKids} sub${liveKids === 1 ? '' : 's'}` : `${kids.length} closed`}
                {kidLive && !open ? ' ●' : ''}
              </span>
            )}
            {/* one status word, nothing longer (owner 11-17): "working" while it works — the
                rest is the dot's color ([TRM] says a terminal's conversation already) */}
            {working && (
              <span className="oz-st" style={{ color: 'var(--oz-success)' }}>
                working
              </span>
            )}
            {/* the engine, one small grey word (none on the root): claude · agy · copilot · opencode · codex */}
            {engineWord(s.engine) && (
              <span className="oz-eng" data-testid="engine-word">
                {engineWord(s.engine)}
              </span>
            )}
            <time>{fmtListTime((!depth && topicTime.get(s.id)) || byOwner(s))}</time>
          </div>
          {(sub || !depth || modelTag(s) || s.todo) && (
            <div className="oz-r2w">
              <div className="oz-r2">
                {sub || '\u00a0'}
                {!!s.closedBelow &&
                  !kids.length &&
                  ` · with ${s.closedBelow} sub-session${s.closedBelow === 1 ? '' : 's'}`}
              </div>
              <TodoCountTag todo={s.todo} />
              <ModelTag row={s} />
            </div>
          )}
        </SwipeRow>
        {open && (
          <div className="oz-kids">{group(kids, `closed:${s.id}`, depth + 1, !liveKids)}</div>
        )}
      </>
    );
  }

  if (tf !== 'done') return <Door />;

  return (
    <>
      {/* cold entry: the list walks back to MAIN (ADDENDUM-16 c) */}
      <ColdSeed parent={pathname === '/' ? null : `/session/${MAIN_SLUG}`} />
      {/* the last row scrolls clear of the roots (84 px + the safe area) */}
      <main
        className="relative mx-auto flex min-h-dvh max-w-md flex-col px-3"
        style={{ paddingBottom: 'calc(var(--oz-roots-h) + 16px + env(safe-area-inset-bottom))' }}
      >
        {/* the wordmark (the way into settings), the roots, the artifact runestone (it counts
            what you haven't seen), refresh — then the tree as a quiet band. Both are the home
            screen's parts every computer's own page is built from (components/app/home-parts) */}
        {ui === 'plain' ? (
          <>
            <HomeHead
              title={homeRoot || '…'}
              newHead={newHead}
              appsRoot={homeRoot}
              settingsHref="/settings"
              artifactsHref="/artifacts"
              requestsHref="/requests"
              unseen={unseenArts}
              joins={pendingJoins}
              behind={rootsBehind}
              loading={loading}
              onRefresh={load}
            />
            <HomeBand
              name="your box"
              working={working}
              walk={branchWorking}
              shared={branchWorking && rootsWorking}
              only={onlyWorking}
              onToggle={() => setOnlyWorking((v) => !v)}
            />
          </>
        ) : (
          <ListHead
            ui={ui}
            title={homeRoot || 'sessions'}
            appsRoot={homeRoot}
            sub={listSub(
              sessions.filter((x) => !isMainSlug(slugify(x.title || ''))).length,
              askCount
            )}
            working={working}
            asks={askCount}
            joins={pendingJoins}
            behind={rootsBehind}
            settingsHref="/settings"
            artifactsHref="/artifacts"
            requestsHref="/requests"
            unseen={unseenArts}
            loading={loading}
            onRefresh={load}
          />
        )}

        <div className="mb-2 flex items-stretch gap-1.5">
          <button
            onClick={() => setCreating(true)}
            className="oz-k ok oz-newkey h-11 flex-1 justify-start px-3 text-[13px]"
            data-testid="new-session-key"
          >
            <LineIcon name="plus" size={14} /> <span>new session</span>
          </button>
          {/* work started on the computer (Claude Code, Antigravity, opencode): one key */}
          <button
            aria-label="work in the terminal"
            aria-pressed={continuing}
            onClick={() => setContinuing((c) => !c)}
            className={`oz-k oz-termkey h-11 w-11 ${continuing ? 'on' : ''}`}
            data-testid="terminal-key"
          >
            <LineIcon name="terminal" size={14} />
          </button>
          {!gOpen && (
            <button
              aria-label="search all sessions"
              onClick={() => setGOpen(true)}
              className="oz-k oz-searchkey h-11 w-11"
            >
              <LineIcon name="search" size={14} />
            </button>
          )}
        </div>

        {creating && (
          <div className="oz-box mb-2 p-3">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && create()}
              placeholder="session name…"
              className="oz-field mb-2.5"
            />
            <div className="flex gap-1.5">
              <button onClick={create} className="oz-k ok flex-1">
                create & open
              </button>
              <button onClick={() => setCreating(false)} className="oz-k px-4">
                cancel
              </button>
            </div>
          </div>
        )}
        {continuing && <ContinueTerminal onClose={() => setContinuing(false)} />}

        {/* global search — expands from the search key into the query field */}
        {gOpen && (
          <div className="oz-box mb-2 flex items-center gap-2 px-3 py-2">
            <LineIcon name="search" size={14} className="text-[var(--oz-dim)]" />
            <input
              autoFocus
              value={gq}
              onChange={(e) => setGq(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setGOpen(false);
                  setGq('');
                  e.currentTarget.blur();
                }
              }}
              placeholder="search all sessions…"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--oz-dim)]"
              style={{ caretColor: 'var(--oz-active)' }}
            />
            {gBusy && <span className="text-[10px] text-[var(--oz-dim)]">···</span>}
            <button
              aria-label="close global search"
              onClick={() => {
                setGOpen(false);
                setGq('');
              }}
              className="text-[var(--oz-dim)] hover:text-[var(--oz-text)]"
            >
              <LineIcon name="close" size={12} />
            </button>
          </div>
        )}

        {gOpen && gq.trim() ? (
          /* results replace the list: grouped per session, newest match first */
          gHits && gHits.length === 0 ? (
            <div className="pt-6 text-center text-xs text-[var(--oz-dim)]">no hits</div>
          ) : (
            <ul className="flex flex-col gap-1">
              {(gHits || []).map((h) => (
                <li key={h.id}>
                  <button
                    onClick={() =>
                      router.push(
                        `/session/${slugify(h.title)}?id=${h.id}&q=${encodeURIComponent(gq.trim())}`
                      )
                    }
                    className="oz-row"
                  >
                    <div className="oz-r1">
                      <span className="t">{h.title}</span>
                      <time>
                        {fmtListTime(h.lastHit)} · {h.hits} hit{h.hits === 1 ? '' : 's'}
                      </time>
                    </div>
                    {h.snippets.map((sn, i) => (
                      <div key={i} className={`oz-r2 ${i === 0 ? '' : 'opacity-70'}`}>
                        <span className="text-[10px]">
                          {sn.role === 'assistant' ? 'agent' : sn.role} ·{' '}
                        </span>
                        <Marked text={sn.text} q={gq} />
                      </div>
                    ))}
                  </button>
                </li>
              ))}
              {gBusy && !gHits && (
                <li className="pt-6 text-center text-xs text-[var(--oz-dim)]">searching…</li>
              )}
            </ul>
          )
        ) : (
          <ul className="flex flex-col gap-1">
            {/* one list, the owner's own newest message first (11-17) — MAIN's sub-tree no
                longer sits above the rest (MAIN itself is the roots); each nests to any depth.
                The band chip's filter ("N working") narrows it to the working and their
                ancestors — the closed key still gates its rows behind their parent */}
            {suggestedSection()}
            {group(sortTop(shownTops), 'closed:top')}
            {closedSection()}
          </ul>
        )}
      </main>

      {/* the tree's roots, the ground of the page: MAIN — tap to open it,
          hold to talk to it from here */}
      <MainBar
        main={mainRow}
        branchWorking={branchWorking}
        onSettled={load}
        onWorking={setRootsWorking}
      />

      {/* what a swipe did, with its undo — or the question a working session asks first */}
      {toast && (
        <div
          key={toast.key}
          role="status"
          className="oz-toast fixed inset-x-3 z-50 mx-auto max-w-md"
          style={{ bottom: 'calc(var(--oz-roots-h) + 8px + env(safe-area-inset-bottom))' }}
        >
          <div className="msg">{toast.text}</div>
          {toast.label && (
            <button
              onClick={toast.act}
              className={`oz-k sm ${toast.label === 'undo' ? 'ok' : 'red'}`}
            >
              {toast.label}
            </button>
          )}
          {toast.stay ? (
            <button onClick={() => say(null)} className="oz-k sm">
              no
            </button>
          ) : (
            <span className="oz-toast-bar" style={{ animationDuration: `${TOAST_MS}ms` }} />
          )}
        </div>
      )}
    </>
  );
}
