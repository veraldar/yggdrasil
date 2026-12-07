// The phone's spoken replies against the speech server the Mac has run since its 12-06 rebuild:
// oMLX on :8000 — a key on every call (401 without), no /audio/speech_stream (404), and a stream
// that is /audio/speech with stream:true sending ONE WAV header and then the PCM. The routes only
// spoke the old wrapper (no key, /audio/speech_stream, raw PCM), so every reply failed with
// "tts 500" (owner 12-07 06:51Z: "speach to txt an txt to speech not workung").
// The REAL routes (app/api/tts/stream, app/api/tts) run against a fake oMLX on a real socket.
// Run: node --test lib/speech-upstream.test.mjs
//      TTS_STREAM_ROUTE=<path to another stream route.ts> … runs T1 against that copy (A/B)
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const nextServer = createRequire(import.meta.url).resolve('next/server.js');
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next(pathToFileURL(nextServer).href, ctx);
    return next(spec, ctx);
  },
});

const KEY = ['test', 'omlx', 'key'].join('-');
const PCM = Buffer.alloc(24000 * 2); // 1 s of 24 kHz int16 with a ramp, so order errors show
for (let i = 0; i < PCM.length / 2; i++) PCM.writeInt16LE((i % 2000) - 1000, i * 2);

function wavHeader(rate, size = 0xffffffff) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(size === 0xffffffff ? size : 36 + size, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(size, 40);
  return h;
}

const seen = []; // { path, auth, body }
let mode = 'omlx'; // 'omlx' | 'wrapper'

