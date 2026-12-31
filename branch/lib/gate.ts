/** The device gate (S1 seam), shared: the middleware runs it in front of /api/*, and a route the
 *  middleware must not touch (an upload piece: Next copies a body the middleware sees, and a copy of
 *  a body still streaming in over the trunk's channel broke the route — package 2) runs it itself.
 *  `NextResponse.next()` = pass. */
import { type NextRequest, NextResponse } from 'next/server';
import { adminOk } from '@/lib/admin';
import { branchGate, layerShut } from '@/lib/branch-limits';
import { type Deny, checkAccess } from '@/lib/devices';
import { event as obsEvent } from '@/lib/obs';
import { rateTake } from '@/lib/ratelimit';
import { peerOf, regionOfReq } from '@/lib/region';
import { REAUTH as TRUNK_REAUTH, checkTrunkAccess } from '@/lib/trunk-auth';

/** Pages that carry the owner's data in their HTML (the layer's: app/layer), not the app's shell: no
 *  app code runs there to refresh a token, so only a token good right now opens them. */
const DATA_PAGE = /^\/layer(\/|$)/;

const REAUTH: Record<Deny, 'refresh' | 'pair'> = {
  expired: 'refresh',
  region: 'refresh',
  missing: 'pair',
  invalid: 'pair',
  revoked: 'pair',
  used: 'pair',
  reuse: 'pair',
};

const PAIR_BURST = Number(process.env.BIFROST_PAIR_BURST) || 60;

// the door's tree film — the ONE built-in artifact the gate lets through
// with no device credential (a name, not a prefix; GET/HEAD only, mirrors
// the edge's rule in trunk/src/ap.rs so the phone meets one law at both
// doors). It is the public door's film (its twin serves on
// veraldar.org/onboarding/tree.html) and the app's own door
// (components/tree-door.tsx) loads this address the moment a visitor asks
// "why these names?" — before (or without) any pairing, so the request can
// carry no credential: the gate answered 401 and the film never opened
// (the owner's 11-28 hang). Everything else under /api/artifact stays
// behind the token, and a write is still a stranger.
const DOOR_ARTIFACT_RE = /^\/api\/artifact\/door-tree\.html$/;
const doorArtifactExempt = (req: NextRequest): boolean =>
  (req.method === 'GET' || req.method === 'HEAD') && DOOR_ARTIFACT_RE.test(req.nextUrl.pathname);

// a joining machine holds no device token: these carry their own credential
// (or, for the join itself, none — rate-limited per address in the route)
const JOIN_OPEN: Array<[string, RegExp]> = [
  ['POST', /^\/api\/roots\/join$/],
  ['GET', /^\/api\/roots\/join\/[A-Za-z0-9_-]{8,64}$/],
  ['POST', /^\/api\/roots\/[a-z0-9][a-z0-9-]{0,40}\/tokens$/],
];

const tooMany = (retryAfter: number) =>
  NextResponse.json(
    { error: 'rate limited' },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } }
  );

/**
 * v1 (BIFROST_AUTH=trunk, spec §5.3/§5.5): what the trunk itself serves on this origin — its shell pages
 * and /t/* — and what moved there from this app (/pair, /devices, /join, /api/pair/*, /api/roots/join*).
 * Behind the trunk none of it reaches this app; reached here anyway it is a plain 404 (never app HTML,
 * and never a redirect to /login, which would loop: /login is one of them).
 */
const TRUNK_API = /^\/api\/(pair|roots\/join)(\/|$)/;
const TRUNK_PAGE = /^\/(pair|devices|trunk|join|login|claim|account|add-root|auth|audit|offline|install|t)(\/|$)/;
export const servedByTrunk = (path: string) => TRUNK_API.test(path) || TRUNK_PAGE.test(path);

