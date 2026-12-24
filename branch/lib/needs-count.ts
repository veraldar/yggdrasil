'use client';

/** How many sessions of a root ask for the owner: the count on the roots tile, on the list's line and on the `sessions` icon's
 *  badge — one definition, so they cannot drift apart. (Not lib/asks.ts: that is the requests board.) */
import { useEffect, useState } from 'react';

type Row = { archived?: boolean; card?: { kind?: string; needs?: string } | null };

export const countAsks = (list: unknown): number =>
  (Array.isArray(list) ? (list as Row[]) : []).filter(
    (x) => !x?.archived && x?.card?.kind !== 'root-main' && !!(x?.card?.needs || '').trim()
  ).length;

/** the list a root's sessions come from: the home root's own, or another computer's through home */
export const asksUrl = (rootId: string | null): string =>
  rootId ? `/api/roots/${encodeURIComponent(rootId)}/sessions` : '/api/session';

export async function fetchAsks(rootId: string | null): Promise<number | null> {
  try {
    const r = await fetch(asksUrl(rootId), {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const v = (await r.json()) as unknown;
    return countAsks(rootId ? (v as { sessions?: unknown })?.sessions : v);
  } catch {
    return null;
  }
}

/** the asks count of a root, read while `on` (null: the home root); undefined until the first answer */
export function useRootAsks(rootId: string | null, on: boolean): number | undefined {
  const [n, setN] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = async () => {
      const v = await fetchAsks(rootId);
      if (live && v !== null) setN(v);
    };
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [rootId, on]);
  return n;
}
