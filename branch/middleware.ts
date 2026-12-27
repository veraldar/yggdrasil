/**
 * S1 seam (v0.9 no-tailscale): the ONE middleware in front of /api/*.
 *
 * Modes (BIFROST_AUTH):
 *   tailnet (default today) → no device tokens
 *     required; the tailnet is the gate. Only a write from another site's page
 *     is refused (below).
 *   devices → every /api/* request requires a live, unexpired access token
 *     issued in the request's network region (Authorization: Bearer … or the
 *     bifrost_device cookie), rate-limited per device — except the box's own
 *     console (loopback behind server.mjs) and the admin token. /api/pair/* mints and
 *     rotates credentials and authenticates inside each route (fail-closed);
 *     here it only gets the per-peer brute-force guard. So do the three join
 *     endpoints a NEW machine calls (docs/spec-join.md) — join, poll with its
 *     join secret, refill with its root secret: exact method + path shapes
 *     only, everything else under /api/roots needs a device.
 *
 * 401 bodies say what the client must do next (`reauth`): `refresh` (expired
 * or region changed — present the refresh credential) or `pair` (scan again).
 * Every mode, tailnet too (R1227-1): a write a browser sends from another site's page is a 403
 * {why: origin} before anything else — lib/gate.ts fromOtherSite. Reads are not touched.
 *
 * Revocation and the kill-switch land on the next call: devices.ts re-reads
 * the registry per request (no cache).
 *
 * Pages too (11-21): in devices mode a visitor who is not paired is served the /pair page in place of
 * any page of the app — lib/gate.ts pageGate. Tailnet mode: untouched.
 *
 *   trunk (v1, spec §5.3) → every /api/* request needs a v1 access token (PASETO v4.public signed by
 *     the trunk, checked against the bridge's trunk-state.json: lib/trunk-auth.ts, contract C3) from
 *     the bifrost_device cookie or Bearer, or comes from the box's own console / the admin token.
 *     401 {why, reauth: refresh|login}; a page without a token → 302 /login (the trunk serves it).
 *     What moved to the trunk (/pair, /devices, /join, /api/pair/*, /api/roots/join*) answers 404.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { deviceGate, pageGate } from '@/lib/gate';
import { rootIdOfName } from '@/lib/roots';

export const config = {
  matcher: [
    // every /api route but an upload piece (it runs the same gate itself: lib/gate.ts)
    '/api/((?!file/upload/[^/]+$).*)',
    // every PAGE but Next's own files and anything with a file ending (icons, the manifest, sw.js):
    // lib/gate.ts pageGate (devices mode passes /pair, where an unpaired visitor lands; trunk mode
    // answers it 404 — it moved to the trunk)
    '/((?!api/|_next/|.*\\.[A-Za-z0-9]+$).*)',
  ],
  // devices.ts uses node:crypto + fs — the registry check needs the node runtime
  runtime: 'nodejs',
};

export async function middleware(req: NextRequest) {
  const res = req.nextUrl.pathname.startsWith('/api/')
    ? await deviceGate(req)
    : await pageGate(req);
  if (req.body && goesOn(res)) await bodyIn(req);
  return res.headers.has('x-middleware-next') ? byRootName(req, res) : res;
}

/** /roots/<name>/… where the name is a root's display name, not its id (thor-2 is named "thor"):
 *  the page of that root, the address left as typed (lib/roots.ts rootIdOfName). Pages only. */
function byRootName(req: NextRequest, res: NextResponse): NextResponse {
  const m = /^\/roots\/([^/]+)(\/.*)?$/.exec(req.nextUrl.pathname);
  if (!m) return res;
  let seg = m[1];
  try {
    seg = decodeURIComponent(seg);
  } catch {
    return res;
  }
  const id = rootIdOfName(seg);
  if (!id) return res;
  const url = req.nextUrl.clone();
  url.pathname = `/roots/${encodeURIComponent(id)}${m[2] || ''}`;
  const out = NextResponse.rewrite(url);
  res.headers.forEach((v, k) => {
    if (k.startsWith('x-middleware-')) return;
    if (k === 'set-cookie') out.headers.append(k, v);
    else out.headers.set(k, v);
  });
  return out;
}

/** the request goes on to a route (it is not answered here) */
function goesOn(res: Response): boolean {
  return res.headers.has('x-middleware-next') || res.headers.has('x-middleware-rewrite');
}

/** Next 15 runs this middleware on a COPY of the request body, and swaps that copy in for the
 *  route only once the original body has ended — without waiting for it (next-server.js
 *  runMiddleware: `finally { requestData.body.finalize() }`, no await; Next 16 awaits it). The
 *  device gate awaits the registry on disk, and meanwhile the copy reads whatever body has come in.
 *  A body still coming in when we returned (the trunk's bridge relays a pinned-channel body in
 *  pieces) then reached its route half-read: "Response body object should not be disturbed or
 *  locked", a 500 and the body lost (12-04 14:35:50Z, the phone's POST /api/diag). Reading our copy
 *  to its end means the original has ended too, so the swap is done before the route reads. A
 *  client that goes away mid-body ends the wait (req.signal). Upload pieces never come here
 *  (config.matcher); a copy stops at Next's 10 MB, so a bigger body would still race. */
function bodyIn(req: NextRequest): Promise<void> {
  return new Promise((resolve) => {
    if (req.signal.aborted) return resolve();
    req.signal.addEventListener('abort', () => resolve(), { once: true });
    req.arrayBuffer().then(
      () => resolve(),
      () => resolve()
    );
  });
}
