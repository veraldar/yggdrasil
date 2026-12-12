#!/usr/bin/env node
/** The flapping channel, honest (11-29 10:01, forensics-1001): a door in front of the app that
 *  does to chosen requests what the edge↔home channel did that morning — through the REAL
 *  service worker, with real sockets:
 *    refuse  the connection dies before anything is forwarded ("TypeError: Failed to fetch")
 *    lose    forwarded, the app does the work, the answer never comes back (peer.end "gone")
 *    503     "503 pin-reconnecting" (x-bifrost-via: reconnecting), the channel's own answer
 *    json    a canned answer (rule.json, rule.status — 200 by default)
 *  and it can serve another sw.js (the update spec: a phone that cached yesterday's worker).
 *
 *  Control (not forwarded): POST /__flap {rules:[{match, mode, n | ms}], sw?: path|null, target?}
 *    match: a regex on "METHOD /path?query"; n: how many matching requests (then it passes);
 *    ms: every matching request for that long instead; target: the app behind the door now
 *  GET /__flap/log → [{req, mode, status}] · POST /__flap/reset
 *  Env: PORT (8281), TARGET (http://127.0.0.1:8280). Run: node e2e/fixtures/flap-proxy.mjs */
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

const PORT = Number(process.env.PORT || 8281);
const FIRST = new URL(process.env.TARGET || 'http://127.0.0.1:8280');
let TARGET = FIRST;

let rules = [];
let sw = null;
let log = [];

const body = (req) =>
  new Promise((ok) => {
    const c = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => ok(Buffer.concat(c)));
  });
const send = (res, status, obj, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};

createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/__flap' && req.method === 'POST') {
    const b = JSON.parse((await body(req)).toString() || '{}');
    const t0 = Date.now();
    rules = (b.rules || []).map((r) => ({
      re: new RegExp(r.match),
      mode: r.mode,
      // `ms`: the rule holds for that long (every matching request), else for `n` of them
      n: r.ms ? Infinity : (r.n ?? 1),
      until: r.ms ? t0 + r.ms : Infinity,
      json: r.json,
      status: r.status,
    }));
    if ('sw' in b) sw = b.sw;
    // another app behind the door (the update spec: yesterday's build, then today's)
    if (b.target) TARGET = new URL(b.target);
    return send(res, 200, { ok: true });
  }
  if (u.pathname === '/__flap/log') return send(res, 200, log);
  if (u.pathname === '/__flap/reset') {
    rules = [];
    sw = null;
    log = [];
    TARGET = FIRST;
    return send(res, 200, { ok: true });
  }
  const sig = `${req.method} ${u.pathname}${u.search}`;
  if (sw && req.method === 'GET' && u.pathname === '/sw.js') {
    log.push({ req: sig, mode: 'sw', status: 200 });
    res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
    return res.end(readFileSync(sw));
  }
  const now = Date.now();
  const rule = rules.find((r) => r.n > 0 && now < r.until && r.re.test(sig));
  if (rule) rule.n--;
  const mode = rule?.mode || 'pass';
  const payload = await body(req);
  if (mode === 'refuse') {
    log.push({ req: sig, mode, status: 0 });
    return req.socket.destroy();
  }
  if (mode === 'json') {
    // a canned answer (the update spec: /api/build saying a newer build is out)
    log.push({ req: sig, mode, status: rule.status || 200 });
    return send(res, rule.status || 200, rule.json, { 'cache-control': 'no-store' });
  }
  if (mode === '503') {
    log.push({ req: sig, mode, status: 503 });
    return send(
      res,
      503,
      { error: 'pin-reconnecting', why: 'the pinned channel is coming back' },
      { 'x-bifrost-via': 'reconnecting', 'retry-after': '1' }
    );
  }
  const up = request(
    {
      host: TARGET.hostname,
      port: TARGET.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: TARGET.host },
    },
    (r) => {
      if (mode === 'lose') {
        // the app did the work; the answer dies on the way back
        r.resume();
        r.on('end', () => {
          log.push({ req: sig, mode, status: r.statusCode });
          req.socket.destroy();
        });
        return;
      }
      log.push({ req: sig, mode, status: r.statusCode });
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    }
  );
  up.on('error', () => {
    log.push({ req: sig, mode: 'down', status: 502 });
    send(res, 502, { error: 'app down' });
  });
  up.end(payload);
}).listen(PORT, '127.0.0.1', () => console.log(`flap proxy :${PORT} → ${TARGET.host}`));
