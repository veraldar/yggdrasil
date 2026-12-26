#!/usr/bin/env node
// The trunk's door in front of a joined root, as far as apps need it: every call that comes in through it is marked as
// home's (`x-ygg-from: local`, as the root's WireGuard door pins the hub; trunk/src/wg.rs). A client's own mark is dropped.
//   node door.mjs <listen port> <brain port>
import { createServer, request } from 'node:http';

const [listen, upstream] = process.argv.slice(2).map(Number);
createServer((req, res) => {
  const up = request({ host: '127.0.0.1', port: upstream, path: req.url, method: req.method, headers: { ...req.headers, 'x-ygg-from': 'local' } }, (ur) => {
    res.writeHead(ur.statusCode, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e) })));
  req.pipe(up);
}).listen(listen, '127.0.0.1');
