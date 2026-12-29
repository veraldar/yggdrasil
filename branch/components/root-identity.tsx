'use client';

/** Who this /roots/<segment> page is. The server (app/roots/[root]/layout.tsx) names the root from
 *  one answer of the tree: its id (the key of every record and route), the segment it wears — its
 *  NAME, /roots/thor, never /roots/thor-2 — and what the owner reads. A page reached by an id (an old
 *  link) or in another case is moved to its name's address, once. A brain that did not answer in time
 *  leaves it `resolved: false`: the page asks the tree itself, then does the same. */
import { createContext, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { resolveRoot, rootLabel, rootSlug, rowsOfTree } from '@/lib/root-names';

export type RootIdentity = { id: string; slug: string; label: string; resolved: boolean };

const Ctx = createContext<RootIdentity | null>(null);

/** the root of this page: `id` for comparing with the tree's rows and keying caches, `slug` for
 *  links and calls (the brain and the API take it as well as the id), `label` for the eye */
export function useRootIdentity(): RootIdentity {
  const v = useContext(Ctx);
  if (!v) throw new Error('useRootIdentity: no /roots/[root] layout above this page');
  return v;
}

/** the same, for a shared piece that may stand outside the /roots/[root] pages (null there) */
export const useRootIdentityMaybe = (): RootIdentity | null => useContext(Ctx);

export function RootIdentityProvider({
  segment,
  initial,
  children,
}: {
  /** the word in the URL, as decoded */
  segment: string;
  initial: RootIdentity;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const path = usePathname();
  const [ident, setIdent] = useState<RootIdentity>(initial);
  // the address moved (another root's page in the same layout): what the server said is the answer
  useEffect(() => setIdent(initial), [initial.id, initial.slug, initial.label, initial.resolved]);
  // the server had no answer: ask the tree from here, a few times
  useEffect(() => {
    if (ident.resolved) return;
    let live = true;
    let tries = 0;
    const ask = async () => {
      try {
        const r = await fetch('/api/roots', {
          cache: 'no-store',
          signal: AbortSignal.timeout(10_000),
        });
        if (!live || !r.ok) throw new Error('no answer');
        const rows = rowsOfTree(await r.json());
        const id = resolveRoot(segment, rows);
        if (live && rows.some((x) => x.id === id))
          setIdent({ id, slug: rootSlug(id, rows), label: rootLabel(id, rows), resolved: true });
        else throw new Error('unknown');
      } catch {
        if (live && ++tries < 4) setTimeout(ask, 3000 * tries);
      }
    };
    void ask();
    return () => {
      live = false;
    };
  }, [ident.resolved, segment]);
  // /roots/thor-2/settings → /roots/thor/settings (same page, the name in the address)
  useEffect(() => {
    if (!ident.resolved || !path) return;
    const m = /^\/roots\/([^/]+)(\/.*)?$/.exec(path);
    if (!m) return;
    let typed = m[1];
    try {
      typed = decodeURIComponent(m[1]);
    } catch {
      /* as typed */
    }
    if (typed === ident.slug) return;
    router.replace(
      `/roots/${encodeURIComponent(ident.slug)}${m[2] ?? ''}${location.search}${location.hash}`
    );
  }, [ident.resolved, ident.slug, path, router]);
  return <Ctx.Provider value={ident}>{children}</Ctx.Provider>;
}
