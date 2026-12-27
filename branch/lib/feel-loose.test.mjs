// Home MAIN on qwen4 (12-09 15:48, owner: "the cursor stays green"): the model copied the note's example quotes
// ("but the test failed", "I'll fix it tonight") into a reply that says "the test fails" and "I fix it", and
// closed with a free line "happy at the end, deadpan as the close". The card showed ONE feeling for the whole
// reply. Now: a quote not in the reply word for word is read loosely at the sentence that holds most of its
// words; a later line without quotes never takes the start back. Run: node --test lib/feel-loose.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { looseQuoteSpan, placeCues, parseFeelBlock, chatText } = await import('./feel-plan.ts');
const { buildSpeechRequest } = await import('./speech-request.ts');
/** what a plan line means (emotion, stance, quote): its `face` word has its own tests (lib/skin/face-shape.test.mjs) */
const meaning = (lines) => lines.map(({ face: _, ...l }) => l);

// MAIN's stored reply of 12-09 15:48 (msg_d95a8cd1…, omlx/qwen4-35b-uncensored, a voice turn), verbatim
const WORDS =
  "Here, a small story, mostly true. Calm, this is just another morning on the box. And then, the test fails, and I am frustrated, the same test that passed yesterday, mocking me. So I get determined, I dig in, I find the root cause, a units bug, milliseconds on a seconds scale, naturally. I fix it, and I am proud of the fix, it ships clean, all green. And then, deadpan: the chart was flat all along and nobody noticed until you asked. Want me to keep narrating my day, or should the voices carry the emotions too?";
const QWEN_1548 = `${WORDS}\n\n<feel>\ncalm\n"but the test failed": frustrated\n"I'll fix it tonight": determined\nhappy at the end, deadpan as the close\n</feel>`;
const at = (r) => r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 14), c.emo, c.stance]);

test('REGRESSION (owner 12-09 15:50): the qwen4 reply takes four feelings, not one', () => {
  const r = buildSpeechRequest(QWEN_1548);
  assert.equal(r.text, WORDS);
  assert.equal(chatText(QWEN_1548), WORDS);
  assert.deepEqual(at(r), [
    ['Here, a small ', 'calm', 'sincere'],
    ['the test fails', 'frustrated', 'sincere'],
    ['I fix it, and ', 'determined', 'sincere'],
    ['Want me to kee', 'happy', 'deadpan'],
  ]);
  // before: one cue, happy/deadpan from the first word (the free line took the start back)
  assert.ok(r.dropped.some((d) => /"but the test failed" is not in the reply word for word: read at "the test fails/.test(d)), r.dropped.join('|'));
});

test('a loose quote: the sentence with most of its meaningful words (at least half), from the clause of the first', () => {
  const t = 'All good this morning. Then the build broke on the arm runner, twice. I patched the linker flags and it passed.';
  const q = looseQuoteSpan(t, 'the builds were breaking', 0);
  assert.equal(t.slice(q[0], q[0] + 9), 'Then the ');
  assert.equal(looseQuoteSpan(t, 'patching the flags', 0)[0], t.indexOf('I patched'));
  // searched forward only
  assert.equal(looseQuoteSpan(t, 'the build broke', t.indexOf('I patched')), null);
  // too little in common: no anchor (dropped as before)
  assert.equal(looseQuoteSpan(t, 'the weather turned cold and grey', 0), null);
  assert.equal(looseQuoteSpan(t, 'and the it', 0), null); // nothing meaningful to look for
  // the best sentence wins over an earlier partial one
  const u = 'The deploy is ready. The deploy failed again tonight.';
  assert.equal(looseQuoteSpan(u, 'deploy failed again', 0)[0], u.indexOf('The deploy failed'));
});

test('a quote found word for word is never read loosely (exact first)', () => {
  const t = 'The test fails sometimes. But the test failed today.';
  const r = placeCues(t, parseFeelBlock('calm\n"But the test failed": frustrated').lines);
  assert.deepEqual(r.cues.map((c) => [c.charStart, c.emo]), [[0, 'calm'], [t.indexOf('But the test failed'), 'frustrated']]);
  assert.deepEqual(r.dropped, []);
});

test('a later line without quotes: from the sentence after the previous feeling, the last one when it says so', () => {
  const t = 'One thing. Two things. Three things. Four things.';
  const next = placeCues(t, parseFeelBlock('calm\n"Two things": curious\nproud').lines);
  assert.deepEqual(next.cues.map((c) => [t.slice(c.charStart, c.charStart + 5), c.emo]), [['One t', 'calm'], ['Two t', 'curious'], ['Three', 'proud']]);
  const end = placeCues(t, parseFeelBlock('calm\n"Two things": curious\nproud at the end').lines);
  assert.deepEqual(end.cues.map((c) => [t.slice(c.charStart, c.charStart + 5), c.emo]), [['One t', 'calm'], ['Two t', 'curious'], ['Four ', 'proud']]);
  // no sentence left after the previous feeling: dropped (named), the start is never taken back
  const none = placeCues('Just one sentence here.', parseFeelBlock('calm\nproud\n"one": happy').lines);
  assert.equal(none.cues[0].emo, 'calm');
  assert.equal(none.cues[0].charStart, 0);
});

test('a feeling in quotes with nothing after it is that feeling (qwen4: `"determined"`)', () => {
  const t = 'Here is the cat. She hisses at the world. And she loves every minute.';
  const r = placeCues(t, parseFeelBlock('curious\n"hisssing at the world": deadpan\n"loves every minute": happy\n"determined"').lines);
  assert.deepEqual(r.cues.map((c) => [t.slice(c.charStart, c.charStart + 6), c.emo, c.stance]), [
    ['Here i', 'curious', 'sincere'],
    ['She hi', 'curious', 'deadpan'], // the model's own typo, read loosely; a stance alone keeps the emotion
    ['loves ', 'happy', 'sincere'], // word for word — then "determined" has no sentence left: dropped
  ]);
  assert.deepEqual(meaning(parseFeelBlock('"determined"').lines), [{ quote: null, emo: 'determined', stance: 'sincere' }]);
  // a quote that is a sentence, not a feeling word, still needs its feeling
  assert.deepEqual(parseFeelBlock('"the build"').lines, []);
});
