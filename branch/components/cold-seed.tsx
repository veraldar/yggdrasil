'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { notePage, onSeedPop, seedParent } from '@/lib/cold-seed';

/** Mounted on a page that has a parent (ADDENDUM-16 c): seeds it once when the page was opened cold, and turns
 *  the phone's back onto a seeded entry into a soft replace. `ready` = the parent is final (a session knows its
 *  root only once its card is in); the seed is made after 2.5 s regardless. Sets `window.__ozSeed` = {seed: seeded | warm, for: the page's path} once
 *  the page has been looked at (e2e hook). */
export function ColdSeed({ parent, ready = true }: { parent: string | null; ready?: boolean }) {
  const router = useRouter();
  useEffect(() => onSeedPop((href) => router.replace(href)), [router]);
  useEffect(() => {
    if (!parent) return;
    let done = false;
    let timer = 0;
    const t0 = Date.now();
    const tick = () => {
      if (done) return;
      const st = window.history.state as { __NA?: boolean } | null;
      const waited = Date.now() - t0;
      if (st?.__NA) notePage();
      if (st?.__NA && (ready || waited > 2500)) {
        done = true;
        const ok = seedParent(parent);
        // read by the e2e (a window property, not an <html> attribute: the flag-off page keeps the branch point's attributes)
        (window as unknown as { __ozSeed?: unknown }).__ozSeed = {
          seed: ok ? 'seeded' : 'warm',
          for: window.location.pathname,
        };
        return;
      }
      if (waited > 6000) return;
      timer = window.setTimeout(tick, 60);
    };
    tick();
    return () => {
      done = true;
      window.clearTimeout(timer);
      delete (window as unknown as { __ozSeed?: unknown }).__ozSeed;
    };
  }, [parent, ready]);
  return null;
}

/** in the root layout: loads lib/cold-seed.ts with the first bundle, so its popstate listener is bound before Next's */
export function ColdSeedBoot() {
  return null;
}
