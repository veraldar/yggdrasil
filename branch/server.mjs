/**
 * v0.9 no-tailscale serve: `node server.mjs` instead of `next start`.
 *
 * Which entry runs when:
 *   BIFROST_AUTH=devices (pairing) → `node server.mjs` — REQUIRED (below). The
 *     installer's bifrost-app.service runs exactly this.
 *   BIFROST_AUTH=tailnet → `next start` (npm start) as before, behind
 *     `tailscale serve`; server.mjs works there too.
 * Both serve the same `next build` output. Under any entry but this one,
 * lib/region.ts reads NO peer (BIFROST_PEER_STAMP below is unset): a
 * client-sent x-bifrost-peer is never believed, so devices mode misserved by
 * `next start` fails closed (region "unknown", no console) instead of open.
 *
 * The ONE place the peer address is known. Plain `next start` keeps a
 * client-sent X-Forwarded-For (base-server `??=`), so a LAN client could claim
 * to be loopback (= the box console = pairing admin) or fake its network
 * region. Here every request gets `x-bifrost-peer` from the socket, and any
 * client-sent copy is deleted first. Behind a reverse proxy YOU run, set
 * BIFROST_TRUST_PROXY=1 to take the first X-Forwarded-For hop instead.
 *
 * Env: PORT (8095), HOST (0.0.0.0), BIFROST_TRUST_PROXY.
 */
import next from 'next';
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

// A release ships Next's standalone output (scripts/release.sh): no next.config.ts and no webpack next to
// this file. The build's resolved config is in .next/required-server-files.json — hand it to Next the way
// its own standalone server.js does, so loading the config needs nothing the release leaves out.
const serverFiles = path.join(process.cwd(), '.next', 'required-server-files.json');
if (!existsSync(path.join(process.cwd(), 'next.config.ts')) && existsSync(serverFiles)) {
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG ??= JSON.stringify(
    JSON.parse(readFileSync(serverFiles, 'utf8')).config
  );
}

const port = Number(process.env.PORT || 8095);
const hostname = process.env.HOST || '0.0.0.0';
// What we tell NEXT the server's hostname is. This must stay `localhost` whatever we bind:
// Next's middleware sandbox normalizes every request URL's loopback host to `localhost`
// (web/next-url.js REGEX_LOCALHOST_HOSTNAME), and a middleware rewrite carrying a different
// host than the request's internal URL (next-server runMiddleware: initProtocol + fetchHostname)
// is taken for an EXTERNAL rewrite and proxied — over TLS, at a plain-HTTP listener, i.e. the
// live 11-21 failure: "Failed to proxy https://localhost:4502/pair … EPROTO wrong version
// number", 500 on every gated page behind the trunk. Same hostname on both sides makes the
// rewrite relativize to an internal one (resolve-routes getRelativeURL) — never a proxy hop.
const nextHostname = hostname === '127.0.0.1' ? 'localhost' : hostname;
const trustProxy = process.env.BIFROST_TRUST_PROXY === '1';

// in-process marker (never from the env file): x-bifrost-peer is ours to read
process.env.BIFROST_PEER_STAMP = 'server.mjs';

const app = next({ dev: false, hostname: nextHostname, port });
const handle = app.getRequestHandler();
await app.prepare();

// Previous-release static chunk continuity (owner 12-10 07:57 white screen): after a deploy swaps
// `current → releases/<new>`, a phone holding 20+ Chrome tabs or restoring a page from history/cache
// can still request a previous release's content-hashed `/_next/static/chunks/...` or `.css`. Next
// answers 404 → ChunkLoadError during hydration before React effects run → Next's white-screen error
// boundary. Because `/_next/static/*` assets are immutable content-hashed build outputs, serving a
// missing hash from recent sibling releases lets the tab boot cleanly and hand off to FreshReload.
const STATIC_PREFIX = '/_next/static/';
const STATIC_MIME = {
  '.js': 'application/javascript; charset=UTF-8',
  '.mjs': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.map': 'application/json; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};
const OWN_STATIC_DIR = path.resolve(process.cwd(), '.next', 'static');
const FALLBACK_STATIC_DIRS = (() => {
  const dirs = [];
  if (process.env.BIFROST_STATIC_FALLBACK_DIRS) {
    for (const raw of process.env.BIFROST_STATIC_FALLBACK_DIRS.split(':')) {
      const p = raw.trim();
      if (!p) continue;
      const resolved = path.resolve(p);
      if (existsSync(resolved)) dirs.push({ id: path.basename(path.dirname(path.dirname(resolved))) || 'fallback', dir: resolved });
    }
    return dirs;
  }
  try {
    const realCwd = realpathSync(process.cwd());
    const relDir = path.dirname(realCwd);
    const releasesDir = path.dirname(relDir);
    if (path.basename(realCwd) === 'app' && path.basename(releasesDir) === 'releases') {
      const ownRel = path.basename(relDir);
      const entries = readdirSync(releasesDir)
        .filter((name) => name !== ownRel && !name.startsWith('.'))
        .sort()
        .reverse();
      for (const name of entries) {
        if (dirs.length >= 12) break;
        const candidate = path.resolve(releasesDir, name, 'app', '.next', 'static');
        if (existsSync(candidate)) dirs.push({ id: name, dir: candidate });
      }
    }
  } catch {
    /* non-release layout (dev/test): no sibling releases */
  }
  return dirs;
})();

