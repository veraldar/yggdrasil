// Page host + fake door for the voice-cursor timing rig. NEVER talks to a live service.
//   node server.mjs [port]      default 27740
// GET  /            the rig page: the REAL branch/lib/speech.ts (transpiled on the fly, @/lib/* mapped;
//                   livekit, diag, trunk-ice and tree-first stubbed — speech goes over https to this host)
// POST /api/tts/stream   the fake door (door.mjs), as the app route would answer the phone
// GET  /room       the room-road page (room-road.mjs): the REAL lib/voice-tts.ts + livekit-client, the trunk on
// GET  /truth, /reqs, POST /mode   see door.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { door } from './door.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const branch = path.resolve(process.env.BRANCH_DIR || path.join(here, '../../branch'));
const require = createRequire(path.join(branch, 'package.json'));
const ts = require('typescript');
const PORT = Number(process.argv[2] || 27740);
const d = door({ mode: 'framed' });

const STUBS = {
  react: 'export const useSyncExternalStore = (_s, get) => get(); export const useState = (v) => [v, () => {}]; export const useEffect = () => {}; export const useLayoutEffect = () => {};',
  'livekit-client': 'export const RoomEvent = {Disconnected:"disconnected"};',
  diag: 'export function diagEvent(k,m){ (window.__diag ||= []).push(k+": "+m); }',
  'trunk-ice': 'export function trunkActive(){ return false; }',
  'tree-first': 'export function stripMarkers(t){ return t.replace(/\\[\\[\\s*bifrost:[^\\]]*\\]\\]/gi, "").trimEnd(); }',
};
const importMap = {
  imports: {
    react: '/stub/react.js',
    'livekit-client': '/stub/livekit-client.js',
    '@/lib/diag': '/stub/diag.js',
    '@/lib/trunk-ice': '/stub/trunk-ice.js',
    '@/lib/tree-first': '/stub/tree-first.js',
    '@/lib/': '/lib/',
  },
};
// the room road: the real livekit-client, and the trunk "on" (voice-tts only takes the room then)
const ROOM_PAGE = `<!doctype html><meta charset=utf-8><title>voice-marks room road</title>
<script type="importmap">${JSON.stringify({
  imports: { ...importMap.imports, 'livekit-client': '/nm/livekit-client.esm.mjs', '@/lib/trunk-ice': '/stub/trunk-on.js' },
})}</script>
<script type="module">
import * as lk from 'livekit-client';
import * as vt from '/lib/voice-tts';
window.__lk = lk;
window.__vt = vt;
window.__ready = true;
</script>`;
STUBS['trunk-on'] = 'export function trunkActive(){ return true; }';

const PAGE = `<!doctype html><meta charset=utf-8><title>voice-marks rig</title>
<script type="importmap">${JSON.stringify(importMap)}</script>
<script type="module">
import * as sp from '/lib/speech';
import * as sr from '/lib/speech-request';
window.__sp = sp;
window.__sr = sr;
window.__ready = true;
</script>`;

function transpile(file) {
  const src = fs.readFileSync(file, 'utf8');
  return ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
      if (u.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
      if (u.pathname === '/room') return res.writeHead(200, { 'content-type': 'text/html' }).end(ROOM_PAGE);
      if (u.pathname === '/nm/livekit-client.esm.mjs') {
        const f = path.join(branch, 'node_modules/livekit-client/dist/livekit-client.esm.mjs');
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(f));
      }
      if (u.pathname.startsWith('/stub/')) {
        const k = u.pathname.slice(6).replace(/\.js$/, '');
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(STUBS[k] || '');
      }
      if (u.pathname.startsWith('/lib/') && u.pathname.endsWith('.json')) {
        const f = path.join(branch, u.pathname);
        if (!f.startsWith(path.join(branch, 'lib'))) return res.writeHead(403).end();
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(`export default ${fs.readFileSync(f, 'utf8')}`);
      }
      if (u.pathname.startsWith('/lib/')) {
        const f = path.join(branch, 'lib', u.pathname.slice(5).replace(/\.js$/, '') + '.ts');
        if (!f.startsWith(path.join(branch, 'lib'))) return res.writeHead(403).end();
        return res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(transpile(f));
      }
      if (await d.control(req, res, u)) return;
      if (u.pathname === '/api/tts/stream' && req.method === 'POST') return await d.handle(req, res, { textField: 'text' });
      res.writeHead(404).end();
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end(String(e));
    }
  })
  .listen(PORT, '127.0.0.1', () => console.log(`voice-marks rig on ${PORT} (lib from ${branch})`));
