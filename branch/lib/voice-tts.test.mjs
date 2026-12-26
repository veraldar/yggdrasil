// A worn skin look's voice and speed go out with the words on every road a speech is asked over (12-25):
// the voice room's RPC and https. The https request is one Request the service worker sends on both of its
// copies, pinned and edge: e2e/tts-asked-twice.spec.ts (v).
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(s, ctx, next) {
    if (s.startsWith('@/')) return next(new URL(`../${s.slice(2)}.ts`, import.meta.url).href, ctx);
    return next(s, ctx);
  },
});
const { roomPayload, ttsStream } = await import('./voice-tts.ts');

const BODY = { text: 'All green.', lang: 'en', frames: true, voice: 'am_onyx', speed: 0.95 };

test('https: the body arrives whole, voice and speed with it, and nothing is added without a look', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    sent.push([url, o.method, JSON.parse(o.body)]);
    return new Response('x');
  });
  await (await ttsStream(BODY, new AbortController().signal)).text();
  const { voice, speed, ...plain } = BODY;
  await (await ttsStream(plain, new AbortController().signal)).text();
  assert.deepEqual(sent, [
    ['/api/tts/stream', 'POST', BODY],
    ['/api/tts/stream', 'POST', plain],
  ]);
  assert.ok(voice && speed);
});

test('the voice room: the RPC carries both', () => {
  assert.deepEqual(JSON.parse(roomPayload('id1', BODY)), { id: 'id1', ...BODY });
});

test('the root that speaks goes out on both roads; home is left out', async (t) => {
  const body = { text: 'All green.', lang: 'en', frames: true, root: 'thor-2' };
  assert.deepEqual(JSON.parse(roomPayload('id1', body)), { id: 'id1', ...body });
  assert.equal('root' in JSON.parse(roomPayload('id1', { text: 'x', lang: 'en' })), false);
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    sent.push(JSON.parse(o.body));
    return new Response('x');
  });
  await (await ttsStream(body, new AbortController().signal)).text();
  assert.deepEqual(sent, [body]);
});
