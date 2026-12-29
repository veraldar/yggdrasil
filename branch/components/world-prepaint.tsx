/** A computer's world from the first paint (lib/world-seed.ts): the inline script paints it before
 *  the browser does on a page load; WorldSeedSync hands the same word to the page's hooks
 *  (lib/worlds.ts) on a load and on an in-app navigation alike. A server component: the seed
 *  comes from the segment layout (lib/root-world.ts).
 *
 *  FIRST PAINT WAITS FOR THE WORLD (R1228-16). The scripts that name the world stand inside <body>,
 *  and <body> has a background: a page whose HTML came in two pieces (a slow line, a busy machine)
 *  was painted empty in between — in no world, or in home's on another computer's page. So the head
 *  says what to wait for: `<link rel="expect" blocking="render">` holds the browser's first frame
 *  until the element with that id is parsed (or the document ends, so a page can never stay blank
 *  for it). Nothing is shown later than before: all the content stands after these scripts.
 *  A browser without rel=expect (Safari, Firefox) ignores the link and paints as it always did. */
import { WorldSeedSync } from '@/components/world-seed-sync';
import { type WorldSeed, prePaintScript } from '@/lib/world-seed';

const APP_MARK = 'oz-app-world';
const ROOT_MARK = 'oz-root-world';

/** every page: next-themes' script has run. The link is in app/layout.tsx's head, this mark right
 *  after next-themes' script (ThemeProvider writes it before its children). */
export function AppWorldExpect() {
  return <link rel="expect" href={`#${APP_MARK}`} blocking="render" />;
}
export function AppWorldMark() {
  return <template id={APP_MARK} />;
}

export function WorldPrePaint({ seed, only }: { seed: WorldSeed; only?: string }) {
  return (
    <>
      {/* React lifts it into the head */}
      <link rel="expect" href={`#${ROOT_MARK}`} blocking="render" />
      <script
        // runs where it stands while the page is parsed — React never runs it again
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: prePaintScript(seed, only) }}
      />
      {/* the mark stands AFTER the script: on the script itself it let the frame go when the tag was
          parsed, and a script can still be waiting then (for the stylesheet) — one frame, 1 load in 30 */}
      <template id={ROOT_MARK} />
      <WorldSeedSync seed={seed} />
    </>
  );
}
