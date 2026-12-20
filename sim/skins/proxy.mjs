#!/usr/bin/env node
// A thin proxy in front of the rig's real brain (everything else passes untouched):
//   node proxy.mjs <listen port> <upstream port> <brain data dir> [--old]
//  · GET /skin/<id>/PACK.sha256 → the stored PACK.sha256 of the pack (the brain keeps it as `.pack.sha256`). The contract
//    (§7.1) has the brain serve it like any pack file, so the host can check the whole pack; this stands in for that route
//    until the brain has it.
//  · --old   an older brain: GET /root loses `caps` and `counts` (so the app polls the tree and artifacts, as it did before
//    the run lines), here and in roots[].
import { createServer, request } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [listen, upstream, data] = process.argv.slice(2);
const old = process.argv.includes('--old');
createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const m = /^\/skin\/([0-9a-f]{64})\/PACK\.sha256$/.exec(p);
  if (req.method === 'GET' && m) {
    const f = path.join(data, 'skins', m[1], '.pack.sha256');
    if (existsSync(f)) return res.writeHead(200, { 'content-type': 'text/plain' }).end(readFileSync(f));
    return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no such skin"}');
  }
  const up = request({ host: '127.0.0.1', port: Number(upstream), path: req.url, method: req.method, headers: req.headers }, (ur) => {
    if (old && req.method === 'GET' && p === '/root' && ur.statusCode === 200) {
      let b = '';
      ur.on('data', (c) => (b += c));
      ur.on('end', () => {
        const j = JSON.parse(b);
        delete j.caps;
        delete j.counts;
        for (const r of j.roots || []) delete r.caps;
        const out = JSON.stringify(j);
        const h = { ...ur.headers, 'content-length': Buffer.byteLength(out) };
        delete h['transfer-encoding'];
        res.writeHead(200, h).end(out);
      });
      return;
    }
    res.writeHead(ur.statusCode, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e) })));
  req.pipe(up);
}).listen(Number(listen), '127.0.0.1', () => console.log(`rig proxy :${listen} → :${upstream}${old ? ' (old brain)' : ''}`));
