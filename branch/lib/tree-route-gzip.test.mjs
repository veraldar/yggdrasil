// GET /api/tree goes out gzipped. 12-25: 1.25 MB of JSON per fetch, 136 fetches = 36 % of the day's
// bytes on the phone's pinned channel; every answer asked beside it waited (owner: "the trunk is slow").
// Run: node --test lib/tree-route-gzip.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { gunzipSync } from 'node:zlib';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

/** `n` sessions as the brain's /tree gives them: a card each, about 1.4 KB a row */
const rowsOf = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `ses_${((i * 2654435761) % 2 ** 32).toString(16)}${i}`,
    title: `fix — the session number ${i}`,
    parentID: i ? `ses_parent${i % 17}` : null,
    agent: 'fix',
    card: { status: 'done', goal: `é ${i} `.repeat(40), next: `step ${i * 7919} `.repeat(70) },
    archived: false,
    busy: false,
  }));

let answer = { status: 200, body: [] };
const brain = createServer((req, res) => {
  res.statusCode = req.url === '/tree' ? answer.status : 404;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(answer.body));
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => brain.close());

const route = await import('../app/api/tree/route.ts');
const PHONE = 'gzip, deflate, br, zstd';
const get = (enc) =>
  route.GET(
    new Request('https://hub.test/api/tree', { headers: enc ? { 'accept-encoding': enc } : {} })
  );
const bytes = async (r) => Buffer.from(await r.arrayBuffer());

test('a phone gets the tree gzipped, and it is the same tree', async () => {
  const rows = rowsOf(865);
  answer = { status: 200, body: rows };
  const r = await get(PHONE);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.match(r.headers.get('vary') || '', /accept-encoding/i);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const b = await bytes(r);
  assert.ok(b.length < JSON.stringify(rows).length / 2, `${b.length} B`);
  assert.deepEqual(JSON.parse(gunzipSync(b)), rows);
});

test('a tree over 2 MB is still gzipped: the one that needs it most', async () => {
  const rows = rowsOf(3000);
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > 2 * 1024 * 1024);
  answer = { status: 200, body: rows };
  const r = await get(PHONE);
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.deepEqual(JSON.parse(gunzipSync(await bytes(r))), rows);
});

test('a caller that takes no gzip gets plain JSON', async () => {
  const rows = rowsOf(865);
  answer = { status: 200, body: rows };
  for (const enc of ['', 'gzip;q=0, br']) {
    const r = await get(enc);
    assert.equal(r.headers.get('content-encoding'), null, enc);
    assert.deepEqual(JSON.parse(await bytes(r)), rows);
  }
});

test('the answers around it stay: not a list → [], a brain without /tree → 502', async () => {
  answer = { status: 200, body: { not: 'a list' } };
  const odd = await get(PHONE);
  assert.equal(odd.status, 200);
  assert.deepEqual(await odd.json(), []);
  answer = { status: 404, body: { error: 'no such route' } };
  const no = await get(PHONE);
  assert.equal(no.status, 502);
  assert.ok((await no.json()).error);
});
