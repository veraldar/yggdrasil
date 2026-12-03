'use client';

/** The server's word on this computer (lib/world-seed.ts WorldSeed) into this phone's cache — in
 *  a layout effect that runs before the page's own (it stands before the page in the tree), so
 *  the page's hooks read it before the browser paints. */
import { useLayoutEffect } from 'react';
import type { WorldSeed } from '@/lib/world-seed';
import { cacheSeed } from '@/lib/worlds';

export function WorldSeedSync({ seed }: { seed: WorldSeed }) {
  const { root, world, slug } = seed;
  useLayoutEffect(() => {
    cacheSeed({ root, world, slug });
  }, [root, world, slug]);
  return null;
}
