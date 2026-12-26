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

/** a held door (`door.held`): a generation makes its first sound at g.speak() and ends at g.finish(), so
 *  the test says what happens when and no load on the box can reorder it. One at a time — a second one
 *  resets the first, as the Mac's door did (10-03). gens: what became of each, `end`:
 *    done     the door sent it whole
 *    aborted  the route had ended it before it asked for the next one
 *    reset    the route asked for the next one while this one was still wanted: the mutual kill
 *  "reset" is decided when the route SENDS the next request (calls, below), not when the door gets it:
 *  an abort closes one connection and the next request opens another, and nothing orders the two at the
 *  door. When it reads the new request first it cuts a generation nobody waits for any more — harmless. */
let gens = [];
let running = null;
async function heldGen(g, res) {
  gens.push(g);
  running?.destroy();
  running = res;
  const spoken = new Promise((r) => (g.speak = r));
  const finished = new Promise((r) => (g.finish = r));
  const closed = new Promise((r) => res.on('close', r));
  void closed.then(() => {
    g.end ||= 'aborted';
    if (running === res) running = null;
  });
  await Promise.race([spoken, closed]);
  if (g.end || res.destroyed) return;
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000' });
  res.write(PCM);
  await Promise.race([finished, closed]);
  if (g.end || res.destroyed) return;
  g.end = 'done'; // before its last byte leaves: the route may ask for the next one as soon as it reads it
  running = null;
  res.end();
}

/** every request the route sends to the door, with the signal it can end it by */
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  for (const c of calls) if (!c.g.end && !c.signal.aborted) c.g.end = 'reset';
  const g = { text: JSON.parse(init.body).input, end: '' };
  calls.push({ g, signal: init.signal });
  return realFetch(url, { ...init, headers: { ...init.headers, 'x-call': String(calls.length - 1) } });
};

let seen = [];
let door = { framed: true };
const up = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  const body = JSON.parse(b);
  seen.push(body);
  if (door.held) return heldGen(calls[req.headers['x-call']].g, res);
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
process.env.OPENCODE_URL = 'http://127.0.0.1:9'; // no brain: nobody chose a voice (voice-per-root.test.mjs has one)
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
  const headers = { ...(id ? { 'x-bifrost-idem': id } : {}), ...(attempt ? { 'x-bifrost-try': String(attempt) } : {}) };
  const out = { ac, status: 0, bytes: 0, err: '' };
  out.end = (async () => {
    try {
      const r = await POST(
        new Request('http://x/api/tts/stream', { method: 'POST', headers, body: JSON.stringify({ text, lang: 'en' }), signal: ac.signal })
      );
      out.status = r.status;
      for await (const c of r.body) {
        out.bytes += c.length;
      }
    } catch (e) {
      out.err = String(e);
    }
    return out;
  })();
  return out;
}
/** what the route does without waiting for anything outside this process is done within a few turns of the
 *  event loop, however slow the box: "at once" and "not yet" are told by turns, never by a clock */
