'use client';

/** The phone's half of apps: the calls to bifrost's routes, the lists kept for the first paint, and what this device
 *  remembers (which permissions it has seen granted: a permission gone since is "removed", not "never asked", D8B). */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type ModInfo, type Offer, type RootApp, type RootMods, appsOn } from './mods';
import type { BrainAnswer } from './mod-broker';
import { forgetOff, modKey, parseLayout, serializeLayout } from './skin/header-layout';

const CHANGED = 'ygg:apps';
/** something turned on, off or was granted: every list on screen reads again */
export const appsChanged = () => window.dispatchEvent(new Event(CHANGED));
export function onAppsChanged(run: () => void): () => void {
  window.addEventListener(CHANGED, run);
  return () => window.removeEventListener(CHANGED, run);
}

const send = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });

export type Library = { available: boolean; mods: ModInfo[] };
export async function getLibrary(): Promise<Library | null> {
  try {
    const r = await send('/api/mods', 'GET');
    if (!r.ok) return null;
    const d = (await r.json()) as Library;
    return { available: !!d.available, mods: Array.isArray(d.mods) ? d.mods : [] };
  } catch {
    return null;
  }
}

export type RootAnswer = { ok: true; data: RootMods } | { ok: false; needsUpdate: boolean; error: string };
async function rootAnswer(root: string, method: string, body?: unknown): Promise<RootAnswer> {
  try {
    const r = await send(`/api/roots/${encodeURIComponent(root)}/mods`, method, body);
    const d = (await r.json().catch(() => null)) as (RootMods & { error?: string; needs_update?: boolean }) | null;
    if (r.ok && d && d.mods && typeof d.mods === 'object') return { ok: true, data: d };
    return { ok: false, needsUpdate: !!d?.needs_update, error: d?.error || `${root} did not answer (${r.status})` };
  } catch {
    return { ok: false, needsUpdate: false, error: `${root} did not answer` };
  }
}
export const getRootMods = (root: string) => rootAnswer(root, 'GET');
export type RootOp =
  | { op: 'on'; id: string; sha256: string }
  | { op: 'off'; id: string }
  | { op: 'grant' | 'revoke'; id: string; perm: string };
export async function putRootMods(root: string, op: RootOp): Promise<RootAnswer> {
  const a = await rootAnswer(root, 'PUT', op);
  if (a.ok) {
    if (op.op === 'off') {
      forgetGranted(root, op.id);
      forgetTakenOut(op.id);
    }
    if (op.op === 'grant') rememberGranted(root, op.id, [op.perm]);
    appsChanged();
  }
  return a;
}

export async function getOffers(): Promise<Offer[] | null> {
  try {
    const r = await send('/api/mods/offers', 'GET');
    if (!r.ok) return null;
    const d = (await r.json()) as { offers?: Offer[] };
    return Array.isArray(d.offers) ? d.offers : [];
  } catch {
    return null;
  }
}
export async function dismissOffer(oid: string): Promise<void> {
  await send(`/api/mods/offers/${encodeURIComponent(oid)}`, 'PUT', { state: 'dismissed' }).catch(() => null);
}

export async function callApp(id: string, b: { root: string; call: string; args: unknown; ticket?: string }): Promise<BrainAnswer> {
  const r = await send(`/api/mods/${encodeURIComponent(id)}/call`, 'POST', b);
  const d = (await r.json().catch(() => null)) as BrainAnswer | null;
  return d && typeof d.ok === 'boolean' ? d : { ok: false, error: 'offline' };
}
export async function ticketFor(id: string, root: string, perm: string): Promise<string | null> {
  const r = await send(`/api/mods/${encodeURIComponent(id)}/ticket`, 'POST', { root, perm });
  const d = (await r.json().catch(() => null)) as { ticket?: unknown } | null;
  return r.ok && typeof d?.ticket === 'string' ? d.ticket : null;
}
export const endTicket = (ticket: string) =>
  void fetch(`/api/mods/ticket/${encodeURIComponent(ticket)}`, { method: 'DELETE', keepalive: true }).catch(() => {});

// ── what this device remembers ──

const GRANTED = 'ygg.apps.granted';
const read = <T,>(key: string, none: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) || 'null') as T) ?? none;
  } catch {
    return none;
  }
};
const write = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode */
  }
};
type Seen = Record<string, string[]>;
export const grantedSeen = (root: string, id: string): string[] => read<Seen>(GRANTED, {})[`${root} ${id}`] ?? [];
export function rememberGranted(root: string, id: string, perms: string[]) {
  if (!perms.length) return;
  const all = read<Seen>(GRANTED, {});
  const k = `${root} ${id}`;
  all[k] = [...new Set([...(all[k] ?? []), ...perms])];
  write(GRANTED, all);
}
export function forgetGranted(root: string, id: string) {
  const all = read<Seen>(GRANTED, {});
  delete all[`${root} ${id}`];
  write(GRANTED, all);
}

/** turned off: a key the owner once took out of a header (×) shows again when the app is turned on again */
function forgetTakenOut(id: string) {
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('ygg.hdr.')) continue;
      const raw = localStorage.getItem(k);
      const l = parseLayout(raw, { v: 1, row1: [], row2: [] });
      if (l.off?.includes(modKey(id))) localStorage.setItem(k, serializeLayout(forgetOff(l, modKey(id))));
    }
  } catch {
    /* private mode */
  }
}

// ── the apps of a root's pages ──

const appsKey = (root: string) => `ygg.apps.on.${root}`;

/** the apps on for `root`, for its header and app page: the last known list paints first, then the brain's. A brain that
 *  does not answer leaves what is shown. `root` '' = not known yet. */
export function useRootApps(root: string): { apps: RootApp[]; loaded: boolean; reload: () => void } {
  const [state, setState] = useState<{ root: string; apps: RootApp[]; loaded: boolean }>({ root: '', apps: [], loaded: false });
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
  useEffect(() => {
    if (!root) return;
    let live = true;
    setState((s) => (s.root === root ? s : { root, apps: read<RootApp[]>(appsKey(root), []), loaded: false }));
    void (async () => {
      const mine = await getRootMods(root);
      if (!live) return;
      if (!mine.ok) {
        if (mine.needsUpdate) {
          write(appsKey(root), []);
          setState({ root, apps: [], loaded: true });
        }
        return;
      }
      // nothing on: no need of the library
      const lib = Object.keys(mine.data.mods).length ? await getLibrary() : { available: true, mods: [] };
      if (!live || !lib) return;
      const apps = appsOn(mine.data, lib.mods);
      for (const a of apps) rememberGranted(root, a.id, Object.keys(a.grants));
      write(appsKey(root), apps);
      setState({ root, apps, loaded: true });
    })();
    return () => {
      live = false;
    };
  }, [root, n]);
  const apps = useMemo(() => (state.root === root ? state.apps : []), [state, root]);
  return { apps, loaded: state.root === root && state.loaded, reload };
}

/** the library, for the settings pages and the offer card; null until it answered */
export function useLibrary(): { lib: Library | null; reload: () => void } {
  const [lib, setLib] = useState<Library | null>(null);
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
  useEffect(() => {
    let live = true;
    void getLibrary().then((l) => live && l && setLib(l));
    return () => {
      live = false;
    };
  }, [n]);
  return { lib, reload };
}
