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
  const req = buildSpeechRequest(raw);
  const { parsed: _p, ...body } = req;
  const sent = JSON.stringify(body);
  assert.equal(body.text, 'shipped it');
  assert.doesNotMatch(body.text, /\[|proud/i); // nothing spoken as a tag
  assert.doesNotMatch(sent, /\[proud\]|\[calm\]/i);
  assert.doesNotMatch(sent.replace(/"emo":"proud"/g, ''), /proud/); // `proud` only as the emo field, never in text
  assert.equal(stripMoodTags(raw), 'shipped it'); // the chat bubble
  assert.deepEqual(body.segments, [{ emo: 'proud', mood: 'done', charStart: 0 }]);
  assert.equal(body.frames, true);
});

test('a reply with several tags: every segment cut sits inside the stripped text', () => {
  const long = 'This is a sentence that is long enough to stand on its own as one spoken segment.';
  const req = buildSpeechRequest(`[curious] ${long} [Frustrated] ${long} [happy] ${long}`);
  assert.doesNotMatch(req.text, /\[|curious|frustrated|happy/i);
  assert.equal(req.segments.length, 3);
  for (const s of req.segments) assert.ok(s.charStart >= 0 && s.charStart < req.text.length);
  assert.equal(req.text.slice(req.segments[1].charStart, req.segments[1].charStart + 8), 'This is ');
});

test('no tag: the request is exactly what it was — text only, no segments, no frames', () => {
  const req = buildSpeechRequest('Just a plain reply with [a link](http://x) and `code`.');
  assert.equal(req.text, 'Just a plain reply with a link and code.');
  assert.equal(req.segments, undefined);
  assert.equal(req.frames, undefined);
});

test('tags inside code are never read, and unknown brackets are spoken as text', () => {
  const req = buildSpeechRequest('use `[proud]` and [excited] here');
  assert.equal(req.segments, undefined);
  assert.equal(req.text, 'use [proud] and [excited] here');
});

test('the 4000-character cap keeps segments inside the text', () => {
  const para = 'Word '.repeat(300);
  const req = buildSpeechRequest(`[calm] ${para} [proud] ${para} [happy] ${para} [calm] ${para}`);
  assert.ok(req.text.length <= 4000);
  for (const s of req.segments) assert.ok(s.charStart < req.text.length);
});
