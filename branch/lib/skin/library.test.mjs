// The host's pack loader: bytes by hash from the brain (or the dev folder), hash verified before anything is
// served, CSP by kind. Run: node --test lib/skin/library.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/'))
      return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec.startsWith('./') && !spec.includes('.', 2) && ctx.parentURL?.includes('/lib/skin/'))
      return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const root = mkdtempSync(path.join(tmpdir(), 'skin-lib-'));
const lib = path.join(root, 'lib');
process.env.YGG_SKIN_LIB_DIR = lib;
after(() => rmSync(root, { recursive: true, force: true }));

// a fake home brain on loopback (lib/oc.ts reads OPENCODE_URL once, at its first import)
const brainDir = path.join(root, 'brain');
const seen = [];
const srv = createServer((req, res) => {
  seen.push(req.url);
  const m = /^\/skin\/([0-9a-f]{64})\/(.+)$/.exec(req.url);
  let body = null;
  try {
    const p = decodeURIComponent(m[2]);
    body = readFileSync(path.join(brainDir, m[1], ...(p === 'PACK.sha256' ? [p] : ['pack', p])));
  } catch {
    /* no such file */
  }
  if (body) res.writeHead(200).end(body);
  else res.writeHead(404).end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.OPENCODE_URL = `http://127.0.0.1:${srv.address().port}`;
after(() => {
  srv.closeAllConnections();
  srv.close();
});

const P = { ...(await import('./pack.ts')), ...(await import('./pack-hash.ts')) };
const L = await import('./library.ts');

const manifest = (kind, extra = {}) => ({
  id: kind === 'live' ? 'live-one' : 'drawn-one',
  name: 'One',
  version: '1.0.0',
  interface: '>=1.0 <2',
  kind,
  slots: ['presence'],
  looks: ['a'],
  themes: ['a'],
  default: 'a',
  words: 'words.json',
  preview: 'preview.webp',
  channels: ['state'],
  poses: ['idle'],
  ...extra,
});
const DRAWN =
  '<!doctype html><html data-kind="drawn"><style>html{--v:0}</style><body>hi</body></html>';
const LIVE =
  '<!doctype html><html><body><canvas></canvas><script>parent.postMessage({ygg:"skin/1",kind:"ready"},"*")</script></body></html>';
const THEME = JSON.stringify({ id: 'a', scheme: 'dark', tokens: { bg: '#101018' } });

/** write a pack repo into `dir` as `<id>/pack/…` + `<id>/PACK.sha256`; the id is its pack id (or `named`); `tamper`
 *  changes one file after the list was made; `noSums` leaves PACK.sha256 out (a brain that does not serve it) */
function makePack(dir, kind, { named, tamper, extra, noSums } = {}) {
  const files = {
    'skin.json': JSON.stringify(manifest(kind, extra)),
    [kind === 'live' ? 'stage/presence.live.html' : 'stage/presence.html']:
      kind === 'live' ? LIVE : DRAWN,
    'themes/a.json': THEME,
    'words.json': '{"state.working":"busy"}',
    'preview.webp': 'RIFFxxxxWEBP',
    'RECIPE.md': 'how this is made',
  };
  const entries = Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]);
  const sha = P.packId(entries);
  const at = path.join(dir, named ?? sha);
  for (const [p, v] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, 'pack', p)), { recursive: true });
    writeFileSync(path.join(at, 'pack', p), tamper === p ? v + ' ' : v);
  }
  if (!noSums) writeFileSync(path.join(at, 'PACK.sha256'), P.sumsText(entries));
  return named ?? sha;
}
const get = (sha, p, headers = {}) =>
  L.serveFile(new Request(`http://x/api/skin/${sha}/${p}`, { headers }), sha, p);

test('a drawn pack: files by hash, the drawn CSP on its stage, immutable, nothing outside the pack', async () => {
  const sha = makePack(lib, 'drawn');
  const r = await get(sha, 'stage/presence.html');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), DRAWN);
  assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(r.headers.get('content-security-policy'), L.DRAWN_CSP);
  assert.match(
    r.headers.get('content-security-policy'),
    /^sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:;/
  );
  assert.equal(r.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('permissions-policy'), null);
  const j = await get(sha, 'skin.json');
  assert.equal(j.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal((await get(sha, 'preview.webp')).headers.get('content-type'), 'image/webp');
  assert.equal(r.headers.get('x-skin-verified'), 'yes');
  assert.equal(
    (await get(sha, 'README-not-in-pack.md')).status,
    404,
    'a file that is not in PACK.sha256'
  );
  assert.equal((await get(sha, '../x')).status, 404);
  assert.equal((await get(sha, 'stage/../skin.json')).status, 404);
  const etag = r.headers.get('etag');
  assert.equal((await get(sha, 'stage/presence.html', { 'if-none-match': etag })).status, 304);
});

