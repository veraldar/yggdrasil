// Speech gets stripped text only (vanta emotion sync). Run: node --test lib/speech-request.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { buildSpeechRequest } = await import('./speech-request.ts');
const { stripMoodTags } = await import('./mood-tags.ts');

test('REGRESSION: `[proud] shipped it` — the TTS request body and the chat bubble carry no tag', () => {
  const raw = '[proud] shipped it';
  const body = JSON.stringify({ text: buildSpeechRequest(raw).text, lang: 'en', frames: true }); // what speech.ts posts (the cues stay in the app)
  assert.equal(buildSpeechRequest(raw).text, 'shipped it');
  assert.doesNotMatch(body, /\[|proud/i); // nothing spoken as a tag
  assert.equal(stripMoodTags(raw), 'shipped it'); // the chat bubble
});

test('several tags, any case: none reaches the voice', () => {
  const long = 'This is a sentence that is long enough to stand on its own as one spoken segment.';
  const t = buildSpeechRequest(`[curious] ${long} [Frustrated] ${long} [happy] ${long}`).text;
  assert.doesNotMatch(t, /\[|curious|frustrated|happy/i);
});

test('no tag: text as before; code and unknown brackets are spoken as text', () => {
  assert.equal(buildSpeechRequest('Just a plain reply with [a link](http://x) and `code`.').text, 'Just a plain reply with a link and code.');
  assert.equal(buildSpeechRequest('use `[proud]` and [whimsical] here').text, 'use [proud] and [whimsical] here');
});

test('the 4000-character cap holds', () => {
  assert.ok(buildSpeechRequest(`[calm] ${'Word '.repeat(2000)}`).text.length <= 4000);
});
