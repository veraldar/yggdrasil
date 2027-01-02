'use client';

/** The last block of a root's settings page (rev 3.1, P5): heading MAIN, then MAIN's own session settings — name (read-only), role (locked),
 *  runs on (the harness alone), think, steps, notifications; no session / delete block. MAIN's model is picked in the page's `models` block,
 *  and MAIN never falls back, so neither has a section here.
 *  The body is the one component (components/app/session-settings.tsx) the session settings page also uses. `slug` is `main` on the home root,
 *  and MAIN's proxy `main-<root>` for another root: that block reads that root's roles, engines and models and passes its writes on to it.
 *  `/session/main(-<root>)/settings` redirects to the page's `#main`: the block scrolls itself into view when the page was opened there. */
import { SessionSettings } from '@/components/app/session-settings';
import { useHashHold } from '@/lib/use-hash-hold';

export function MainBlock({
  slug,
  root,
  name = root,
  gone = false,
}: {
  slug: string;
  root: string;
  name?: string;
  gone?: boolean;
}) {
  useHashHold('main');
  return (
    <div
      id="main"
      data-testid="main-block"
      data-main-slug={slug}
      className={gone ? 'oz-gone' : ''}
      style={{ scrollMarginTop: 8 }}
    >
      <section className="oz-blk" data-testid="main-heading-block">
        <h2>MAIN</h2>
        <p className="note">the coordinator&apos;s own session settings</p>
      </section>
      <SessionSettings slug={slug} root={root} rootName={name} embedded />
    </div>
  );
}
