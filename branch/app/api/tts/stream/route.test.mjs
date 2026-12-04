// The TTS proxy passes mood segments + frames through only when asked, and the framing header only when the
// upstream wrapper set it. Run: node --test app/api/tts/stream/route.test.mjs   (a fake wrapper on loopback)
import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
  },
});

let seen = [];
let answer = { framed: true };
const up = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  seen.push(JSON.parse(b));
  const h = { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000' };
  if (answer.framed) h['X-Tts-Framing'] = 'v1';
  res.writeHead(200, h).end(Buffer.from([1, 2, 0, 0, 0, 5, 5]));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
process.env.SPEACHES_URL = `http://127.0.0.1:${up.address().port}`;
const { POST } = await import('./route.ts');
const call = (body) => POST(new Request('http://x/api/tts/stream', { method: 'POST', body: JSON.stringify(body) }));
const SEGS = [{ emo: 'curious', mood: 'work', charStart: 0 }, { emo: 'proud', mood: 'done', charStart: 5 }];

test('frames + good segments reach the wrapper; its framing header comes back', async () => {
  seen = [];
  answer = { framed: true };
  const r = await call({ text: 'hello there friend', lang: 'en', segments: SEGS, frames: true });
  assert.equal(r.headers.get('X-Tts-Framing'), 'v1');
  await r.arrayBuffer();
  assert.deepEqual(seen[0].segments, SEGS);
  assert.equal(seen[0].frames, true);
  assert.doesNotMatch(seen[0].input, /\[/);
});

test('an old wrapper answers raw: no framing header (the client then reads raw PCM)', async () => {
  seen = [];
  answer = { framed: false };
  const r = await call({ text: 'hello there friend', lang: 'en', segments: SEGS, frames: true });
  assert.equal(r.headers.get('X-Tts-Framing'), null);
  await r.arrayBuffer();
});

test('no frames flag, or bad segments: the wrapper gets the old request, untouched', async () => {
  for (const body of [
    { text: 'hello there friend', lang: 'en', segments: SEGS },
    { text: 'hello there friend', lang: 'en', frames: true, segments: [{ emo: 'x', charStart: 3 }] },
    { text: 'hello there friend', lang: 'en', frames: true, segments: [{ emo: 'a', charStart: 0 }, { emo: 'b', charStart: 99 }] },
  ]) {
    seen = [];
    answer = { framed: true };
    const r = await call(body);
    assert.equal(r.headers.get('X-Tts-Framing'), null);
    await r.arrayBuffer();
    assert.equal(seen[0].segments, undefined);
    assert.equal(seen[0].frames, undefined);
  }
});
test.after(() => up.close());
