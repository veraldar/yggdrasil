// Every root keeps its own artifacts (owner 12-07): a report root `far` made links its files as
// `/api/artifact/<name>` (or a bare name); opened through the home app it must load them from
// `far`, with no `?root=far` written by hand. The home root's own pages stay as they are.
// Run: node --test lib/artifact-root-links.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const { withRoot, linksRoot } = await import('./artifact-root-links.ts');

const H = 'a'.repeat(64);

test('absolute /api/artifact and /api/file links without a root get it, with the session', () => {
  const page = [
    '<video src="/api/artifact/clip.mp4" controls></video>',
    "<img src='/api/artifact/a.jpg'>",
    '<a href="/api/artifact/b.glb#x">b</a>',
    '<a href="/api/artifact/c.png?v=2">c</a>',
    `<a href="/api/file/${H}?name=m.obj">m</a>`,
    '<script>fetch(`/api/artifact/d.json`); fetch("/api/artifact/e.json")</script>',
    '<style>body{background:url(/api/artifact/bg.png)}</style>',
  ].join('\n');
  const out = withRoot(page, 'far', 'ses_1');
  assert.match(out, /src="\/api\/artifact\/clip\.mp4\?root=far&session=ses_1"/);
  assert.match(out, /src='\/api\/artifact\/a\.jpg\?root=far&session=ses_1'/);
  assert.match(out, /href="\/api\/artifact\/b\.glb\?root=far&session=ses_1#x"/);
  assert.match(out, /href="\/api\/artifact\/c\.png\?root=far&session=ses_1&v=2"/);
  assert.match(out, new RegExp(`href="/api/file/${H}\\?root=far&session=ses_1&name=m\\.obj"`));
  assert.match(out, /fetch\(`\/api\/artifact\/d\.json\?root=far&session=ses_1`\)/);
  assert.match(out, /fetch\("\/api\/artifact\/e\.json\?root=far&session=ses_1"\)/);
  assert.match(out, /url\(\/api\/artifact\/bg\.png\?root=far&session=ses_1\)/);
});

test("relative names (html attributes, css url(), md targets) become the root's artifact links", () => {
  const html = withRoot(
    '<img src="a.jpg"> <video poster="./p.png" src="v.mp4#t=1"></video> <a href=\'r2.html?x=1\'>r</a> <div style="background:url(\'bg.png\')"></div>',
    'far'
  );
  assert.match(html, /src="\/api\/artifact\/a\.jpg\?root=far"/);
  assert.match(html, /poster="\/api\/artifact\/p\.png\?root=far"/);
  assert.match(html, /src="\/api\/artifact\/v\.mp4\?root=far#t=1"/);
  assert.match(html, /href='\/api\/artifact\/r2\.html\?root=far&x=1'/);
  assert.match(html, /url\('\/api\/artifact\/bg\.png\?root=far'\)/);
  const md = withRoot(
    '![shot](shot.png) and [the film](/api/artifact/film.mp4 "film") [x](./x.md)',
    'far'
  );
  assert.equal(
    md,
    '![shot](/api/artifact/shot.png?root=far) and [the film](/api/artifact/film.mp4?root=far "film") [x](/api/artifact/x.md?root=far)'
  );
});

test('links that already name a root, other sites, anchors and prose stay untouched', () => {
  const page = [
    '<video src="/api/artifact/clip.mp4?root=hub"></video>',
    '<a href="/api/artifact/clip.mp4?session=s&root=lab">x</a>',
    `<a href="/api/file/${H}?root=hub&name=m.glb">m</a>`,
    '<a href="https://example.com/a.html">ext</a>',
    '<a href="#top">top</a> <a href="mailto:a@b.c">m</a>',
    '<img src="data:image/png;base64,AAAA">',
    '<a href="../up.html">up</a>',
    '<p>open /api/artifact/clip.mp4 or <code>/api/artifact/clip.mp4</code></p>',
    '<p>ünïcödé — 日本</p>',
  ].join('\n');
  assert.equal(withRoot(page, 'far', 'ses_1'), page);
});

test('only pages are rewritten: html, md, svg', () => {
  assert.ok(linksRoot('text/html; charset=utf-8'));
  assert.ok(linksRoot('text/markdown; charset=utf-8'));
  assert.ok(linksRoot('image/svg+xml'));
  for (const t of ['video/mp4', 'image/png', 'text/plain; charset=utf-8', 'application/json'])
    assert.ok(!linksRoot(t), t);
});

// ── through the route: the home app serving root `far`'s report ──

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-root-links-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';
// the home root's own report: its links are the home root's, never rewritten
writeFileSync(path.join(dir, 'home.html'), '<img src="/api/artifact/a.jpg"><img src="b.jpg">');