function safeStaticFile(baseDir, relPath) {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) return null;
  const full = path.resolve(baseDir, relPath);
  if (!full.startsWith(baseDir + path.sep)) return null;
  try {
    const st = statSync(full);
    return st.isFile() ? { full, size: st.size } : null;
  } catch {
    return null;
  }
}

function tryStaticFallback(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (!FALLBACK_STATIC_DIRS.length) return false;
  const rawUrl = req.url || '';
  const q = rawUrl.indexOf('?');
  const rawPath = q === -1 ? rawUrl : rawUrl.slice(0, q);
  if (!rawPath.startsWith(STATIC_PREFIX)) return false;
  let rel;
  try {
    rel = decodeURIComponent(rawPath.slice(STATIC_PREFIX.length));
  } catch {
    return false;
  }
  // If the current release has this asset, let Next.js serve it directly.
  if (safeStaticFile(OWN_STATIC_DIR, rel)) return false;
  for (const { id, dir } of FALLBACK_STATIC_DIRS) {
    const hit = safeStaticFile(dir, rel);
    if (!hit) continue;
    const ext = path.extname(hit.full).toLowerCase();
    const ct = STATIC_MIME[ext] || 'application/octet-stream';
    console.log(`[static-fallback] ${rawPath} ← ${id}`);
    res.writeHead(200, {
      'Content-Type': ct,
      'Content-Length': String(hit.size),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Bifrost-Static-Fallback': id,
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(hit.full).pipe(res);
    return true;
  }
  return false;
}

// Prerendered Next.js pages (/, /roots, /artifacts, /settings, …) default to
// `Cache-Control: s-maxage=31536000` with no `no-store`. Mobile Chrome can restore cached HTML from
// an older release referencing chunks that have since changed, triggering a ChunkLoadError white
// screen. Force `no-store` on all HTML and RSC page responses while leaving immutable static assets
// and /api/* responses untouched.
const NO_STORE_PAGE = 'private, no-cache, no-store, max-age=0, must-revalidate';
function enforceNoStorePages(req, res) {
  const url = req.url || '';
  if (
    url.startsWith('/_next/static/') ||
    url.startsWith('/api/') ||
    url.startsWith('/shelf/') ||
    url.startsWith('/onboarding/')
  ) {
    return;
  }
  const origWriteHead = res.writeHead;
  res.writeHead = function (statusCode, ...args) {
    let headersIdx = -1;
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
      headersIdx = 0;
    } else if (args.length >= 2 && args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) {
      headersIdx = 1;
    }
    const headersObj = headersIdx >= 0 ? args[headersIdx] : null;
    let ct = String(res.getHeader('content-type') || '');
    if (headersObj) {
      for (const [k, v] of Object.entries(headersObj)) {
        if (k.toLowerCase() === 'content-type' && v != null) ct = String(v);
      }
    }
    const lowerCt = ct.toLowerCase();
    if (lowerCt.startsWith('text/html') || lowerCt.startsWith('text/x-component')) {
      res.setHeader('Cache-Control', NO_STORE_PAGE);
      if (headersObj) {
        const nextHeaders = { ...headersObj };
        for (const k of Object.keys(nextHeaders)) {
          if (k.toLowerCase() === 'cache-control') delete nextHeaders[k];
        }
        nextHeaders['Cache-Control'] = NO_STORE_PAGE;
        args[headersIdx] = nextHeaders;
      }
    }
    return origWriteHead.call(this, statusCode, ...args);
  };
}

// One line per artifact file asked for (owner 12-04: "the artifact never opened" — this log said
// nothing about it): when, which file, the status, the bytes that left, how long until the last one
// (or "aborted" when the client went away first), opened as a page or fetched (dest), over the
// phone's pinned channel (the service worker stamps x-bifrost-dest on what it tunnels) or not, which
// door. The list's 10 s poll (GET /api/artifact) stays out.
const DOOR =
  process.env.BIFROST_AUTH === 'devices' ? 'public' : process.env.BIFROST_AUTH || 'tailnet';
function logArtifact(req, res) {
  const t0 = Date.now();
  let bytes = 0;
  const count = (chunk) => {
    if (chunk && typeof chunk !== 'function') bytes += Buffer.byteLength(chunk);
  };
  const write = res.write;
  const end = res.end;
  res.write = function (chunk, ...rest) {
    count(chunk);
    return write.call(this, chunk, ...rest);
  };
  res.end = function (chunk, ...rest) {
    count(chunk);
    return end.call(this, chunk, ...rest);
  };
  let said = false;
  const say = (how) => {
    if (said) return;
    said = true;
    const tunnelled = req.headers['x-bifrost-dest'];
    const dest = tunnelled || req.headers['sec-fetch-dest'] || '-';
    console.log(
      `[artifact] ${new Date(t0).toISOString()} ${req.method} ${req.url} ${res.statusCode} ` +
        `${bytes}B ${Date.now() - t0}ms${how} dest=${dest} via=${tunnelled ? 'pinned' : 'direct'} ` +
        `door=${DOOR} peer=${req.headers['x-bifrost-peer'] || '-'}`
    );
  };
  res.on('finish', () => say(''));
  res.on('close', () => say(res.writableFinished ? '' : ' aborted'));
}

// One line per request that took longer than BIFROST_SLOW_MS (default 1000), so a slow morning is read
// off app.log alone (12-26: the root list hung on "…" and nothing here said for how long):
//   [slow] <when> GET /api/roots 200 1694B 4123ms (first byte 4120ms) inflight=9 door=trunk +3 more
// Never a firehose: one line per route every 10 s, the others counted in the next line's "+N more". A
// stream (run-events) is open on purpose, and an artifact file has its own line above.
const SLOW_MS = Number(process.env.BIFROST_SLOW_MS) || 1000;
const SLOW_EVERY_MS = 10_000;
const slowSaid = new Map(); // route → { at, kept }
let inflight = 0;
function logSlow(req, res) {
  const t0 = Date.now();
  let first = 0;
  let bytes = 0;
  const wrap = (name) => {
    const was = res[name];
    res[name] = function (chunk, ...rest) {
      first ||= Date.now() - t0;
      if (chunk && typeof chunk !== 'function') bytes += Buffer.byteLength(chunk);
      return was.call(this, chunk, ...rest);
    };
  };
  wrap('write');
  wrap('end');
  inflight += 1;
  res.once('close', () => {
    const others = inflight;
    inflight -= 1;
    const ms = Date.now() - t0;
    const path = (req.url || '').split('?')[0]; // never the query: it can carry a code
    if (ms < SLOW_MS || path.startsWith('/api/artifact/')) return;
    if (String(res.getHeader('content-type') || '').startsWith('text/event-stream')) return;
    const route = `${req.method} ${path.replace(/\/ses_[^/]+/g, '/:id')}`;
    const said = slowSaid.get(route);
    if (said && Date.now() - said.at < SLOW_EVERY_MS) {
      said.kept += 1;
      return;
    }
    if (slowSaid.size > 500) slowSaid.clear();
    slowSaid.set(route, { at: Date.now(), kept: 0 });
    console.log(
      `[slow] ${new Date().toISOString()} ${req.method} ${path} ${res.statusCode} ${bytes}B ${ms}ms ` +
        `(first byte ${first}ms)${res.writableFinished ? '' : ' aborted'} inflight=${others} door=${DOOR}` +
        (said?.kept ? ` +${said.kept} more` : '')
    );
  });
}

const server = createServer((req, res) => {
  logSlow(req, res);
  const forwarded = trustProxy
    ? String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim()
    : '';
  delete req.headers['x-bifrost-peer'];
  if (!trustProxy) delete req.headers['x-forwarded-for'];
  req.headers['x-bifrost-peer'] = forwarded || req.socket.remoteAddress || '';
  if (req.url?.startsWith('/api/artifact/')) logArtifact(req, res);
  if (tryStaticFallback(req, res)) return;
  enforceNoStorePages(req, res);
  handle(req, res);
});
// The trunk's bridge half-closes its side of the connection once a request is sent (one request
// per stream). Node's default then aborts the request still in flight, so a route found its body
// destroyed ("Response body object should not be disturbed or locked") or nothing answered at all —
// one upload piece in a few failed over the pinned channel. Keep a half-closed request alive; the
// connection still ends after the answer.
server.httpAllowHalfOpen = true;
server.listen(port, hostname, () => {
  console.log(`bifrost pwa on http://${hostname}:${port} (peer-stamped, trustProxy=${trustProxy})`);
});

// A deploy restarts the brain (it drains first), then this app about 1.5 s later. A turn sent during
// the drain is HELD in this process until the brain takes it (lib/oc-forward.ts postThroughDrain);
// Node's default SIGTERM would end the process with it, never sent and never reported. So a stop
// takes no new connection, lets the held turns land (the brain is back by then) or fail by name, then
// ends. Nothing held: it ends at once, as before. OC_STOP_HOLD_MS caps the wait (systemd's own stop
// timeout is 90 s).
const STOP_HOLD_MS = Number(process.env.OC_STOP_HOLD_MS) || 20_000;
process.once('SIGTERM', async () => {
  server.close();
  const stop = globalThis.__ozHeldStop;
  const held = globalThis.__ozHeld?.size || 0;
  if (stop && held) {
    console.log(
      `[stop] ${held} turn(s) held through a brain drain — waiting up to ${STOP_HOLD_MS / 1000}s`
    );
    const failed = await stop(STOP_HOLD_MS).catch(() => 0);
    console.log(`[stop] held turns: ${held - failed} taken by the brain, ${failed} failed by name`);
  }
  process.exit(0);
});
