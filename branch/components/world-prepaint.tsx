/** A computer's world from the first paint (lib/world-seed.ts): the inline script paints it before
 *  the browser does on a page load; WorldSeedSync hands the same word to the page's hooks
 *  (lib/worlds.ts) on a load and on an in-app navigation alike. A server component: the seed
 *  comes from the segment layout (lib/root-world.ts). */
import { WorldSeedSync } from '@/components/world-seed-sync';
import { type WorldSeed, prePaintScript } from '@/lib/world-seed';

export function WorldPrePaint({ seed, only }: { seed: WorldSeed; only?: string }) {
  return (
    <>
      <script
        // runs where it stands while the page is parsed — React never runs it again
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: prePaintScript(seed, only) }}
      />
      <WorldSeedSync seed={seed} />
    </>
  );
}
