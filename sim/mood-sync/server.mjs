// Fake Mac wrapper + page host for the mood-sync timing proof. NEVER talks to a live service.
//   node server.mjs [port]      default 27733
// GET  /            the proof page (speech.ts transpiled on the fly, @/lib/* mapped, livekit/diag stubbed)
// POST /api/tts/stream   framed audio (Kokoro segments from audio/) when {frames:true,segments} and mode=framed,
//                        else the raw PCM concatenation (an OLD wrapper: no header, segments ignored)
// POST /mode  {mode:'framed'|'raw'}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const branch = path.resolve(here, '../../branch');
const require = createRequire(path.join(branch, 'package.json'));
const ts = require('typescript');
const PORT = Number(process.argv[2] || 27733);
const meta = JSON.parse(fs.readFileSync(path.join(here, 'audio/meta.json'), 'utf8'));
const pcm = meta.map((m) => fs.readFileSync(path.join(here, `audio/seg-${m.i}.pcm`)));
let mode = 'framed';
const SPEED = 4; // synthesis speed vs realtime (the Mac does 3-30x)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STUBS = {
  'livekit-client': 'export const RoomEvent = {Disconnected:"disconnected"};',
  'diag': 'export function diagEvent(k,m){ (window.__diag ||= []).push(k+": "+m); }',
  'trunk-ice': 'export function trunkActive(){ return false; }',
  'tree-first': 'export function stripMarkers(t){ return t.replace(/\\[\\[\\s*bifrost:[^\\]]*\\]\\]/gi, "").trimEnd(); }',
};
const importMap = {
  imports: {
    'livekit-client': '/stub/livekit-client.js',
    '@/lib/diag': '/stub/diag.js',
    '@/lib/trunk-ice': '/stub/trunk-ice.js',
    '@/lib/tree-first': '/stub/tree-first.js',
    '@/lib/': '/lib/',
  },
};
const PAGE = `<!doctype html><meta charset=utf-8><title>mood-sync proof</title>
<script type="importmap">${JSON.stringify(importMap)}</script>
<script type="module">
import * as sp from '/lib/speech.js';
window.__sp = sp;
window.__ready = true;
</script>`;

function transpile(file) {
  const src = fs.readFileSync(file, 'utf8');
  return ts.transpileModule(src, { compilerOptions: { module: 'ESNext', target: 'ES2022', jsx: 'preserve' } }).outputText;
}

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    if (u.pathname.startsWith('/stub/')) {
      const k = u.pathname.slice(6).replace(/\.js$/, '');
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(STUBS[k] || '');
    }
    if (u.pathname.startsWith('/lib/')) {
      const f = path.join(branch, 'lib', u.pathname.slice(5).replace(/\.js$/, '') + '.ts');
      try {
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(transpile(f));
      } catch {
        return res.writeHead(404).end();
      }
    }
    if (u.pathname === '/mode' && req.method === 'POST') {
      let b = '';
      for await (const c of req) b += c;
      mode = JSON.parse(b).mode;
      return res.writeHead(200).end('ok');
    }
    if (u.pathname === '/api/tts/stream' && req.method === 'POST') {
      let b = '';
      for await (const c of req) b += c;
      const body = JSON.parse(b);
      (globalThis.__reqs ||= []).push(body);
      const framed = mode === 'framed' && body.frames === true && Array.isArray(body.segments);
      if (framed && body.segments.length !== meta.length) {
        return res.writeHead(500).end(`segments ${body.segments.length} != audio ${meta.length}`);
      }
      const head = { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000', 'cache-control': 'no-store' };
      if (framed) head['X-Tts-Framing'] = 'v1';
      res.writeHead(200, head);
      const frame = (t, p) => {
        const h = Buffer.alloc(5);
        h[0] = t;
        h.writeUInt32LE(p.length, 1);
        return Buffer.concat([h, p]);
      };
      let emitted = 0;
      for (let i = 0; i < pcm.length; i++) {
        if (framed) res.write(frame(2, Buffer.from(JSON.stringify({ i, emo: meta[i].emo, mood: 'x', sample: emitted }))));
        const step = 24000 * 2; // 1 s of audio per write
        for (let o = 0; o < pcm[i].length; o += step) {
          const part = pcm[i].subarray(o, o + step);
          res.write(framed ? frame(1, part) : part);
          await sleep(1000 / SPEED);
        }
        emitted += pcm[i].length / 2;
      }
      return res.end();
    }
    if (u.pathname === '/reqs') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(globalThis.__reqs || []));
    res.writeHead(404).end();
  })
  .listen(PORT, '127.0.0.1', () => console.log(`mood-sync proof server on ${PORT}`));
