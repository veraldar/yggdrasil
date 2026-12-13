'use client';

/** /walk — THE TREE WALK (owner 12-13 refinement, verbatim: "there is only a walk if [you] click
 *  walk from bifrost app settings, or if it's the first claim on a trunk."). Two legal triggers,
 *  nothing else:
 *    1. EXPLICIT — the settings entry (settings/page.tsx, tree-walk-link) opens this route.
 *    2. FIRST CLAIM — while this install has no admin claim yet (lib/console's store), the gate
 *       (lib/gate.ts pageGate) routes a fresh visitor here instead of `/`: the walk runs as
 *       first-time setup, and the claim (admin user/password, authenticator) follows at
 *       /claim#t=… after the console minted its link (POST /api/t/claim/mint). The CTA names the
 *       mint until then — never a bare /claim link (12-13: without a live ticket the claim face
 *       has nothing to approve; a dead link reads as breakage — the owner saw the bounce).
 *  No DOOR_KEY auto-forwarding anywhere (the layout BOOT only marks data-door for brand.css's
 *  shared rules — both trunks carry them); localStorage door state gates no page.
 *  The Door renders wrapped in .oz-door-own: a device that walked before still sees it here
 *  (brand.css's data-door=done hide rule + the scoped override, shared source, both trunks). */
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';

const Door = dynamic(() => import('@/components/tree-door').then((m) => m.Door), { ssr: false });

export default function WalkPage() {
  const [claim, setClaim] = useState<'unknown' | 'unclaimed' | 'claimed'>('unknown');
  useEffect(() => {
    fetch('/api/t/state', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => setClaim(d.claimed ? 'claimed' : 'unclaimed'))
      .catch(() => setClaim('unknown'));
  }, []);
  return (
    <div className="oz-door-own">
      {/* owner 12-13 evening: an UNCLAIMED trunk's tree is seen, not clicked — the walk film
          runs only on a claimed trunk (the settings entry). Until the claim exists the door
          is display-only; the first-time-setup block below is the whole interaction. */}
      <Door displayOnly={claim !== 'claimed'} />
      {claim === 'unclaimed' && (
        <div
          className="oz-blk"
          style={{ position: 'fixed', bottom: 'calc(16px + env(safe-area-inset-bottom))', left: 12, right: 12, zIndex: 50 }}
          data-testid="first-claim-cta"
        >
          <h2>first-time setup</h2>
          <p className="dim small">
            Set this trunk&apos;s admin user &amp; password first — the walk comes later.
            An AI agent on the box mints
            the claim link (POST /api/t/claim/mint) — the link opens <code>/claim#t=…</code>, where the
            admin account and the authenticator are set. A link lasts 10 minutes; each new one replaces
            the last.
          </p>
        </div>
      )}
      <Door />
    </div>
  );
}
