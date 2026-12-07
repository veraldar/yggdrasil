// Artifact route byte ranges for audio/video: a phone's <video> asks for ranges
// (iOS Safari probes `Range: bytes=0-1` and plays nothing that is not a 206 with
// Content-Range; Chromium needs ranges to reach an mp4 whose moov atom sits at the end,
// like the Mac's wan22 renders). Local files and another root's files (?root=…&session=…,
// the brain fetches them) answer the same way.
// Run: node --test lib/artifact-route-range.test.mjs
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

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-route-range-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';

// 5000 distinct-ish bytes: a wrong slice shows up as a wrong byte
const clip = Buffer.alloc(5000);
for (let i = 0; i < clip.length; i++) clip[i] = (i * 7 + 3) & 0xff;
writeFileSync(path.join(dir, 'clip.mp4'), clip);
writeFileSync(path.join(dir, 'tone.mp3'), clip.subarray(0, 300));
writeFileSync(
  path.join(dir, 'probe.png'),
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
);

// the brain: names itself 'home'; the file of root 'far' comes by hash
const far = Buffer.from(clip.subarray(0, 3000).map((b) => b ^ 0x5a));
const farHash = createHash('sha256').update(far).digest('hex');
const brain = createServer((req, res) => {
  if (req.url === '/root') return res.end(JSON.stringify({ name: 'home' }));
  if (req.url === '/file/artifact' && req.method === 'POST') {
    return res.end(JSON.stringify({ hash: farHash, root: 'far' }));
  }
  if (req.url === `/file/${farHash}?root=far`) {
    res.setHeader('content-type', 'application/octet-stream');
    return res.end(far);
  }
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

function get(name, headers = {}, query = '') {
  return route.GET(new Request(`https://hub.test/api/artifact/${name}${query}`, { headers }), {
    params: Promise.resolve({ name }),
  });
}

const body = async (res) => Buffer.from(await res.arrayBuffer());

test('mp4 with Range: bytes=0-1023 → 206, Content-Range, the right bytes, video/mp4', async () => {
  const res = await get('clip.mp4', { range: 'bytes=0-1023' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-range'), 'bytes 0-1023/5000');
  assert.equal(res.headers.get('content-length'), '1024');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(await body(res), clip.subarray(0, 1024));
});

test("iOS Safari's probe bytes=0-1 → 206 with two bytes", async () => {
  const res = await get('clip.mp4', { range: 'bytes=0-1' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 0-1/5000');
  assert.deepEqual(await body(res), clip.subarray(0, 2));
});

test('open-ended, suffix and over-long ranges', async () => {
  let res = await get('clip.mp4', { range: 'bytes=4000-' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 4000-4999/5000');
  assert.deepEqual(await body(res), clip.subarray(4000));

  // the moov atom at the end: a player asks for the tail
  res = await get('clip.mp4', { range: 'bytes=-100' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 4900-4999/5000');
  assert.deepEqual(await body(res), clip.subarray(4900));

  res = await get('clip.mp4', { range: 'bytes=4990-999999' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 4990-4999/5000');
  assert.deepEqual(await body(res), clip.subarray(4990));
});

test('a range past the end → 416 with bytes */size', async () => {
  for (const range of ['bytes=5000-', 'bytes=6000-7000', 'bytes=10-5']) {
    const res = await get('clip.mp4', { range });
    assert.equal(res.status, 416, range);
    assert.equal(res.headers.get('content-range'), 'bytes */5000', range);
  }
});

test('no Range → 200, the whole file, Accept-Ranges advertised', async () => {
  const res = await get('clip.mp4');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('content-length'), '5000');
  assert.deepEqual(await body(res), clip);
});

test('audio ranges too; a non-media file ignores Range (200, unchanged)', async () => {
  let res = await get('tone.mp3', { range: 'bytes=100-199' });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 100-199/300');
  assert.deepEqual(await body(res), clip.subarray(100, 200));

  res = await get('probe.png', { range: 'bytes=0-1' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-range'), null);
});

test("another root's mp4 (?root=far&session=…, brought by the brain) → 206 with its bytes", async () => {
  const q = '?root=far&session=ses_abc';
  let res = await get('far.mp4', { range: 'bytes=0-1023' }, q);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('x-artifact-source'), 'far');
  assert.equal(res.headers.get('content-range'), 'bytes 0-1023/3000');
  assert.deepEqual(await body(res), far.subarray(0, 1024));

  res = await get('far.mp4', { range: 'bytes=-50' }, q);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 2950-2999/3000');
  assert.deepEqual(await body(res), far.subarray(2950));
});
