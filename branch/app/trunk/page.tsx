/** /trunk — the tree walk, on its own address. The roots sheet's trunk key opens it (lib/auth-mode.ts
 *  trunkHref: always same-origin /trunk, owner 12-12); without this route /trunk fell into the [home]
 *  catch-all and bounced walked devices back to /roots (owner 12-13). A device that already walked
 *  replays safely: finishing the walk re-posts /api/onboard {step:'main'}, which reuses THE MAIN
 *  session (app/api/onboard/route.ts: created once, reused after).
 *
 *  The walk is wrapped in .oz-door-own: the layout's BOOT script marks walked devices
 *  data-door='done' before paint, and brand.css hides .oz-first:not(.open) then — right for the home
 *  screen, but here it blanked the page for exactly the devices the route serves (owner 12-13: an
 *  empty /trunk, only the pin pill). The scoped override shows the walk again on /trunk.
 *
 *  Shared frontend source (12-13): the trunk's shell look (tokens, brand finish, Commit Mono) lives
 *  in frontend/trunk/ — one source for both installs (ljoolq embeds it, ap serves committed copies
 *  at /t/s/). The links below make the shared-source consumption visible and proof-ready: React
 *  hoists the <link>s; the app's bundled globals carry identical bytes, so rendering is unchanged.
 *  tokens + brand only — shell.css's `main{max-width:480px}` would break the fullscreen walk, and
 *  shell.js is the trunk shell's script (the app never runs it). */
import { Door } from '@/components/tree-door';

export default function TrunkPage() {
  return (
    <>
      <link rel="stylesheet" href="/t/s/tokens.css" />
      <link rel="stylesheet" href="/t/s/brand.css" />
      <div className="oz-door-own">
        <Door />
      </div>
    </>
  );
}
