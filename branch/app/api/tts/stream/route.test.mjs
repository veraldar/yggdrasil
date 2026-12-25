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

/** a generation that takes `door.slow` ms to its first byte; one at a time — a second one resets the
 *  first, as the Mac's door does. gens: what became of each. */
let gens = [];
let running = null;
async function slowGen(body, res) {
  const g = { text: body.input, at: Date.now(), end: '' };
  gens.push(g);
  if (running) {
    running.g.end = 'reset';
    running.res.destroy();
  }
  running = { g, res };
  res.on('close', () => {
    g.end ||= res.writableFinished ? 'done' : 'aborted';
    if (running?.g === g) running = null;
  });
  await new Promise((r) => setTimeout(r, door.slow));
  if (g.end) return;
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000' });
  res.write(PCM);
  await new Promise((r) => setTimeout(r, door.body || 0));
  if (!g.end) res.end();
}

let seen = [];
let door = { framed: true };
const up = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  const body = JSON.parse(b);
  seen.push(body);
  if (door.slow) return slowGen(body, res);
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
const { POST, DELETE } = await import('./route.ts');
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

// ---- one speech asked for twice (12-25 16:36): the phone's worker sends a second copy over the
// trunk's TLS when its pinned channel is lost — same x-bifrost-idem, x-bifrost-try 2 ----------------
const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
function ask(text, { id, attempt } = {}) {
  const ac = new AbortController();
  const t0 = Date.now();
  const headers = { ...(id ? { 'x-bifrost-idem': id } : {}), ...(attempt ? { 'x-bifrost-try': String(attempt) } : {}) };
  const out = { ac, firstMs: 0, status: 0, bytes: 0, err: '' };
  out.end = (async () => {
    try {
      const r = await POST(
        new Request('http://x/api/tts/stream', { method: 'POST', headers, body: JSON.stringify({ text, lang: 'en' }), signal: ac.signal })
      );
      out.status = r.status;
      for await (const c of r.body) {
        out.firstMs ||= Date.now() - t0;
        out.bytes += c.length;
      }
    } catch (e) {
      out.err = String(e);
    }
    return out;
  })();
  return out;
}
const ms = (n) => new Promise((r) => setTimeout(r, n));
const until = async (f) => {
  for (let i = 0; i < 100 && !f(); i++) await ms(10);
};
const fresh = (d) => {
  gens = [];
  door = d;
};
const ends = () => gens.map((g) => [g.text, g.end]);

test('(c) a second copy (same id) during the synthesis takes over: the first is aborted, it does not wait', async () => {
  fresh({ slow: 500 });
  const id = `${ID}1`;
  const one = ask('twice', { id });
  await ms(300);
  const two = ask('twice', { id, attempt: 2 });
  await Promise.all([one.end, two.end]);
  await until(() => gens.every((g) => g.end));
  assert.deepEqual(ends(), [['twice', 'aborted'], ['twice', 'done']]);
  assert.equal(one.status, 409);
  assert.equal(two.bytes, PCM.length);
  assert.ok(two.firstMs < 700, `the second copy's first byte after ${two.firstMs} ms (its own 500)`);
});

test('(c) the first copy already streams its body: aborted too, the second starts at once', async () => {
  fresh({ slow: 50, body: 2_000 });
  const id = `${ID}2`;
  const one = ask('streaming', { id });
  await until(() => one.bytes > 0);
  const two = ask('streaming', { id, attempt: 2 });
  await until(() => two.bytes > 0);
  assert.ok(two.firstMs < 300, `${two.firstMs} ms`);
  assert.equal(gens[0].end, 'aborted');
  await Promise.all([one.end, two.end]);
  assert.equal(gens[1].end, 'done');
});

test('(c) a copy of a queued speech takes its place: the one ahead is not reset, the one behind stays behind', async () => {
  fresh({ slow: 200 });
  const id = `${ID}3`;
  const x = ask('ahead');
  await ms(20);
  const one = ask('mine', { id });
  await ms(20);
  const y = ask('behind');
  await ms(20);
  const two = ask('mine', { id, attempt: 2 });
  await Promise.all([x.end, one.end, y.end, two.end]);
  await until(() => gens.every((g) => g.end));
  assert.deepEqual(ends(), [['ahead', 'done'], ['mine', 'done'], ['behind', 'done']]);
  assert.equal(one.status, 409);
});

test('(c) the first copy arrives late (it sat in a stalled channel): it does not take the speech back', async () => {
  fresh({ slow: 200 });
  const id = `${ID}4`;
  const two = ask('late', { id, attempt: 2 });
  await ms(50);
  const one = ask('late', { id });
  await Promise.all([one.end, two.end]);
  const again = ask('late', { id }); // and not after the end either
  await again.end;
  assert.equal(one.status, 409);
  assert.equal(again.status, 409);
  assert.deepEqual(ends(), [['late', 'done']]);
  assert.equal(two.bytes, PCM.length);
});

test('(c) different ids, and no id at all, still queue: one after the other, none reset', async () => {
  fresh({ slow: 150 });
  const all = [ask('A', { id: `${ID}5` }), ask('B', { id: `${ID}6`, attempt: 2 }), ask('C'), ask('C')];
  await Promise.all(all.map((a) => a.end));
  await until(() => gens.every((g) => g.end));
  assert.deepEqual(ends(), [['A', 'done'], ['B', 'done'], ['C', 'done'], ['C', 'done']]);
});

test('(d) stop: a running copy frees the slot at once; a queued one lets nobody past the one ahead', async () => {
  fresh({ slow: 400 });
  const a = ask('A', { id: `${ID}7` });
  await ms(50);
  const b = ask('B', { id: `${ID}8` });
  await ms(20);
  const c = ask('C');
  await ms(20);
  b.ac.abort(); // queued: its place goes to C only when A is through
  await a.end;
  await ms(20);
  c.ac.abort(); // running: the next one starts at once
  const d = ask('D');
  await d.end;
  await until(() => gens.every((g) => g.end));
  assert.deepEqual(ends(), [['A', 'done'], ['C', 'aborted'], ['D', 'done']]);
  assert.ok(d.firstMs < 600, `${d.firstMs} ms`);
});

test('(d) given up by id (DELETE; the hang-up itself is not heard): running, queued, and still on its way', async () => {
  const drop = (id) => DELETE(new Request('http://x/api/tts/stream', { method: 'DELETE', headers: { 'x-bifrost-idem': id } }));
  fresh({ slow: 400 });
  const a = ask('A', { id: `${ID}a` });
  await ms(30);
  const b = ask('B', { id: `${ID}b` });
  await ms(30);
  const c = ask('C', { id: `${ID}c` });
  await ms(30);
  assert.equal((await drop(`${ID}b`)).status, 204); // queued
  const t0 = Date.now();
  await drop(`${ID}a`); // running
  await c.end;
  assert.ok(Date.now() - t0 < 600, 'C starts at once');
  await Promise.all([a.end, b.end]);
  await drop(`${ID}d`); // its copy is still stuck in a channel
  const d = ask('D', { id: `${ID}d`, attempt: 2 });
  await d.end;
  await until(() => gens.every((g) => g.end));
  assert.deepEqual(ends(), [['A', 'aborted'], ['C', 'done']]);
  assert.deepEqual([a.status, b.status, d.status], [409, 409, 409]);
  await drop(`${ID}c`); // done already: nothing to do
  assert.equal((await drop('')).status, 400);
});

test.after(() => {
  up.closeAllConnections();
  up.close();
  console.log = log;
  process.chdir(cwd);
  fs.rmSync(scratch, { recursive: true, force: true });
});