const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  seen.push({ path: req.url, auth: req.headers.authorization || '', body });
  if (mode === 'wrapper') {
    if (req.url !== '/v1/audio/speech_stream')
      return res.writeHead(404).end('{"detail":"Not Found"}');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Sample-Rate': '22050' });
    return res.end(PCM);
  }
  // oMLX (omlx/api/audio_routes.py): the key first, then the route
  if (req.headers.authorization !== `Bearer ${KEY}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end('{"error":{"message":"Invalid API key"}}');
  }
  if (req.url !== '/v1/audio/speech') return res.writeHead(404).end('{"detail":"Not Found"}');
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    return res.end(Buffer.concat([wavHeader(24000, PCM.length), PCM]));
  }
  // one streamed WAV header (sizes unknown) split across writes, then the PCM in pieces
  res.writeHead(200, { 'Content-Type': 'audio/wav' });
  const all = Buffer.concat([wavHeader(24000), PCM]);
  for (const [a, b] of [
    [0, 7],
    [7, 30],
    [30, 1001],
    [1001, 20000],
    [20000, all.length],
  ]) {
    res.write(all.subarray(a, b));
    await new Promise((r) => setTimeout(r, 5));
  }
  res.end();
});

let base = '';
let stream;
let plain;
let up;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.SPEACHES_URL = base;
  process.env.SPEACHES_API_KEY = KEY;
  process.env.TTS_MODEL_EN = 'Kokoro-82M-bf16';
  const streamRoute = process.env.TTS_STREAM_ROUTE
    ? pathToFileURL(process.env.TTS_STREAM_ROUTE).href
    : '../app/api/tts/stream/route.ts';
  stream = await import(streamRoute);
  plain = await import('../app/api/tts/route.ts');
  up = await import('./speech-upstream.ts');
});
after(() => server.close());

const post = (route, url, json) =>
  route.POST(
    new Request(url, {
      method: 'POST',
      body: JSON.stringify(json),
      headers: { 'content-type': 'application/json' },
    })
  );

test('T1 oMLX: a spoken reply streams as raw PCM with the key (route /api/tts/stream)', async () => {
  mode = 'omlx';
  seen.length = 0;
  const res = await post(stream, 'https://hub.test/api/tts/stream', {
    text: 'Hello there.',
    lang: 'en',
    sid: 't1',
  });
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, 200, `status ${res.status}: ${got.toString().slice(0, 200)}`);
  assert.equal(res.headers.get('x-sample-rate'), '24000');
  assert.equal(got.length, PCM.length, 'the WAV header is stripped, every PCM byte arrives');
  assert.ok(got.equals(PCM), 'PCM bytes in order');
  const call = seen.find((s) => s.path === '/v1/audio/speech');
  assert.ok(call, `called /v1/audio/speech (calls: ${seen.map((s) => s.path)})`);
  assert.equal(call.auth, `Bearer ${KEY}`);
  assert.equal(call.body.stream, true);
  assert.equal(call.body.language, 'a', 'the wrapper lang_code travels as language');
  assert.equal(call.body.model, 'Kokoro-82M-bf16');
});

test('T2 the learned door: the next reply goes straight to /audio/speech', async () => {
  mode = 'omlx';
  seen.length = 0;
  const res = await post(stream, 'https://hub.test/api/tts/stream', { text: 'Again.', lang: 'en' });
  await res.arrayBuffer();
  assert.equal(res.status, 200);
  assert.deepEqual(
    seen.map((s) => s.path),
    ['/v1/audio/speech']
  );
});

test('T3 the old wrapper still works: /audio/speech_stream raw PCM passes untouched, no key sent', async () => {
  mode = 'wrapper';
  seen.length = 0;
  up.resetSpeechStreamDoor();
  const saved = process.env.SPEACHES_API_KEY;
  delete process.env.SPEACHES_API_KEY;
  try {
    const r = await up.openSpeechStream(
      base,
      { model: 'm', lang_code: 'a', input: 'hi' },
      AbortSignal.timeout(5000)
    );
    assert.equal(r.ok, true);
    assert.equal(r.via, 'wrapper');
    assert.equal(r.sampleRate, '22050');
    const got = Buffer.from(await new Response(r.body).arrayBuffer());
    assert.ok(got.equals(PCM));
    assert.deepEqual(
      seen.map((s) => [s.path, s.auth]),
      [['/v1/audio/speech_stream', '']]
    );
  } finally {
    process.env.SPEACHES_API_KEY = saved;
    up.resetSpeechStreamDoor();
  }
});

test('T4 a refused key surfaces as the upstream status (no silent PCM of an error page)', async () => {
  mode = 'omlx';
  up.resetSpeechStreamDoor();
  const saved = process.env.SPEACHES_API_KEY;
  process.env.SPEACHES_API_KEY = 'wrong';
  try {
    const r = await up.openSpeechStream(
      base,
      { model: 'm', input: 'hi' },
      AbortSignal.timeout(5000)
    );
    assert.equal(r.ok, false);
    assert.equal(r.status, 401);
    assert.match(r.detail, /Invalid API key/);
  } finally {
    process.env.SPEACHES_API_KEY = saved;
    up.resetSpeechStreamDoor();
  }
});

test('T5 /api/tts (whole WAV) sends the key and language', async () => {
  mode = 'omlx';
  seen.length = 0;
  const res = await post(plain, 'https://hub.test/api/tts', { text: 'Hello there.', lang: 'en' });
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, 200, got.toString().slice(0, 200));
  assert.equal(got.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.equal(seen[0].body.language, 'en');
});

test('T6 the WAV header parser: every split of a streamed header gives the same PCM', async () => {
  const all = Buffer.concat([wavHeader(16000), PCM.subarray(0, 100)]);
  for (let cut = 1; cut < 50; cut++) {
    const src = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(all.subarray(0, cut)));
        c.enqueue(new Uint8Array(all.subarray(cut)));
        c.close();
      },
    });
    const { body, format } = await up.wavStreamToPcm(src);
    const got = Buffer.from(await new Response(body).arrayBuffer());
    assert.equal(format?.sampleRate, 16000, `cut ${cut}`);
    assert.ok(got.equals(PCM.subarray(0, 100)), `cut ${cut}`);
  }
  // raw PCM (no RIFF) passes through
  const raw = new ReadableStream({
    start: (c) => (c.enqueue(new Uint8Array(PCM.subarray(0, 64))), c.close()),
  });
  const r = await up.wavStreamToPcm(raw);
  assert.equal(r.format, null);
  assert.ok(Buffer.from(await new Response(r.body).arrayBuffer()).equals(PCM.subarray(0, 64)));
});