test('a live pack: the sealed CSP (inline script by hash) and the permissions policy', async () => {
  const sha = makePack(lib, 'live');
  const r = await get(sha, 'stage/presence.live.html');
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy');
  assert.match(
    csp,
    /^sandbox allow-scripts; default-src 'none'; script-src 'wasm-unsafe-eval' blob: /
  );
  assert.match(csp, /'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /connect-src data: blob:/);
  assert.match(r.headers.get('permissions-policy'), /camera=\(\)/);
  // its manifest and theme are plain files: no script hashes, no seal
  assert.equal(
    (await get(sha, 'themes/a.json')).headers.get('content-security-policy'),
    "sandbox; default-src 'none'"
  );
});

test('bytes that do not hash to their name are never served (409), every file of that pack', async () => {
  const bad = makePack(lib, 'drawn', { named: 'f'.repeat(64) });
  const r = await get(bad, 'stage/presence.html');
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /hash mismatch/);
  assert.equal((await get(bad, 'skin.json')).status, 409, 'the manifest too');
  // a stage file changed after the list was made: that file is refused, and so is the rest of the pack
  L.forgetPacks();
  const sha = makePack(lib, 'drawn', { named: 'e'.repeat(64), tamper: 'stage/presence.html' });
  assert.equal((await get(sha, 'stage/presence.html')).status, 409);
  assert.equal((await get(sha, 'skin.json')).status, 409);
  // the list itself changed: its hash is not the name
  const named = 'd'.repeat(64);
  makePack(lib, 'drawn', { named });
  writeFileSync(
    path.join(lib, named, 'PACK.sha256'),
    readFileSync(path.join(lib, named, 'PACK.sha256'), 'utf8').replace(/^./, 'b')
  );
  assert.equal((await get(named, 'skin.json')).status, 409);
  assert.equal((await get('not-a-hash', 'skin.json')).status, 400);
  assert.equal((await get('c'.repeat(64), 'skin.json')).status, 404, 'no such pack');
});

test('a stage file that fails its hash (honest list) refuses the whole pack, also when requests race', async () => {
  L.forgetPacks();
  const sha = makePack(lib, 'drawn', { tamper: 'stage/presence.html' });
  // the list is honest (its hash is the name) and one stage file is not what it lists
  const [a, b] = await Promise.all([get(sha, 'stage/presence.html'), get(sha, 'skin.json')]);
  assert.equal(a.status, 409);
  assert.ok(
    b.status === 200 || b.status === 409,
    'the racing request may have been answered before the refusal'
  );
  assert.equal((await get(sha, 'skin.json')).status, 409);
  assert.equal((await get(sha, 'themes/a.json')).status, 409);
});

test('a brain that does not serve PACK.sha256 (older) is trusted for the files it lists, and the answer says so', async () => {
  const sha = makePack(lib, 'drawn', { noSums: true, extra: { name: 'Old brain' } });
  const r = await get(sha, 'stage/presence.html');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-skin-verified'), 'no');
});

test('the pack is read through the brain when no dev folder is set: GET /skin/<sha>/<path>', async () => {
  delete process.env.YGG_SKIN_LIB_DIR;
  const sha = makePack(brainDir, 'drawn', { extra: { name: 'Via brain' } });
  const r = await get(sha, 'stage/presence.html');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), DRAWN);
  assert.ok(seen.includes(`/skin/${sha}/skin.json`), seen.join(' '));
  assert.ok(seen.includes(`/skin/${sha}/PACK.sha256`));
  assert.ok(seen.includes(`/skin/${sha}/stage/presence.html`));
  // a file is asked of the brain once per pack, then it comes from memory
  assert.equal((await get(sha, 'words.json')).status, 200);
  const n = seen.length;
  assert.equal((await get(sha, 'words.json')).status, 200);
  assert.equal(seen.length, n);
  // a brain that has no such pack: 404; one that serves other bytes than the name says: 409
  assert.equal((await get('9'.repeat(64), 'skin.json')).status, 404);
  const liar = makePack(brainDir, 'drawn', { named: '8'.repeat(64) });
  assert.equal((await get(liar, 'skin.json')).status, 409);
  assert.equal((await get(liar, 'stage/presence.html')).status, 409);
});