const notHere = () =>
  new NextResponse('not found\n', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** The bearer or the bifrost_device cookie (the same order in every mode). */
const presented = (req: NextRequest) =>
  req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
  req.cookies.get('bifrost_device')?.value ||
  '';

/**
 * trunk mode, /api/*: a v1 access token (C3) or the box's own console / the admin token (B20/B21:
 * loopback admin stays on the root). 401 is C3's body exactly: {why, reauth: refresh|login}.
 */
async function trunkDeviceGate(req: NextRequest): Promise<NextResponse> {
  const path = req.nextUrl.pathname;
  if (TRUNK_API.test(path)) return notHere();
  if (!req.cookies.get('bifrost_device')?.value && adminOk(req)) return NextResponse.next();
  const region = regionOfReq(req);
  const v = checkTrunkAccess(presented(req), region);
  if (!v.ok) {
    if (v.why !== 'missing') {
      obsEvent('deny', { src: 'app', why: v.why, hint: TRUNK_REAUTH[v.why], device: v.did, region, path: routeClass(path) });
    }
    return NextResponse.json(
      { why: v.why, reauth: TRUNK_REAUTH[v.why] },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const rl = rateTake(`${artifactFileRead(req) ? 'art' : 'dev'}:${v.claims.did}`); // as in devices mode below
  if (!rl.ok) return tooMany(rl.retryAfter);
  // what an admin allowed this branch on each root (the trunk's permissions page)
  return (await branchGate(req, v.claims)) ?? NextResponse.next();
}

/**
 * trunk mode, pages: signed in (or only expired / roamed: the app refreshes on its first call, as in
 * devices mode) → the page; the box's console → the page; anyone else → 302 /login (same origin: the
 * trunk serves it), relative on the wire, so it holds behind the trunk whatever this server's host is.
 */
/** Trunk mode marks every page it lets through: `bifrost_mode=trunk`, a plain (script-readable) cookie
 *  carrying no secret. lib/pinned.ts reads it before the page's first request: behind a trunk the
 *  root's key comes from the directory (/t/me/roots, one round trip), and until it is known the
 *  page's /api and /rtc wait — nothing of the box's data goes to the trunk's TLS at boot (P11). The
 *  pages are static (built without BIFROST_AUTH), so the mode cannot ride the HTML itself. */
export const TRUNK_MODE_COOKIE = 'bifrost_mode';
function trunkPage(): NextResponse {
  const res = NextResponse.next();
  res.cookies.set(TRUNK_MODE_COOKIE, 'trunk', { path: '/', sameSite: 'strict', maxAge: 86_400 });
  return res;
}

async function trunkPageGate(req: NextRequest): Promise<NextResponse> {
  if (servedByTrunk(req.nextUrl.pathname)) return notHere();
  const cookie = req.cookies.get('bifrost_device')?.value || '';
  if (!cookie && adminOk(req)) return trunkPage();
  const v = checkTrunkAccess(presented(req), regionOfReq(req));
  const refresh = !v.ok && TRUNK_REAUTH[v.why] === 'refresh';
  const path = req.nextUrl.pathname;
  if (v.ok && DATA_PAGE.test(path) && layerShut(v.claims)) {
    return new NextResponse('This page shows every root: this branch does not see them all.\n', {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (v.ok || (refresh && !DATA_PAGE.test(path))) return trunkPage();
  // Next's middleware adapter takes an absolute URL only, and relativizes one on the request's own host
  // (server.mjs keeps that host `localhost`): the browser gets `Location: /login`
  const login = new URL('/login', req.url);
  // a data page whose token only needs a refresh: the login page does that and comes back
  if (refresh) login.searchParams.set('next', path);
  return NextResponse.redirect(login, { status: 302, headers: { 'Cache-Control': 'no-store', Vary: 'Cookie' } });
}

/**
 * A write (anything but GET / HEAD / OPTIONS) sent by a page of ANOTHER site (R1227-1). A browser on the
 * box or on a tailnet device sends such a POST for any website it has open, with no preflight for a
 * text/plain body — and in tailnet mode nothing else asks who it is: it landed in MAIN as the owner's
 * own words. Refused in every mode, before any credential is read (the box's console holds none either).
 *   Sec-Fetch-Site: the browser's own word, no page can set it: same-origin (the app) and none (the
 *     user, no page) pass; cross-site and same-site (another port or subdomain) do not.
 *   No Sec-Fetch-Site (plain-http LAN address, an old browser): the Origin must be the host asked for.
 *     The proxies in front (tailscale serve, the trunk) keep it in Host or X-Forwarded-Host.
 *   Neither header: not a browser (a terminal, a script, a joining root, the pinned channel) → passes.
 * Reads pass: without a CORS header, which no /api answer has, the other page cannot see the reply.
 */
function fromOtherSite(req: NextRequest): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return false;
  const site = req.headers.get('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.headers.get('origin');
  if (!origin) return false;
  // 'null' (a sealed frame, a file) is no site of ours
  const from = URL.canParse(origin) ? new URL(origin).host : '';
  const asked = [req.headers.get('host'), req.headers.get('x-forwarded-host')];
  return !from || !asked.some((h) => h?.trim().toLowerCase() === from);
}

export async function deviceGate(req: NextRequest): Promise<NextResponse> {
  if (fromOtherSite(req)) {
    obsEvent('deny', {
      src: 'app',
      why: 'origin',
      region: regionOfReq(req),
      path: routeClass(req.nextUrl.pathname),
      site: req.headers.get('sec-fetch-site') || '',
    });
    return NextResponse.json(
      { error: 'refused: this request came from another site', why: 'origin' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  if (process.env.BIFROST_AUTH === 'trunk') return trunkDeviceGate(req);
  if (process.env.BIFROST_AUTH !== 'devices') {
    return NextResponse.next();
  }

  const path = req.nextUrl.pathname;
  if (path.startsWith('/api/pair')) {
    const rl = rateTake(`peer:${peerOf(req) || 'unknown'}`, PAIR_BURST, 1);
    return rl.ok ? NextResponse.next() : tooMany(rl.retryAfter);
  }

  if (JOIN_OPEN.some(([m, re]) => req.method === m && re.test(path)) || doorArtifactExempt(req)) {
    const rl = rateTake(`join-peer:${peerOf(req) || 'unknown'}`, PAIR_BURST, 1);
    return rl.ok ? NextResponse.next() : tooMany(rl.retryAfter);
  }

  // the box's own console (loopback behind server.mjs) or the admin token
  // presents no device credential and needs none — the /api/pair rule. It
  // does grant something: the brain is open on loopback, but to it a local
  // caller is an agent, while the app's routes call it with the door header
  // (lib/oc), so a program on this computer that comes this way reads what an
  // incognito root shows the phone alone. The routes that change permissions
  // or artifacts ask for a device all the same (lib/roots-route gate).
  if (!req.cookies.get('bifrost_device')?.value && adminOk(req)) {
    return NextResponse.next();
  }

  const raw =
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    req.cookies.get('bifrost_device')?.value ||
    '';
  const region = regionOfReq(req);
  const gate = await checkAccess(raw, region);
  if (!gate.ok) {
    // the meter: a refusal and the hint it sends back. A bare missing token is a stranger (not an
    // event) — unless it is a page load: that is a link tapped open whose cookie did not ride, the
    // owner's 11-26 case, which the proxy's log shows only as "missing" with no address or cause.
    const nav = isNavigation(req);
    if (gate.why !== 'missing' || nav) {
      obsEvent('deny', {
        src: 'app',
        why: gate.why,
        hint: REAUTH[gate.why],
        device: gate.device,
        region,
        path: routeClass(path),
        nav,
        // what the browser says it is doing (names only, never values of credentials)
        site: req.headers.get('sec-fetch-site') || '',
        dest: req.headers.get('sec-fetch-dest') || '',
        sw: req.headers.has('x-bifrost-dest'),
      });
    }
    // a link tapped open (an artifact in a new tab) is a page load: it carries no Authorization, only
    // the cookie — which SameSite=Strict withholds on a link followed from another site, and which
    // outlives its token. A JSON 401 there is a dead end (owner 11-26); /pair asks the box again from
    // inside the site (the refresh cookie rides) and loads this address again — as for a page.
    if (nav) return toPair(req);
    return NextResponse.json(
      { error: 'device token required', why: gate.why, reauth: REAUTH[gate.why] },
      { status: 401 }
    );
  }
  const rl = rateTake(`${artifactFileRead(req) ? 'art' : 'dev'}:${gate.device.id}`);
  return rl.ok ? NextResponse.next() : tooMany(rl.retryAfter);
}

/** A file of an artifact (a frame, a picture a document names) draws from its own bucket. One html
 *  page can name 150 pictures and the chat may show it several times: on 12-08 12:13 those reads
 *  spent the device's one bucket in seconds, and the voice token, the speech, the transcript and the
 *  diag answered 429 for a minute ("voice connect failed: no voice token"). The list (/api/artifact)
 *  stays with the app's own calls. */
const ARTIFACT_FILE_RE = /^\/api\/artifact\/[^/]/;
function artifactFileRead(req: NextRequest): boolean {
  return (
    (req.method === 'GET' || req.method === 'HEAD') && ARTIFACT_FILE_RE.test(req.nextUrl.pathname)
  );
}

/** A path's class for the meter: a fixed name, never ids or a query (trunk meter.rs route_class). */
export function routeClass(p: string): string {
  const seg = p.split(/[?#]/)[0].split('/').filter(Boolean);
  if (seg[0] !== 'api') return 'page';
  if (seg[1] === 'session')
    return seg.length === 2
      ? 'api.session'
      : seg[3] === 'messages'
        ? 'api.session.messages'
        : 'api.session.one';
  return seg[1] ? `api.${seg[1].replace(/[^a-z0-9-]/gi, '').slice(0, 24)}` : 'api';
}

/** a browser loading this address as a page (address bar, a tapped link, a new tab) — never a script's fetch
 *  (a default Accept of any type, and it reads the 401 line) nor a frame (an inline preview: the page around it asks).
 *  Sec-Fetch-* is sent only to https or localhost (a plain-http LAN box gets none) and Chromium blanks the
 *  destination on a load a service worker took over: then the page's own Accept (`text/html,…`) tells — the
 *  rule the artifact route uses for its doc/frame split. */
function isNavigation(req: NextRequest): boolean {
  if (req.method !== 'GET') return false;
  const dest = req.headers.get('sec-fetch-dest');
  if (dest === 'document' || req.headers.get('sec-fetch-mode') === 'navigate') return true;
  return (!dest || dest === 'empty') && (req.headers.get('accept') || '').startsWith('text/html');
}

/** the /pair page, in place of the address asked for (nothing of it is sent) */
function toPair(req: NextRequest): NextResponse {
  const pair = req.nextUrl.clone();
  pair.pathname = '/pair';
  pair.search = '?unpaired=1';
  return NextResponse.rewrite(pair, { headers: { 'Cache-Control': 'no-store', Vary: 'Cookie' } });
}

/**
 * The same question for a PAGE (the owner, 11-21: an unpaired phone must never get a glimpse of the app).
 * In devices mode a visitor who is neither a paired device nor the box's console is served the /pair
 * page IN PLACE of the page it asked for: not one byte of the app's HTML is sent. Until now every page
 * was served to anyone and the app found out on its first /api call, a moment after it had drawn itself.
 * In place (a rewrite), not a redirect: a redirect from here must name the full address, and behind the
 * trunk this server does not know its public name. /pair then writes its own address into the bar.
 *   paired (token good)            → the page
 *   paired, token expired/region   → the page: the app refreshes on its first call, as before
 *                                    (the access COOKIE lives as long as the refresh token: lib/pairing.ts)
 *                                    — but never a DATA_PAGE: that one goes to /pair, which refreshes
 *   the box's console, admin token → the page
 *   anyone else                    → the /pair page, at the address they asked for
 * A paired phone can land there too: its cookie is withheld on a link followed from another site
 * (SameSite=Strict). /pair asks the box again from inside the site, where the cookie rides, and loads
 * the address again.
 * Not gated: /pair itself (here), /_next, files with an ending (middleware.ts matcher), /api (deviceGate).
 * Trunk mode (v1): trunkPageGate above.
 */
export async function pageGate(req: NextRequest): Promise<NextResponse> {
  if (process.env.BIFROST_AUTH === 'trunk') return trunkPageGate(req);
  if (process.env.BIFROST_AUTH !== 'devices') return NextResponse.next();
  // /pair itself is where an unpaired visitor lands: never gated (the matcher used to leave it out;
  // it reaches here since trunk mode answers it 404)
  const p = req.nextUrl.pathname;
  if (p === '/pair' || p.startsWith('/pair/')) return NextResponse.next();
  const cookie = req.cookies.get('bifrost_device')?.value || '';
  if (!cookie && adminOk(req)) return NextResponse.next();
  const raw = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || cookie;
  const gate = await checkAccess(raw, regionOfReq(req));
  if (gate.ok || (REAUTH[gate.why] === 'refresh' && !DATA_PAGE.test(p))) return NextResponse.next();
  // /pair asks the box again from inside the site: a paired device refreshes there and comes back
  return toPair(req);
}

/** true when the gate lets the request through */
export function passed(r: NextResponse): boolean {
  return r.headers.get('x-middleware-next') === '1';
}