const turns = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const until = async (what, f) => {
  for (let i = 0; i < 1000 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(f(), what);
};
const fresh = () => {
  gens = [];
  calls.length = 0;
  door = { held: true };
};
/** the i-th generation, once the door has it */
const gen = async (i) => {
  await until(`the door gets request ${i}`, () => gens.length > i);
  return gens[i];
};
const sayWhole = async (i) => {
  const g = await gen(i);
  g.speak();
  g.finish();
};
const sent = () => calls.map((c) => c.g.text);
const ends = async () => {
  await until('every generation ended', () => gens.every((g) => g.end));
  return gens.map((g) => [g.text, g.end]);
};

test('(c) a second copy (same id) during the synthesis takes over: the first is aborted, it does not wait', async () => {
  fresh();
  const id = `${ID}1`;
  const one = ask('twice', { id });
  await gen(0);
  const two = ask('twice', { id, attempt: 2 });
  await turns();
  assert.equal(calls.length, 2, 'the second copy is asked for at once');
  await sayWhole(1);
  await Promise.all([one.end, two.end]);
  assert.deepEqual(await ends(), [['twice', 'aborted'], ['twice', 'done']]);
  assert.equal(one.status, 409);
  assert.equal(two.bytes, PCM.length);
});

test('(c) the first copy already streams its body: aborted too, the second starts at once', async () => {
  fresh();
  const id = `${ID}2`;
  const one = ask('streaming', { id });
  (await gen(0)).speak();
  await until('the first copy streams', () => one.bytes > 0);
  const two = ask('streaming', { id, attempt: 2 });
  await turns();
  assert.equal(calls.length, 2, 'the second copy is asked for at once');
  await sayWhole(1);
  await Promise.all([one.end, two.end]);
  assert.deepEqual(await ends(), [['streaming', 'aborted'], ['streaming', 'done']]);
  assert.equal(two.bytes, PCM.length);
});

test('(c) a copy of a queued speech takes its place: the one ahead is not reset, the one behind stays behind', async () => {
  fresh();
  const id = `${ID}3`;
  const x = ask('ahead');
  await gen(0);
  const one = ask('mine', { id });
  await turns();
  const y = ask('behind');
  await turns();
  const two = ask('mine', { id, attempt: 2 });
  await turns();
  assert.deepEqual(sent(), ['ahead'], 'nobody passes the one ahead');
  await sayWhole(0);
  await sayWhole(1);
  await sayWhole(2);
  await Promise.all([x.end, one.end, y.end, two.end]);
  assert.deepEqual(await ends(), [['ahead', 'done'], ['mine', 'done'], ['behind', 'done']]);
  assert.equal(one.status, 409);
});

test('(c) the first copy arrives late (it sat in a stalled channel): it does not take the speech back', async () => {
  fresh();
  const id = `${ID}4`;
  const two = ask('late', { id, attempt: 2 });
  await gen(0);
  const one = ask('late', { id });
  await one.end;
  await sayWhole(0);
  await two.end;
  const again = ask('late', { id }); // and not after the end either
  await again.end;
  assert.equal(one.status, 409);
  assert.equal(again.status, 409);
  assert.deepEqual(await ends(), [['late', 'done']]);
  assert.equal(two.bytes, PCM.length);
});

test('(c) different ids, and no id at all, still queue: one after the other, none reset', async () => {
  fresh();
  const all = [ask('A', { id: `${ID}5` }), ask('B', { id: `${ID}6`, attempt: 2 }), ask('C'), ask('C')];
  for (let i = 0; i < all.length; i++) {
    const g = await gen(i);
    g.speak();
    await until('it streams', () => all[i].bytes > 0);
    await turns();
    assert.equal(calls.length, i + 1, 'the next one waits for the end of the body, not for its start');
    g.finish();
  }
  await Promise.all(all.map((a) => a.end));
  assert.deepEqual(await ends(), [['A', 'done'], ['B', 'done'], ['C', 'done'], ['C', 'done']]);
});

test('(d) stop: a running copy frees the slot at once; a queued one lets nobody past the one ahead', async () => {
  fresh();
  const a = ask('A', { id: `${ID}7` });
  await gen(0);
  const b = ask('B', { id: `${ID}8` });
  await turns();
  const c = ask('C');
  await turns();
  b.ac.abort(); // queued: its place goes to C only when A is through
  await turns();
  assert.deepEqual(sent(), ['A'], 'nobody passes A');
  await sayWhole(0);
  await a.end;
  await gen(1);
  c.ac.abort(); // running: the next one starts at once
  const d = ask('D');
  await turns();
  assert.deepEqual(sent(), ['A', 'C', 'D'], 'D is asked for at once');
  await sayWhole(2);
  await d.end;
  assert.deepEqual(await ends(), [['A', 'done'], ['C', 'aborted'], ['D', 'done']]);
  assert.equal(d.bytes, PCM.length);
});

test('(d) given up by id (DELETE; the hang-up itself is not heard): running, queued, and still on its way', async () => {
  const drop = (id) => DELETE(new Request('http://x/api/tts/stream', { method: 'DELETE', headers: { 'x-bifrost-idem': id } }));
  fresh();
  const a = ask('A', { id: `${ID}a` });
  await gen(0);
  const b = ask('B', { id: `${ID}b` });
  await turns();
  const c = ask('C', { id: `${ID}c` });
  await turns();
  assert.equal((await drop(`${ID}b`)).status, 204); // queued
  await turns();
  assert.deepEqual(sent(), ['A'], 'nobody passes A');
  await drop(`${ID}a`); // running
  await turns();
  assert.deepEqual(sent(), ['A', 'C'], 'C is asked for at once');
  await sayWhole(1);
  await Promise.all([a.end, b.end, c.end]);
  await drop(`${ID}d`); // its copy is still stuck in a channel
  const d = ask('D', { id: `${ID}d`, attempt: 2 });
  await d.end;
  assert.deepEqual(await ends(), [['A', 'aborted'], ['C', 'done']]);
  assert.deepEqual([a.status, b.status, d.status], [409, 409, 409]);
  await drop(`${ID}c`); // done already: nothing to do
  assert.equal((await drop('')).status, 400);
});

test.after(() => {
  globalThis.fetch = realFetch;
  up.closeAllConnections();
  up.close();
  console.log = log;
  process.chdir(cwd);
  fs.rmSync(scratch, { recursive: true, force: true });
});
