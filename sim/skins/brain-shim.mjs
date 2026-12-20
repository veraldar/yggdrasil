#!/usr/bin/env node
// A stand-in for the skin routes of the brain (ygg-skin/1 §7.1) in FRONT of a brain that has none — so the app
// host can be tested before (or without) the brain's own skins build. Everything else is proxied untouched.
//   node brain-shim.mjs <listen port> <upstream port> <packs dir> <state file>
// env: SHIM_INSTALLED=name,name   which packs of <packs dir>/index.json are installed at start
//      SHIM_PEER=1                a second, joined root "lab" in GET /root roots[] (its own skin choice)
// What it answers (the brain's shapes, root/src/skins.rs):
//   GET /skins                      [{id, sha256, kind, name, version, looks:[{id,name}], slots, themes, words, voice, preview}]
//   GET /skin/<sha>/<path>          the file as it is in the folder (NO hash check: the app host checks)
//   PUT /root/skin | /root/<n>/skin | /roots/<n>/skin   {id, sha256, look} | {id:null}  → {ok, skin, skin_rev}
//   POST /skins/install             {line:{id,sha256,…}} → installs the pack of that hash from the folder
//   GET /skins/registry             the not-yet-installed packs as registry lines
//   GET /root                       the upstream's, with skin, skin_rev (and a peer root when SHIM_PEER=1)
import { createServer, request } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [listen, upstream, packs, stateFile] = process.argv.slice(2);
const index = JSON.parse(readFileSync(path.join(packs, 'index.json'), 'utf8')); // [{name, sha, id, kind}]
const start = (process.env.SHIM_INSTALLED || '').split(',').filter(Boolean);
let st = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, 'utf8'))
  : { installed: index.filter((p) => start.includes(p.name)).map((p) => p.sha), self: null, selfRev: 0, peers: {} };
const save = () => writeFileSync(stateFile, JSON.stringify(st));
const manifestOf = (sha) => {
  try {
    return JSON.parse(readFileSync(path.join(packs, sha, 'skin.json'), 'utf8'));
  } catch {
    return null;
  }
};
const listing = (sha) => {
  const m = manifestOf(sha);
  return m && { id: m.id, sha256: sha, kind: m.kind, name: m.name, version: m.version, looks: m.looks, slots: m.slots,
    themes: m.themes || {}, words: m.words, voice: m.voice, preview: m.preview, installed: true };
};
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};
const body = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });
const MY = process.env.YGG_ROOT_NAME || 'skin0';

function choice(b) {
  if (b.id === null) return { skin: null };
  if (typeof b.id !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256 || '')) return { err: 'id and sha256 required' };
  if (!st.installed.includes(b.sha256)) return { err: 'that skin is not installed on the home root', code: 409 };
  const m = manifestOf(b.sha256);
  const look = m?.looks?.some((l) => l.id === b.look) ? b.look : m?.looks?.[0]?.id ?? '';
  return { skin: { id: b.id, sha256: b.sha256, look } };
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/skins') return json(res, 200, st.installed.map(listing).filter(Boolean));
    if (req.method === 'GET' && p === '/skins/registry')
      return json(res, 200, { lines: index.filter((x) => !st.installed.includes(x.sha) && x.registry).map((x) => ({ id: x.id, repo: `rig/${x.id}`, commit: 'a'.repeat(40), sha256: x.sha, kind: x.kind })) });
    const f = /^\/skin\/([0-9a-f]{64})\/(.+)$/.exec(p);
    if (req.method === 'GET' && f) {
      const file = path.join(packs, f[1], decodeURIComponent(f[2]));
      if (!file.startsWith(path.join(packs, f[1]) + path.sep) || !existsSync(file)) return json(res, 404, { error: 'no such file' });
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(file));
    }
    if (req.method === 'POST' && p === '/skins/install') {
      const b = await body(req);
      const line = b.line || b;
      const hit = index.find((x) => x.sha === line.sha256);
      if (!hit) return json(res, 400, { error: 'no such pack in the rig library' });
      if (!st.installed.includes(hit.sha)) st.installed.push(hit.sha), save();
      return json(res, 200, { ok: true, sha256: hit.sha, id: hit.id, kind: hit.kind, already: false });
    }
    const put = /^\/(?:root|roots)(?:\/([^/]+))?\/skin$/.exec(p);
    if (req.method === 'PUT' && put) {
      const c = choice(await body(req));
      if (c.err) return json(res, c.code || 400, { error: c.err });
      const name = put[1];
      if (!name || name === MY) (st.self = c.skin), st.selfRev++;
      else if (process.env.SHIM_PEER === '1' && name === 'lab') (st.peers.lab = { skin: c.skin, rev: (st.peers.lab?.rev || 0) + 1 });
      else return json(res, 404, { error: `no root ${name}` });
      save();
      return json(res, 200, { ok: true, skin: c.skin, skin_rev: name && name !== MY ? st.peers.lab.rev : st.selfRev });
    }
  } catch (e) {
    return json(res, 500, { error: String(e) });
  }
  // everything else: the real brain
  const up = request({ host: '127.0.0.1', port: Number(upstream), path: req.url, method: req.method, headers: req.headers }, (ur) => {
    if (req.method === 'GET' && p === '/root' && ur.statusCode === 200) {
      let b = '';
      ur.on('data', (c) => (b += c));
      ur.on('end', () => {
        const j = JSON.parse(b);
        j.skin = st.self;
        j.skin_rev = st.selfRev;
        if (process.env.SHIM_PEER === '1')
          (j.roots = j.roots || []).push({ name: 'lab', reachable: true, seen: Date.now(), running: 0, models: [], theme: 'aether', theme_rev: 0, main: null, main_proxy: null, os: 'linux', skin: st.peers.lab?.skin ?? null, skin_rev: st.peers.lab?.rev ?? 0 });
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
  up.on('error', (e) => json(res, 502, { error: String(e) }));
  req.pipe(up);
}).listen(Number(listen), '127.0.0.1', () => console.log(`skin shim :${listen} → :${upstream}, packs ${packs}`));
