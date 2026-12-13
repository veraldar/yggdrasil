/** /trunk — the tree walk, on its own address. The roots sheet's trunk key opens it (lib/auth-mode.ts
 *  trunkHref: always same-origin /trunk, owner 12-12); without this route /trunk fell into the [home]
 *  catch-all and bounced walked devices back to /roots (owner 12-13). A device that already walked
 *  replays safely: finishing the walk re-posts /api/onboard {step:'main'}, which reuses THE MAIN
 *  session (app/api/onboard/route.ts: created once, reused after). */
import { Door } from '@/components/tree-door';

export default function TrunkPage() {
  return <Door />;
}
