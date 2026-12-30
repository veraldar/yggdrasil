'use client';

/** One store per root for its permissions, shared by the incognito key, the mark beside the name,
 *  the settings row, the permissions page and the artifact keys, so they cannot disagree.
 *  Honest by construction: a change shows only once the root said it saved it; a failed or
 *  unanswered save reads the root again and says what is true, or that it cannot tell. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { HOME_ROOT_KEY } from '@/lib/home-path';
import {
  type PermsAnswer,
  type PermsChange,
  holds,
  readAnswer,
  saveFailed,
  writeOutcome,
} from '@/lib/permissions';
import { rootLabel, rowsOfTree } from '@/lib/root-names';

export type PermsState = {
  answer: PermsAnswer | null;
  /** the change on its way */
  saving: PermsChange | null;
  /** why the last change did not happen */
  error: string;
  /** what is shown may be wrong: a save went unanswered and the root itself cannot be read, or
   *  several reads in a row failed */
  unsure: boolean;
  /** the unanswered save was about incognito: the mark shows it, whatever was last read */
  unsureIncognito: boolean;
};

const POLL_MS = 10_000;
/** this many failed reads in a row and the last answer is no longer vouched for */
const MISSES_TO_DOUBT = 3;
const EMPTY: PermsState = {
  answer: null,
  saving: null,
  error: '',
  unsure: false,
  unsureIncognito: false,
};

type Store = {
  state: PermsState;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  /** bumped by every save: a read that left before it must not paint over its answer */
  seq: number;
  reading: Promise<void> | null;
  /** failed reads in a row */
  misses: number;
  /** a lost save not yet settled: only the root itself settles it, not home's copy of it */
  lost: PermsChange | null;
};
const stores = new Map<string, Store>();

function storeOf(root: string): Store {
  let s = stores.get(root);
  if (!s) {
    s = {
      state: EMPTY,
      subs: new Set(),
      timer: null,
      seq: 0,
      reading: null,
      misses: 0,
      lost: null,
    };
    stores.set(root, s);
  }
  return s;
}

function set(s: Store, next: Partial<PermsState>) {
  const state = { ...s.state, ...next };
  if (JSON.stringify(state) === JSON.stringify(s.state)) return;
  s.state = state;
  for (const f of s.subs) f();
}

const url = (root: string) => `/api/roots/${encodeURIComponent(root)}/permissions`;

