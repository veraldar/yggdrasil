// Sealed live artifacts: serving rules + the shelf's fingerprints.
// Run: node --test lib/live-artifact.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'live-artifact-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';
const PAGE = '<!doctype html><script>window.__ran=1</script><noscript>poster</noscript>';
writeFileSync(path.join(dir, 'cube.live.html'), PAGE);
writeFileSync(path.join(dir, 'plain.html'), PAGE);
writeFileSync(path.join(dir, 'evil.js'), 'window.__pwn=1');
after(() => rmSync(dir, { recursive: true, force: true }));

const route = await import('../app/api/artifact/[name]/route.ts');
const { SHELF } = await import('./artifact-shelf.ts');
const { sealedCsp, pageHashes, envelopeCsp } = await import('./live-artifact.ts');
const ENVELOPE_CSP = envelopeCsp('cube.live.html', 'hub.test');
const SEALED_CSP = sealedCsp(PAGE);
const sha = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;

const get = (name, headers = {}, query = '') =>
  route.GET(new Request(`https://hub.test/api/artifact/${name}${query}`, { headers }), {
    params: Promise.resolve({ name }),
  });
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html,*/*;q=0.8', 'x-forwarded-host': 'hub.test' };

test('shelf fingerprints match the files on disk', () => {
  assert.ok(SHELF.length >= 2);
  for (const s of SHELF) {
    const b = readFileSync(new URL(`../public/shelf/${s.file}`, import.meta.url));
    assert.equal(s.sha384, 'sha384-' + createHash('sha384').update(b).digest('base64'), s.file);
  }
});

test('the seal: sandbox without allow-same-origin, no network, scripts only inline or by shelf hash', () => {
  assert.match(SEALED_CSP, /^sandbox allow-scripts;/);
  assert.ok(!SEALED_CSP.includes('allow-same-origin'));
  assert.match(SEALED_CSP, /default-src 'none'/);
  assert.match(SEALED_CSP, /frame-src 'none'/);
  const script = SEALED_CSP.split('; ').find((d) => d.startsWith('script-src'));
  assert.ok(!script.includes("'self'") && !script.includes('http') && !script.includes('*'));
  assert.ok(!script.includes("'unsafe-inline'") && !script.includes("'unsafe-eval'"));
  assert.ok(script.includes(sha('window.__ran=1')), 'the page\'s own inline script is named by hash');
  for (const s of SHELF) assert.ok(script.includes(`'${s.sha384}'`));
  assert.ok(!/connect-src[^;]*('self'|http|\*)/.test(SEALED_CSP));
});

test('inline code is named by hash: scripts, handlers, CRLF; data blocks and src scripts are not', () => {
  const h = pageHashes(
    '<script>a()</script><script type="module">b()</script><script src="/x.js"></script>' +
      '<script type="application/json">{"k":1}</script><script>\r\nc()\r\n</script>' +
      '<button onclick="go(&quot;x&quot;)" onmouseover=\'m()\'>'
  );
  assert.deepEqual(h.scripts, [sha('a()'), sha('b()'), sha('\nc()\n')]);
  assert.deepEqual(h.handlers, [sha('go("x")'), sha('m()')]);
  const csp = sealedCsp('<button onclick="go()">');
  assert.match(csp, /script-src-attr 'unsafe-hashes' 'sha256-/);
  assert.match(sealedCsp(PAGE), /script-src-attr 'none'/);
});

test('document load of a .live.html: the envelope, not the file', async () => {
  const res = await get('cube.live.html', DOC);
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /<iframe sandbox="allow-scripts"[^>]*src="\/api\/artifact\/cube\.live\.html\?sealed=1"/);
  assert.ok(!body.includes('__ran'));
  assert.equal(res.headers.get('content-security-policy'), ENVELOPE_CSP); // Request host = hub.test
  assert.match(ENVELOPE_CSP, /frame-src https:\/\/hub\.test\/api\/artifact\/cube\.live\.html http:\/\/hub\.test\/api\/artifact\/cube\.live\.html;/);
  assert.ok(!ENVELOPE_CSP.includes("'self'") || ENVELOPE_CSP.includes("font-src 'self'"));
  assert.match(envelopeCsp('a.live.html', null), /frame-src 'self'/);
  assert.match(envelopeCsp('a.live.html', 'x; script-src *'), /frame-src 'self'/); // a hostile Host header
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('envelope keeps the query, escaped', async () => {
  const res = await get('cube.live.html', DOC, '?session=a%22b&x=1');
  const body = await res.text();
  assert.match(body, /src="\/api\/artifact\/cube\.live\.html\?session=a%22b&amp;x=1&amp;sealed=1"/);
});

test('the frame load (dest iframe, or ?sealed=1) gets the file with the seal', async () => {
  for (const [h, q] of [
    [{ 'sec-fetch-dest': 'iframe', accept: 'text/html' }, ''],
    [{ accept: 'text/html,*/*' }, '?sealed=1'],
    [{ accept: '*/*' }, ''],
  ]) {
    const res = await get('cube.live.html', h, q);
    assert.equal(await res.text(), PAGE);
    assert.equal(res.headers.get('content-security-policy'), SEALED_CSP);
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('an explicit document load is an envelope even with ?sealed=1 (the page is never top-level)', async () => {
  const body = await (await get('cube.live.html', DOC, '?sealed=1')).text();
  assert.match(body, /<iframe sandbox="allow-scripts"/);
});

test('through the pinned tunnel the SW stamps x-bifrost-dest', async () => {
  const env = await (await get('cube.live.html', { 'x-bifrost-dest': 'document' })).text();
  assert.match(env, /<iframe/);
  const fr = await get('cube.live.html', { 'x-bifrost-dest': 'iframe', accept: 'text/html' });
  assert.equal(await fr.text(), PAGE);
});

test('normal artifacts are unchanged (plus nosniff)', async () => {
  const doc = await get('plain.html', DOC);
  assert.equal(await doc.text(), PAGE);
  assert.equal(doc.headers.get('content-security-policy'), 'sandbox allow-same-origin');
  const fr = await get('plain.html', { 'sec-fetch-dest': 'iframe', accept: 'text/html' });
  assert.equal(fr.headers.get('content-security-policy'), null);
  for (const r of [doc, fr, await get('evil.js', { accept: '*/*' })])
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});
