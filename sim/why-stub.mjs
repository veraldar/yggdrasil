// A stand-in for the part of the brain that says why a root is slow or stale, for the roots-page rig: everything goes to
// the rig's home brain byte for byte, except that while WHY_FILE exists GET /root carries what the file says:
//   { "home": <why|null>, "roots": { "<name>": { "why": …, "reachable": …, "seen": … } } }
//   node sim/why-stub.mjs <port> <brain port> <why file>      (sim/roots-page-e2e.sh; never a live brain)
import fs from 'node:fs';
import http from 'node:http';

const [port, brain, file] = process.argv.slice(2);

const said = () => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

http
  .createServer((req, res) => {
    const why = req.method === 'GET' && req.url?.split('?')[0] === '/root' ? said() : null;
    const headers = { ...req.headers, host: `127.0.0.1:${brain}` };
    if (why) delete headers['accept-encoding'];
    const up = http.request({ host: '127.0.0.1', port: brain, method: req.method, path: req.url, headers }, (r) => {
      if (!why || r.statusCode !== 200) {
        res.writeHead(r.statusCode ?? 502, r.headers);
        res.flushHeaders();
        r.pipe(res);
        return;
      }
      const parts = [];
      r.on('data', (c) => parts.push(c));
      r.on('end', () => {
        const d = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if ('home' in why) d.why = why.home;
        d.roots = (d.roots ?? []).map((x) => ({ ...x, ...(why.roots?.[x.name] ?? {}) }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(d));
      });
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  })
  .listen(Number(port), '127.0.0.1');
