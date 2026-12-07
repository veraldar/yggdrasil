// The voice token must not hang: live 12-07 14:49:29Z the owner held to talk on a lost pinned
// channel and POST /api/token waited 136 s ("Failed to fetch" at last) — the spoken message went
// nowhere and nothing said so. Now it ends within its bound with a reason the hold can show.
// Run: node --test lib/voice-token.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/'))
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const V = await import('./voice-token.ts');

test('a token request that never answers ends within its bound, with a reason', async () => {
  let aborted = false;
  globalThis.fetch = (_u, init) =>
    new Promise((_, fail) =>
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        fail(new DOMException('timed out', 'TimeoutError'));
      })
    );
  const t0 = Date.now();
  await assert.rejects(V.voiceToken('main-hub', 200), /link to home did not answer in 0\.2 s/);
  assert.ok(aborted, 'the request itself was aborted, not left running');
  assert.ok(Date.now() - t0 < 2_000, `ended after ${Date.now() - t0} ms`);
});

test('the default bound outlasts the service worker holding a request for an opening channel (~20 s)', () => {
  assert.ok(V.TOKEN_MS >= 22_000 && V.TOKEN_MS <= 30_000, `TOKEN_MS = ${V.TOKEN_MS}`);
});

test('a normal answer still gives the token (unchanged)', async () => {
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ serverUrl: 'wss://x/rtc', participantToken: 't', roomName: 'r' }),
      {
        headers: { 'content-type': 'application/json' },
      }
    );
  const t = await V.voiceToken('main-hub');
  assert.equal(t.participantToken, 't');
});

test('a refused answer still says why (unchanged)', async () => {
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ error: 'pin-reconnecting', why: 'the pinned channel is coming back' }),
      {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }
    );
  await assert.rejects(V.voiceToken('main-hub'), /503 — the pinned channel is coming back/);
});
