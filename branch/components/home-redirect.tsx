'use client';

/** The old home-only pages (/agents, /agents/[name]) now live under the home root
 *  (/roots/<home>/roles[/name]): this forwards there once the home root's name is known. */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { HOME_ROOT_KEY } from '@/components/roots-sheet';

export function HomeRedirect({ rest }: { rest: string }) {
  const router = useRouter();
  useEffect(() => {
    let stop = false;
    const go = (home: string) =>
      !stop && router.replace(`/roots/${encodeURIComponent(home)}/roles${rest}${location.hash}`);
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((t: { home?: { name?: string } } | null) => {
        const n = t?.home?.name;
        if (n) return go(n);
        try {
          const c = localStorage.getItem(HOME_ROOT_KEY);
          if (c) return go(c);
        } catch {
          /* private mode */
        }
      })
      .catch(() => {
        try {
          const c = localStorage.getItem(HOME_ROOT_KEY);
          if (c) go(c);
        } catch {
          /* private mode */
        }
      });
    return () => {
      stop = true;
    };
  }, [router, rest]);
  return <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">…</p>;
}
