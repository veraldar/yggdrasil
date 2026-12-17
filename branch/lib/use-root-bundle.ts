'use client';

/** What every Settings v2 page of one root reads: its settings (home flag, reachable, roles, engines),
 *  its harness rows (`/api/roots/<root>/harness`; an older root answers 409 → the rows are built from
 *  its settings `engines`), and my defaults (`/api/defaults/roles`, home's). The root's own world is
 *  worn the way /roots/[root]/settings wears it. Joined roots: every call goes through
 *  /api/roots/<root>/… — a part a root lacks says "<root> needs an update for this", nothing else. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HOME_ROOT_KEY } from '@/components/roots-sheet';
import { type HarnessRow, harnessesFromEngines, normalizeHarnesses } from '@/lib/harnesses';
import { type DefaultsResp, normalizeDefaults } from '@/lib/role-defaults';
import {
  type WorldId,
  cacheRootTheme,
  cachedRootTheme,
  chosenWorld,
  useScopedTheme,
} from '@/lib/worlds';

export type RootRole = {
  name: string;
  description?: string;
  harness?: string | null;
  model?: string | null;
  fallback?: unknown;
  pinned?: boolean;
};

export type RootSettings = {
  root: string;
  home?: boolean;
  reachable?: boolean;
  seen?: number | null;
  theme?: string | null;
  theme_rev?: number;
  models?: string[];
  roles?: RootRole[];
  engines?: { name: string; label?: string; model?: string | null; models?: string[] }[];
};

export type Bundle = {
  settings: RootSettings | null;
  /** the settings GET failed (not "loading"): the brain's line */
  settingsErr: string;
  rows: HarnessRow[] | null;
  /** the rows were built from settings (the root's brain has no GET /harness yet) */
  rowsFallback: boolean;
  defaults: DefaultsResp | null;
  isHome: boolean;
  reachable: boolean;
  loaded: boolean;
  reload: () => Promise<void>;
};

export function useRootBundle(
  rootId: string,
  want: { rows?: boolean; defaults?: boolean } = {}
): Bundle {
  const enc = encodeURIComponent(rootId);
  const [settings, setSettings] = useState<RootSettings | null>(null);
  const [settingsErr, setSettingsErr] = useState('');
  const [rows, setRows] = useState<HarnessRow[] | null>(null);
  const [rowsFallback, setRowsFallback] = useState(false);
  const [defaults, setDefaults] = useState<DefaultsResp | null>(null);
  const [cachedHome, setCachedHome] = useState('');
  const [world, setWorld] = useState<WorldId | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    try {
      setCachedHome(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const isHome = settings ? settings.home === true : !!cachedHome && cachedHome === rootId;
  const reachable = isHome ? true : (settings?.reachable ?? false);

  // this root's own world (home's is the app's): the cache first, the server's word when it lands
  useLayoutEffect(() => {
    setWorld(isHome ? null : cachedRootTheme(rootId));
  }, [rootId, isHome]);
  useScopedTheme(world);

  const reload = useCallback(async () => {
    const getJson = async (url: string) => {
      const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(14_000) }).catch(
        () => null
      );
      const d = r ? await r.json().catch(() => null) : null;
      return { r, d };
    };
    const [s, h, d] = await Promise.all([
      getJson(`/api/roots/${enc}/settings`),
      want.rows ? getJson(`/api/roots/${enc}/harness`) : Promise.resolve(null),
      want.defaults ? getJson('/api/defaults/roles') : Promise.resolve(null),
    ]);
    if (!alive.current) return;
    let st: RootSettings | null = null;
    if (s.r?.ok && s.d) {
      st = s.d as RootSettings;
      setSettings(st);
      setSettingsErr('');
      if (st.home) {
        /* home's world is the app's own (next-themes keeps it) */
      } else {
        const w = chosenWorld(st.theme, st.theme_rev);
        setWorld(w);
        cacheRootTheme(rootId, w);
      }
    } else {
      setSettingsErr(
        (s.d as { error?: string } | null)?.error ||
          (s.r ? `${rootId} did not answer (${s.r.status})` : `${rootId} did not answer`)
      );
    }
    if (h) {
      if (h.r?.ok && h.d) {
        setRows(normalizeHarnesses(h.d));
        setRowsFallback(false);
      } else if (st) {
        // 409 outdated / 404: that root's brain has no GET /harness — what its settings say
        setRows(harnessesFromEngines(st.engines, st.roles));
        setRowsFallback(true);
      }
    }
    if (d) setDefaults(d.r?.ok ? normalizeDefaults(d.d) : null);
    setLoaded(true);
  }, [enc, rootId, want.rows, want.defaults]);

  useEffect(() => {
    void reload();
    const onVis = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [reload]);

  return { settings, settingsErr, rows, rowsFallback, defaults, isHome, reachable, loaded, reload };
}