async function ask(root: string): Promise<PermsAnswer> {
  try {
    const r = await fetch(url(root), { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    return readAnswer(r.status, await r.json().catch(() => null));
  } catch {
    return { kind: 'error', why: 'no answer' };
  }
}

/** one read that was answered: what it settles */
function answered(s: Store, a: PermsAnswer, more: Partial<PermsState> = {}) {
  s.misses = 0;
  // the root itself, not the copy home keeps of one it cannot reach
  const live = (a.kind === 'ok' && !a.off) || a.kind === 'unsupported';
  // the lost save landed after all: its line is no longer true
  const landed = !!s.lost && a.kind === 'ok' && !a.off && holds(a.p, s.lost);
  if (live) s.lost = null;
  set(s, {
    answer: a,
    unsure: !!s.lost,
    unsureIncognito: s.lost?.incognito !== undefined,
    ...(landed ? { error: '' } : {}),
    ...more,
  });
}

function read(root: string): Promise<void> {
  const s = storeOf(root);
  if (s.reading) return s.reading;
  const seq = s.seq;
  s.reading = ask(root)
    .then((a) => {
      if (seq !== s.seq || s.state.saving) return;
      if (a.kind !== 'error') return answered(s, a);
      s.misses += 1;
      if (!s.state.answer || s.state.answer.kind === 'error') return set(s, { answer: a });
      // one missed read does not blank what was read before; several stop vouching for it
      if (s.misses >= MISSES_TO_DOUBT) set(s, { unsure: true });
    })
    .finally(() => {
      s.reading = null;
    });
  return s.reading;
}

async function save(root: string, label: string, change: PermsChange): Promise<boolean> {
  const s = storeOf(root);
  if (s.state.saving) return false;
  s.seq += 1;
  s.lost = null;
  set(s, { saving: change, error: '' });
  let status: number | null = null;
  let body: unknown = null;
  try {
    const r = await fetch(url(root), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
      signal: AbortSignal.timeout(15_000),
    });
    status = r.status;
    body = await r.json().catch(() => null);
  } catch {
    /* no answer: it may or may not have landed */
  }
  const sent = writeOutcome(status, body);
  if (sent === 'done') {
    const a = readAnswer(status!, body);
    // "saved" only when the answer holds what was asked
    if (a.kind === 'ok' && !a.off && holds(a.p, change)) {
      s.seq += 1;
      answered(s, a, { saving: null });
      return true;
    }
  }
  const now = await ask(root);
  s.seq += 1;
  const live = now.kind === 'ok' && !now.off;
  if (now.kind === 'ok' && !now.off && holds(now.p, change)) {
    answered(s, now, { saving: null });
    return true;
  }
  // a 2xx that did not say what was asked, with the root out of reach, is as lost as no answer
  const outcome =
    sent === 'off'
      ? 'off'
      : sent === 'unknown' || (sent === 'done' && !live)
        ? 'unknown'
        : 'refused';
  const why = (body as { error?: unknown } | null)?.error;
  s.lost = outcome === 'unknown' && !live ? change : null;
  const unread = now.kind === 'error';
  set(s, {
    ...(unread ? {} : { answer: now }),
    saving: null,
    unsure: !!s.lost || (unread && outcome !== 'off'),
    unsureIncognito: s.lost?.incognito !== undefined,
    error: saveFailed(
      label,
      change,
      sent === 'refused' && typeof why === 'string' ? why : '',
      now,
      outcome
    ),
  });
  return false;
}

function subscribe(root: string, f: () => void) {
  if (!root) return () => {};
  const s = storeOf(root);
  s.subs.add(f);
  void read(root);
  if (!s.timer) {
    s.timer = setInterval(() => {
      if (!document.hidden) void read(root);
    }, POLL_MS);
  }
  const onVis = () => {
    if (!document.hidden) void read(root);
  };
  document.addEventListener('visibilitychange', onVis);
  return () => {
    s.subs.delete(f);
    document.removeEventListener('visibilitychange', onVis);
    if (!s.subs.size && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  };
}

/** `root`: its id or name; '' = not known yet (nothing is asked) */
export function usePermissions(root: string) {
  const sub = useCallback((f: () => void) => subscribe(root, f), [root]);
  const state = useSyncExternalStore(
    sub,
    () => (root ? storeOf(root).state : EMPTY),
    () => EMPTY
  );
  return {
    ...state,
    save: useCallback(
      (change: PermsChange, label: string) =>
        root ? save(root, label, change) : Promise.resolve(false),
      [root]
    ),
    /** a line to show without a save (why a key cannot switch now) */
    say: useCallback(
      (error: string) => {
        if (root) set(storeOf(root), { error });
      },
      [root]
    ),
    dismiss: useCallback(() => {
      if (root) set(storeOf(root), { error: '' });
    }, [root]),
    reload: useCallback(() => (root ? read(root) : Promise.resolve()), [root]),
  };
}

/** the home root's name, for the pages that are home's without naming it (/settings, /artifacts) */
export function useHomeRootName(): string {
  const [name, setName] = useState('');
  useEffect(() => {
    let live = true;
    try {
      setName(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((t: { home?: { name?: string } } | null) => {
        if (live && t?.home?.name) setName(t.home.name);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return name;
}

/** a root's id and what it is called, from `root` ('' = home, null = not known yet) */
export function useMarkRoot(root: string | null): { id: string; label: string } {
  const home = useHomeRootName();
  const id = root === null ? '' : root || home;
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (!id) return;
    let live = true;
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((t) => {
        if (live && t) setLabel(rootLabel(id, rowsOfTree(t)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);
  return { id, label: label || id };
}
