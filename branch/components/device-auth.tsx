'use client';

/**
 * S1 client half: a same-origin /api call answering 401 with a `reauth` hint
 * gets ONE single-flight refresh (/api/pair/refresh, the path-scoped refresh
 * cookie rides it) and a retry — whichever hint the 401 carries. A refused refresh
 * means this device is no longer paired → /pair. Mounted once in the layout; inert in tailnet mode,
 * where the middleware never answers 401.
 *
 * v1 (BIFROST_AUTH=trunk, contract C3): a 401 from any v1 verifier (the trunk, this root's app or its
 * bridge) is exactly `{why, reauth: "refresh"|"login"}` — every v0.9 one carries an `error` field too,
 * which is how the two are told apart (the same build serves both modes). `refresh` → one single-flight
 * POST /t/auth/refresh (the trunk, same origin; its refresh cookie is scoped to /t/auth) and a retry;
 * `login`, or a refused refresh → /login (the trunk's sign-in page).
 */
import { useEffect } from 'react';

let inflight: Promise<boolean> | null = null;

/** One refresh per page — and across surfaces (a second tab, the SW, the PWA
 * window) the POSTs serialize on the origin's Web Lock, so rotations land in
 * server order: the last Set-Cookie a browser applies is then always the
 * newest hash. That is the invariant the registry's theft guard leans on —
 * keyed-per-endpoint inflights let four surfaces rotate at once (seen live:
 * four rotations in 1.8 s, 12-12), the browser applies their responses out of
 * order, and the loser cookie reads as a replayed token 15 minutes later →
 * the device is revoked as theft. No Web Locks (old iOS): one per page still,
 * the server's rotate grace absorbs the rest.
 */
type Locks = { request: (name: string, cb: () => Promise<boolean>) => Promise<boolean> };

function refreshOnce(orig: typeof fetch, url: string): Promise<boolean> {
  inflight ??= (async (): Promise<boolean> => {
    // cast through unknown: lib.dom's own LockManager would intersect into the way
    const locks = (navigator as unknown as { locks?: Locks }).locks;
    try {
      return locks
        ? await locks.request(url, async () => orig(url, { method: 'POST' }).then((r) => r.ok))
        : await orig(url, { method: 'POST' }).then((r) => r.ok);
    } catch {
      return false;
    } finally {
      setTimeout(() => (inflight = null), 0);
    }
  })();
  return inflight;
}

/** A v1 (C3) 401 body: {why, reauth} and nothing else. */
const isV1 = (hint: unknown): hint is { why: string; reauth: 'refresh' | 'login' } =>
  !!hint &&
  typeof hint === 'object' &&
  !('error' in hint) &&
  typeof (hint as { why?: unknown }).why === 'string' &&
  ((hint as { reauth?: unknown }).reauth === 'refresh' || (hint as { reauth?: unknown }).reauth === 'login');

export function DeviceAuth() {
  useEffect(() => {
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await orig(input, init);
      if (res.status !== 401) return res;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const u = new URL(url, location.href);
      if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return res;
      // /pair is mid-handshake: its own claim decides, a refresh here can only race it. The same
      // when the /pair page is shown in place of another page (the page gate, lib/gate.ts): the
      // address is not /pair then, the page says so itself (app/pair/page.tsx). /walk is the tree
      // walk (owner 12-13: settings entry or first-claim setup) — its own page decides; a
      // redirect here would bounce the walk's first-claim setup to the pair face.
      if (u.pathname.startsWith('/api/pair') || u.pathname.startsWith('/api/t/')) return res;
      // the walk decides its own fate (owner 12-13: settings entry or first-claim setup): its
      // wrapper (.oz-door-own) is present under /walk AND under the gate's first-claim rewrite of
      // / — which keeps the address bar at '/', so the URL cannot carry the signal. The DOM can.
      // the onboarding faces decide their own fate (owner 12-13: the claim link is opened on any
      // browser): the shell's own boot calls (/api/diag, /api/build, /api/onboard) answer 401
      // behind an unpaired device, and a redirect here would bounce /claim#t=… — the ticket never
      // seen — and /login to the pair face. Their /api/t/* 401s are already skipped above.
      if (
        location.pathname.startsWith('/pair') ||
        location.pathname.startsWith('/walk') ||
        location.pathname.startsWith('/claim') ||
        location.pathname.startsWith('/login')
      ) {
        return res;
      }
      if (document.querySelector('.oz-door-own')) return res;
      if (document.documentElement.dataset.pairPage) return res;
      const hint = await res
        .clone()
        .json()
        .catch(() => null);
      if (isV1(hint)) {
        if (hint.reauth === 'refresh' && (await refreshOnce(orig, '/t/auth/refresh'))) return orig(input, init);
        location.assign('/login');
        return res;
      }
      // one refresh for ANY hint, "pair" included: an access token that ran out and was then cleaned out
      // of the registry (lib/devices.ts prune) is answered "pair", not "refresh", though the device is
      // paired and its refresh credential is good. Only a refused refresh means it is not paired.
      if (hint?.reauth && (await refreshOnce(orig, '/api/pair/refresh'))) return orig(input, init);
      if (hint?.reauth) location.assign('/pair?unpaired=1');
      return res;
    };
    return () => {
      window.fetch = orig;
    };
  }, []);
  return null;
}
