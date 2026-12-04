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
import { existsSync, readFileSync } from 'node:fs';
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

const server = createServer((req, res) => {
  const forwarded = trustProxy
    ? String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim()
    : '';
  delete req.headers['x-bifrost-peer'];
  if (!trustProxy) delete req.headers['x-forwarded-for'];
  req.headers['x-bifrost-peer'] = forwarded || req.socket.remoteAddress || '';
  if (req.url?.startsWith('/api/artifact/')) logArtifact(req, res);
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
