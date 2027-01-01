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
import { HOME_DOOR, isHomeHint, proveHome } from '@/lib/home-proof';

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
  ((hint as { reauth?: unknown }).reauth === 'refresh' ||
    (hint as { reauth?: unknown }).reauth === 'login');

/** this page came through a v1 trunk's door (lib/gate.ts TRUNK_MODE_COOKIE): its refresh is the trunk's
 *  /t/auth/refresh and its way back is /login — the v0.9 /api/pair/refresh does not exist there */
const trunkPage = () => {
  try {
    return /(?:^|;\s*)bifrost_mode=trunk(?:;|$)/.test(document.cookie);
  } catch {
    return false;
  }
};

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
      // address is not /pair then, the page says so itself (app/pair/page.tsx).
      if (u.pathname.startsWith('/api/pair') || location.pathname.startsWith('/pair')) return res;
      if (document.documentElement.dataset.pairPage) return res;
      const hint = await res
        .clone()
        .json()
        .catch(() => null);
      // home's own list (lib/home-proof.ts): show this browser's key and ask again; a device home does
      // not know waits on the door page for the owner's yes, then comes back here
      if (isHomeHint(hint)) {
        if (await proveHome(orig)) return orig(input, init);
        location.assign(
          `${HOME_DOOR}?next=${encodeURIComponent(location.pathname + location.search)}`
        );
        return res;
      }
      if (isV1(hint) || (trunkPage() && hint?.reauth)) {
        if (hint.reauth === 'refresh' && (await refreshOnce(orig, '/t/auth/refresh')))
          return orig(input, init);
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
