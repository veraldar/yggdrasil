'use client';

/** One store per root for its permissions, shared by the incognito key, the mark beside the name,
 *  the settings row, the permissions page and the artifact keys, so they cannot disagree.
 *  Honest by construction: a change shows only once the root said it saved it; a failed or
 *  unanswered save reads the root again and says what is true, or that it cannot tell. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { HOME_ROOT_KEY } from '@/lib/home-path';
import { rootLabel, rowsOfTree } from '@/lib/root-names';
import {
  type PermsAnswer,
  type PermsChange,
  holds,
  readAnswer,
  saveFailed,
} from '@/lib/permissions';

export type PermsState = {
  answer: PermsAnswer | null;
  /** the change on its way */
  saving: PermsChange | null;
  /** why the last change did not happen */
  error: string;
  /** a save went unanswered and the root cannot be read: what is shown may be wrong */
  unsure: boolean;
};

const POLL_MS = 10_000;
const EMPTY: PermsState = { answer: null, saving: null, error: '', unsure: false };

type Store = {
  state: PermsState;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  /** bumped by every save: a read that left before it must not paint over its answer */
  seq: number;
  reading: Promise<void> | null;
};
const stores = new Map<string, Store>();

function storeOf(root: string): Store {
  let s = stores.get(root);
  if (!s) {
    s = { state: EMPTY, subs: new Set(), timer: null, seq: 0, reading: null };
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

function read(root: string): Promise<void> {
  const s = storeOf(root);
  if (s.reading) return s.reading;
  const seq = s.seq;
  s.reading = ask(root)
    .then((a) => {
      if (seq !== s.seq || s.state.saving) return;
      // one missed read does not blank what was read before
      if (a.kind === 'error' && s.state.answer && s.state.answer.kind !== 'error') return;
      set(s, { answer: a, ...(a.kind === 'error' ? {} : { unsure: false }) });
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
  set(s, { saving: change, error: '' });
  let why = '';
  try {
    const r = await fetch(url(root), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await r.json().catch(() => null)) as { error?: unknown } | null;
    if (r.ok) {
      const a = readAnswer(r.status, body);
      // "saved" only when the answer holds what was asked
      if (a.kind === 'ok' && !a.off && holds(a.p, change)) {
        s.seq += 1;
        set(s, { answer: a, saving: null, unsure: false });
        return true;
      }
    } else if (typeof body?.error === 'string') why = body.error;
  } catch {
    /* no answer: it may or may not have landed — the read below says */
  }
  const now = await ask(root);
  s.seq += 1;
  if (now.kind === 'ok' && !now.off && holds(now.p, change)) {
    set(s, { answer: now, saving: null, unsure: false });
    return true;
  }
  const unread = now.kind === 'error';
  set(s, {
    ...(unread ? {} : { answer: now }),
    saving: null,
    unsure: unread,
    error: saveFailed(label, change, why, now),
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
