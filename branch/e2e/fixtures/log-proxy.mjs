// A logging reverse proxy for the sealed-artifact proof: forwards everything to TARGET and appends one
// JSON line per request (method, url, origin, cookie?, sec-fetch-dest/site) to LOG, so the spec can show
// the server was never reached by anything a sealed page tried.  PORT, TARGET, LOG from the env.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const PORT = Number(process.env.PORT);
const TARGET = new URL(process.env.TARGET);
const LOG = process.env.LOG;
mkdirSync(path.dirname(LOG), { recursive: true });
writeFileSync(LOG, '');
http
  .createServer((req, res) => {
    appendFileSync(
      LOG,
      JSON.stringify({
        method: req.method,
        url: req.url,
        origin: req.headers['origin'] ?? null,
        cookie: !!req.headers['cookie'],
        dest: req.headers['sec-fetch-dest'] ?? null,
        site: req.headers['sec-fetch-site'] ?? null,
      }) + '\n'
    );
    const up = http.request(
      { host: TARGET.hostname, port: TARGET.port, path: req.url, method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      }
    );
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  })
  .listen(PORT, '127.0.0.1');
