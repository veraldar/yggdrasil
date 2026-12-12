// Artifact route Content-Security-Policy rules: SVG artifacts must be as
// script-free as HTML/md artifacts (`sandbox allow-same-origin`), while HTML
// and md headers stay unchanged (HTML iframe loads stay free of CSP so the
// door's sandbox="allow-scripts" film keeps working).
// Run: node --test lib/artifact-route-csp.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-route-csp-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';

writeFileSync(
  path.join(dir, 'probe.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__pwn=1</script><rect width="10" height="10"/></svg>'
);
writeFileSync(
  path.join(dir, 'probe.html'),
  '<!doctype html><html><body><script>window.__pwn=1</script><h1>hi</h1></body></html>'
);
writeFileSync(path.join(dir, 'probe.md'), '# Heading\n\nhello\n');
writeFileSync(path.join(dir, 'probe.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const route = await import('../app/api/artifact/[name]/route.ts');

function get(name, headers = {}) {
  return route.GET(
    new Request(`https://hub.test/api/artifact/${name}`, { headers }),
    { params: Promise.resolve({ name }) }
  );
}

test('svg top-level navigation gets sandbox allow-same-origin CSP', async () => {
  const res = await get('probe.svg', {
    'sec-fetch-dest': 'document',
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('content-security-policy'), 'sandbox allow-same-origin');
});

test('svg over pinned tunnel (x-bifrost-dest: document) gets sandbox allow-same-origin CSP', async () => {
  const res = await get('probe.svg', {
    'x-bifrost-dest': 'document',
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(res.headers.get('content-security-policy'), 'sandbox allow-same-origin');
});

test('svg embedded via iframe, object, embed, image, or bare fetch still gets sandbox allow-same-origin CSP', async () => {
  for (const headers of [
    { 'sec-fetch-dest': 'iframe', accept: 'text/html,*/*' },
    { 'sec-fetch-dest': 'object', accept: '*/*' },
    { 'sec-fetch-dest': 'embed', accept: '*/*' },
    { 'sec-fetch-dest': 'image', accept: 'image/svg+xml,image/*,*/*;q=0.8' },
    { 'sec-fetch-dest': 'empty', accept: '*/*' },
    {},
  ]) {
    const res = await get('probe.svg', headers);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    assert.equal(
      res.headers.get('content-security-policy'),
      'sandbox allow-same-origin',
      `expected CSP for headers=${JSON.stringify(headers)}`
    );
  }
});

test('regression: html document gets sandbox allow-same-origin CSP, html iframe stays without CSP', async () => {
  const docRes = await get('probe.html', {
    'sec-fetch-dest': 'document',
    accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  });
  assert.equal(docRes.status, 200);
  assert.equal(docRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(docRes.headers.get('content-security-policy'), 'sandbox allow-same-origin');

  const iframeRes = await get('probe.html', {
    'sec-fetch-dest': 'iframe',
    accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  });
  assert.equal(iframeRes.status, 200);
  assert.equal(iframeRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(iframeRes.headers.get('content-security-policy'), null);
});

test('regression: md document gets rendered HTML with sandbox allow-same-origin CSP, raw fetch stays markdown without CSP', async () => {
  const docRes = await get('probe.md', {
    'sec-fetch-dest': 'document',
    accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  });
  assert.equal(docRes.status, 200);
  assert.equal(docRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(docRes.headers.get('content-security-policy'), 'sandbox allow-same-origin');

  const rawRes = await get('probe.md', {
    'sec-fetch-dest': 'empty',
    accept: '*/*',
  });
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.equal(rawRes.headers.get('content-security-policy'), null);
});

test('regression: raster image (.png) gets no CSP header', async () => {
  const res = await get('probe.png', { 'sec-fetch-dest': 'image', accept: 'image/png,*/*' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('content-security-policy'), null);
});
