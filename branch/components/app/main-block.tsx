'use client';

/** The last block of a root's settings page (rev 3.1, P5): heading MAIN, then MAIN's own session settings exactly as /session/main/settings drew
 *  them — name (read-only), role (locked), runs on, if it runs out, what changes, model, think, steps, notifications; no session / delete block.
 *  The body is the one component (components/app/session-settings.tsx) the session settings page also uses. `slug` is `main` on the home root,
 *  and MAIN's proxy `main-<root>` for another root: that block reads that root's roles, engines and models and passes its writes on to it.
 *  `/session/main(-<root>)/settings` redirects to the page's `#main`: the block scrolls itself into view when the page was opened there. */
import { useEffect } from 'react';
import { SessionSettings } from '@/components/app/session-settings';

export function MainBlock({ slug, gone = false }: { slug: string; gone?: boolean }) {
  useEffect(() => {
    if (location.hash !== '#main') return;
    // what sits above the block (skins, the host's state) lands after the first paint and moves it: keep it in view until the owner scrolls
    let held = true;
    const stop = () => {
      held = false;
    };
    const go = () => {
      if (held && location.hash === '#main')
        document.getElementById('main')?.scrollIntoView({ block: 'start' });
    };
    window.addEventListener('wheel', stop, { passive: true });
    window.addEventListener('touchstart', stop, { passive: true });
    go();
    const t = setInterval(go, 250);
    const end = setTimeout(() => clearInterval(t), 4000);
    return () => {
      clearInterval(t);
      clearTimeout(end);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
    };
  }, []);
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
      <SessionSettings slug={slug} embedded />
    </div>
  );
}
