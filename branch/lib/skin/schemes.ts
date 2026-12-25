'use client';

/** What themeOf (lib/skin/pack.ts, rule a) needs besides the stored id: the colour scheme of this phone (`prefers-color-scheme`, live) and the
 *  scheme each of the pack's theme files declares. Both are the host's to know; themeOf itself stays pure. */
import { useEffect, useState } from 'react';
import { type Scheme, cleanTheme } from '@/lib/skin/pack';

/** the phone's scheme now, and again when it switches (no save, no reload); null before the first look (server render) */
export function useDeviceScheme(): Scheme | null {
  const [s, setS] = useState<Scheme | null>(null);
  useEffect(() => {
    const q = window.matchMedia('(prefers-color-scheme: dark)');
    const read = () => setS(q.matches ? 'dark' : 'light');
    read();
    q.addEventListener('change', read);
    return () => q.removeEventListener('change', read);
  }, []);
  return s;
}

const kept = new Map<string, Scheme | null>();
const asking = new Map<string, Promise<Scheme | null>>();
/** one theme file's declared scheme (verified through the host's loader like any theme); null = not a theme this host wears */
export function schemeOf(sha: string, id: string): Promise<Scheme | null> {
  const key = `${sha}/${id}`;
  if (kept.has(key)) return Promise.resolve(kept.get(key) ?? null);
  const had = asking.get(key);
  if (had) return had;
  const p = fetch(`/api/skin/${sha}/themes/${encodeURIComponent(id)}.json`, {
    cache: 'no-cache',
    signal: AbortSignal.timeout(15_000),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: unknown) => {
      const t = cleanTheme(j, id);
      kept.set(key, t ? t.scheme : null);
      return t ? t.scheme : null;
    })
    .catch(() => null) // no answer is no verdict: asked again next time
    .finally(() => asking.delete(key));
  asking.set(key, p);
  return p;
}

/** the declared scheme of each of a pack's themes, as the files come in (`need` false = nothing is fetched: the stored theme settles it) */
export function usePackSchemes(
  sha: string | null | undefined,
  themes: readonly string[] | null | undefined,
  need = true
): Record<string, Scheme | undefined> | null {
  const ids = themes ? themes.join(' ') : '';
  const [got, setGot] = useState<{ key: string; s: Record<string, Scheme | undefined> } | null>(
    null
  );
  const key = `${sha}|${ids}`;
  useEffect(() => {
    if (!sha || !need || !ids) return;
    let live = true;
    void Promise.all(
      ids.split(' ').map(async (id) => [id, (await schemeOf(sha, id)) ?? undefined] as const)
    ).then((rows) => {
      if (live) setGot({ key, s: Object.fromEntries(rows) });
    });
    return () => {
      live = false;
    };
  }, [sha, ids, need, key]);
  return need && got?.key === key ? got.s : null;
}