const farFiles = {
  'report.html':
    '<!doctype html><h1>far — é</h1><video src="/api/artifact/clip.mp4" controls></video><img src="shot.jpg"><a href="/api/artifact/clip.mp4?root=hub">pinned</a>',
  'notes.md': '# notes\n\n![shot](shot.jpg)\n\n[film](/api/artifact/clip.mp4)\n',
  'pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"><image href="shot.jpg"/></svg>',
  'view.live.html':
    '<!doctype html><img src="/api/artifact/shot.jpg"><script>document.title="/api/artifact/x.json"</script>',
  'clip.mp4': 'not really a film',
};
const byHash = new Map();
const hashOf = {};
for (const [n, t] of Object.entries(farFiles)) {
  const h = createHash('sha256').update(t).digest('hex');
  byHash.set(h, t);
  hashOf[n] = h;
}
const brain = createServer((req, res) => {
  if (req.url === '/root') return res.end(JSON.stringify({ name: 'home' }));
  if (req.url === '/file/artifact' && req.method === 'POST') {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const { name } = JSON.parse(b);
      if (!hashOf[name]) {
        res.statusCode = 404;
        return res.end('{}');
      }
      res.end(JSON.stringify({ hash: hashOf[name], root: 'far' }));
    });
    return;
  }
  const m = /^\/file\/([a-f0-9]{64})\?root=far$/.exec(req.url || '');
  if (m && byHash.has(m[1])) return res.end(byHash.get(m[1]));
  res.statusCode = 404;
  res.end('{}');
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;

after(() => {
  brain.close();
  rmSync(dir, { recursive: true, force: true });
});

const route = await import('../app/api/artifact/[name]/route.ts');
const get = (name, query = '', headers = {}) =>
  route.GET(new Request(`https://hub.test/api/artifact/${name}${query}`, { headers }), {
    params: Promise.resolve({ name }),
  });
const doc = { 'sec-fetch-dest': 'document', accept: 'text/html,*/*;q=0.8' };
const frame = { 'sec-fetch-dest': 'iframe', accept: 'text/html' };

test("far's report opened as a page: its files come from far, with no ?root= in the report", async () => {
  const opened = await (await get('report.html', '?root=far&session=ses_far', doc)).text();
  assert.ok(opened.includes('/artifacts/comments?name=report.html&root=far&session=ses_far'));
  for (const headers of [frame, {}]) {
    const res = await get('report.html', '?root=far&session=ses_far&plain=1', headers);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-artifact-source'), 'far');
    const t = await res.text();
    assert.match(t, /<video src="\/api\/artifact\/clip\.mp4\?root=far&session=ses_far" controls>/);
    assert.match(t, /<img src="\/api\/artifact\/shot\.jpg\?root=far&session=ses_far">/);
    assert.match(
      t,
      /href="\/api\/artifact\/clip\.mp4\?root=hub"/,
      'a link naming its root keeps it'
    );
    assert.match(t, /far — é/, 'UTF-8 text unchanged');
  }
});

test("far's md: rendered as a page and fetched raw, its links carry far", async () => {
  const page = await (await get('notes.md', '?root=far&plain=1&page=1', frame)).text();
  assert.match(page, /src="\/api\/artifact\/shot\.jpg\?root=far"/);
  assert.match(page, /href="\/api\/artifact\/clip\.mp4\?root=far"/);
  const raw = await (await get('notes.md', '?root=far')).text();
  assert.equal(
    raw,
    '# notes\n\n![shot](/api/artifact/shot.jpg?root=far)\n\n[film](/api/artifact/clip.mp4?root=far)\n'
  );
});

test("far's svg links carry far; far's film still answers ranges", async () => {
  const svg = await (await get('pic.svg', '?root=far')).text();
  assert.match(svg, /href="\/api\/artifact\/shot\.jpg\?root=far"/);
  const res = await get('clip.mp4', '?root=far', { range: 'bytes=0-3' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), `bytes 0-3/${farFiles['clip.mp4'].length}`);
  assert.equal(await res.text(), 'not ');
});

test("far's sealed live page loads as its frame (one read of the body) with links carrying far", async () => {
  const res = await get('view.live.html', '?root=far&sealed=1', {
    'sec-fetch-dest': 'iframe',
    accept: 'text/html',
  });
  assert.equal(res.status, 200);
  const t = await res.text();
  assert.match(t, /<img src="\/api\/artifact\/shot\.jpg\?root=far">/);
  assert.match(t, /document\.title="\/api\/artifact\/x\.json\?root=far"/);
  // the seal hashes the scripts of the text it serves
  const script = /<script>([\s\S]*?)<\/script>/.exec(t)[1];
  const sha = createHash('sha256').update(script).digest('base64');
  assert.ok(res.headers.get('content-security-policy').includes(`'sha256-${sha}'`));
});

test("the home root's own report is served as it is", async () => {
  const t = await (await get('home.html', '?plain=1', frame)).text();
  assert.equal(t, '<img src="/api/artifact/a.jpg"><img src="b.jpg">');
});
