// 12-25: the plans qwen4 wrote on hand-off turns quote the USER's words, not the reply's, and explain the
// feeling in free text after it. The card still shows the plan's feeling. (Invented examples.)
// Run: node --test lib/feel-handoff.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { chatText } = await import('./feel-plan.ts');
const { buildSpeechRequest } = await import('./speech-request.ts');

const WORDS = 'The export question is with the notes lead, so you get it in plainer words. The slow search is on its way too.';
const run = (plan) => {
  const raw = `${WORDS}\n\n<feel>\n${plan}\n</feel>`;
  const r = buildSpeechRequest(raw);
  assert.equal(r.text, WORDS, 'never spoken');
  assert.equal(chatText(raw), WORDS, 'never shown');
  return r.cues.map((c) => [c.charStart, c.emo, c.stance]);
};

test('free text after the feeling, a quote of the user: the start feeling shows, the free text is no feeling', () => {
  assert.deepEqual(run('curious\n"which of them did you mean by that": curious, she wants it plainer'), [[0, 'curious', 'sincere']]);
  assert.deepEqual(run('curious\n"The slow search": determined, it annoyed her'), [
    [0, 'curious', 'sincere'],
    [WORDS.indexOf('The slow search'), 'determined', 'sincere'],
  ]);
});

test('no start line and no quote in the reply: the first feeling opens the reply, the card is not blank', () => {
  assert.deepEqual(run('"which of them did you mean by that": curious, she wants it plainer'), [[0, 'curious', 'sincere']]);
  assert.deepEqual(run('"my cat walked over it": deadpan\n"which of them did you mean": proud sarcastic\n"nobody told me": happy'), [
    [0, 'proud', 'sarcastic'],
  ]);
});

test('no feeling anywhere in the plan: still no cue', () => {
  assert.deepEqual(run('"which of them did you mean by that": wants it plainer'), []);
  assert.deepEqual(run('"which of them did you mean by that": deadpan'), []);
});
