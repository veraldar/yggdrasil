// The app's door in front of the layer, for tests: its real pass.ts, and the paths its two routes hand it.
//   node door.mjs <file URL of branch/app/layer/pass.ts> <port>      YGG_LAYER_URL = the service
import http from 'node:http';

const { pass } = await import(process.argv[2]);
const views = new Set(['/layer', '/layer/network', '/layer/tokens', '/layer/trunk']);
http
  .createServer(async (req, res) => {
    const path = new URL(req.url, 'http://door').pathname;
    if (path === '/favicon.ico') return res.writeHead(204).end(); // the app has its own
    const r = views.has(path)
      ? await pass(path, 'text/html')
      : path === '/api/layer'
        ? await pass('/v1.json', 'application/json')
        : new Response('not found\n', { status: 404 });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(Number(process.argv[3]), '127.0.0.1');
