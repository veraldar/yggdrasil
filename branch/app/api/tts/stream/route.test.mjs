// The TTS route passes the piece-mark ask (frames) to the Mac's door, the door's framing header back, and
// counts only PCM bytes in its metrics; only words go to the voice (no feeling, no cut points: spec rev 4);
// an old door / an old phone: today's bytes, untouched.
// Run: node --test app/api/tts/stream/route.test.mjs   (a fake door on loopback; never the live :8001)
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (spec.startsWith('@/lib/')) return next(new URL(`../../../../lib/${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const frame = (t, p) => {
  const h = Buffer.alloc(5);
  h[0] = t;
  h.writeUInt32LE(p.length, 1);
  return Buffer.concat([h, p]);
};
const PCM = Buffer.from(Array.from({ length: 4800 }, (_, k) => k & 255));
const FRAMED = Buffer.concat([
  frame(3, Buffer.from(JSON.stringify({ i: 0, charStart: 0, charEnd: 18, sample: 0, via: 'cpu' }))),
  frame(1, PCM.subarray(0, 2400)),
  frame(3, Buffer.from(JSON.stringify({ i: 1, charStart: 19, charEnd: 34, sample: 1200, via: 'cpu' }))),
  frame(1, PCM.subarray(2400)),
]);

let seen = [];
let door = { framed: true };
const up = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  const body = JSON.parse(b);
  seen.push(body);
  const framed = door.framed && body.frames === true;
  const h = { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000' };
  if (framed) h['X-Tts-Framing'] = 'v1';
  res.writeHead(200, h);
  const out = framed ? FRAMED : PCM;
  for (let k = 0; k < out.length; k += 1001) {
    res.write(out.subarray(k, k + 1001)); // split mid-frame: the metrics parser must not care
    await new Promise((r) => setTimeout(r, 1));
  }
  res.end();
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
process.env.SPEACHES_URL = `http://127.0.0.1:${up.address().port}`;
// the route writes its metrics under cwd/.diag: keep them out of the tree
const scratch = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'tts-route-test-'));
const cwd = process.cwd();
process.chdir(scratch);
const { POST } = await import('./route.ts');
const call = (body) => POST(new Request('http://x/api/tts/stream', { method: 'POST', body: JSON.stringify(body) }));
const SEGS = [
  { charStart: 0, emo: null, mood: null },
  { charStart: 19, emo: 'proud', mood: 'done' },
];
const TEXT = 'The build is done. All tests pass.';
const metrics = [];
const log = console.log;
console.log = (...a) => (String(a[0]).startsWith('[tts-metrics]') ? metrics.push(JSON.parse(String(a[0]).slice(14))) : log(...a));

test('frames reach the door; its framing header and bytes come back untouched; metrics count PCM only', async () => {
  seen = [];
  door = { framed: true };
  const r = await call({ text: TEXT, lang: 'en', frames: true, sid: 's1' });
  assert.equal(r.headers.get('X-Tts-Framing'), 'v1');
  assert.equal(r.headers.get('X-Sample-Rate'), '24000');
  const got = Buffer.from(await r.arrayBuffer());
  assert.ok(got.equals(FRAMED), 'the framed bytes pass through byte for byte');
  assert.equal(seen[0].segments, undefined);
  assert.equal(seen[0].frames, true);
  assert.equal(seen[0].input, TEXT);
  await new Promise((r) => setTimeout(r, 20));
  const m = metrics.find((x) => x.sid === 's1');
  assert.equal(m.bytes, PCM.length, 'PCM payload bytes only (no frame headers, no piece JSON)');
  assert.equal(m.audioSec, +(PCM.length / 48000).toFixed(2));
  assert.equal(m.framed, 1);
  assert.equal(m.pieces, 2);
});

test('French: frames goes on with the French voice', async () => {
  seen = [];
  door = { framed: true };
  const r = await call({ text: TEXT, lang: 'fr', frames: true });
  assert.equal(r.headers.get('X-Tts-Framing'), 'v1');
  await r.arrayBuffer();
  assert.equal(seen[0].frames, true);
  assert.equal(seen[0].segments, undefined);
  assert.equal(seen[0].lang_code, 'french');
});

test('an old door ignores frames: no header, raw PCM, metrics as today', async () => {
  seen = [];
  door = { framed: false };
  const r = await call({ text: TEXT, lang: 'en', frames: true, segments: SEGS, sid: 's3' });
  assert.equal(r.headers.get('X-Tts-Framing'), null);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(PCM));
  await new Promise((r) => setTimeout(r, 20));
  const m = metrics.find((x) => x.sid === 's3');
  assert.equal(m.bytes, PCM.length);
  assert.equal(m.framed, undefined);
});

test('an old phone (no frames): the door gets today\'s request, byte for byte the same keys', async () => {
  seen = [];
  door = { framed: true };
  const r = await call({ text: TEXT, lang: 'en', segments: SEGS });
  assert.equal(r.headers.get('X-Tts-Framing'), null);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(PCM));
  assert.deepEqual(Object.keys(seen[0]).sort(), [
    'input',
    'lang_code',
    'model',
    'repetition_penalty',
    'streaming_interval',
    'temperature',
    'top_k',
    'voice',
  ]);
});

test('a worn skin look\'s voice and speed reach the door (English only); anything that is not a plain voice id is the app\'s own', async () => {
  seen = [];
  door = { framed: true };
  let r = await call({ text: TEXT, lang: 'en', voice: 'am_onyx', speed: 0.95 });
  await r.arrayBuffer();
  assert.equal(seen[0].voice, 'am_onyx');
  assert.equal(seen[0].speed, 0.95);
  seen = [];
  r = await call({ text: TEXT, lang: 'en', voice: 'af_heart' });
  await r.arrayBuffer();
  assert.equal(seen[0].voice, 'af_heart');
  assert.equal(seen[0].speed, undefined, 'no speed asked: none sent');
  seen = [];
  r = await call({ text: TEXT, lang: 'en', voice: '../../etc/passwd', speed: 9 });
  await r.arrayBuffer();
  assert.notEqual(seen[0].voice, '../../etc/passwd');
  assert.equal(seen[0].speed, undefined, 'a speed outside 0.5..2 is dropped');
  seen = [];
  r = await call({ text: TEXT, lang: 'fr', voice: 'am_onyx', speed: 1.2 });
  await r.arrayBuffer();
  assert.notEqual(seen[0].voice, 'am_onyx', 'French keeps its own voice');
  assert.equal(seen[0].speed, undefined);
});

test('cut points from an older phone never reach the door (the Mac cuts its own pieces only)', async () => {
  seen = [];
  door = { framed: true };
  const r = await call({ text: TEXT, lang: 'en', frames: true, segments: SEGS, feel: 'x' });
  await r.arrayBuffer();
  assert.equal(seen[0].frames, true);
  assert.equal(seen[0].segments, undefined);
  assert.equal(seen[0].feel, undefined);
});

test.after(() => {
  up.close();
  console.log = log;
  process.chdir(cwd);
  fs.rmSync(scratch, { recursive: true, force: true });
});
