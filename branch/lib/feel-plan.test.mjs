// The feeling track (spec rev 4): the <feel> plan, its cues on the spoken text, and that the plan never
// reaches the voice or the chat bubble. Run: node --test lib/feel-plan.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { parseFeelBlock, placeCues, findQuote, stripFeel, chatText, feelBlocks } = await import('./feel-plan.ts');
const { buildSpeechRequest } = await import('./speech-request.ts');

// the spec's example, as MAIN writes it
const WORDS =
  "The voice path is done and the marks now travel with the audio. Then the room road test failed again, which is just great. I'll fix it tonight, and after that everything is green.";
const PLAN = `<feel>
calm
"Then the room road": frustrated
"just great": frustrated sarcastic
"I'll fix": determined
"everything is green": proud
</feel>`;
const REPLY = `${WORDS}\n\n${PLAN}`;
const brief = (cues) => cues.map((c) => [WORDS.slice(c.charStart, c.charStart + 12), c.emo, c.stance]);

test('the spec example: five cues at their words, the sarcastic one mid-sentence', () => {
  const r = buildSpeechRequest(REPLY);
  assert.equal(r.text, WORDS); // the voice gets the words only
  assert.deepEqual(brief(r.cues), [
    ['The voice pa', 'calm', 'sincere'],
    ['Then the roo', 'frustrated', 'sincere'],
    ['just great. ', 'frustrated', 'sarcastic'],
    ["I'll fix it ", 'determined', 'sincere'],
    ['everything i', 'proud', 'sincere'],
  ]);
  assert.deepEqual(r.dropped, []);
  assert.equal(r.cues[2].charStart, WORDS.indexOf('just great'));
  assert.deepEqual(r.cues.map((c) => c.mood), ['idle', 'err', 'err', 'deleg', 'done']);
});

test('REGRESSION: a reply\'s <feel> block never reaches the speech or the bubble (the full log keeps it)', () => {
  const body = JSON.stringify({ text: buildSpeechRequest(REPLY).text, lang: 'en', frames: true });
  assert.doesNotMatch(body, /feel|sarcastic|frustrated|determined|"just great"/i);
  assert.equal(chatText(REPLY), WORDS);
  assert.doesNotMatch(chatText(REPLY), /<\/?feel|sarcastic/);
  // while the reply streams in: a half-written block, or its opening tag being typed, stays hidden
  for (const cut of [WORDS.length + 3, WORDS.length + 5, WORDS.length + 8, WORDS.length + 30, REPLY.length - 3]) {
    const partial = REPLY.slice(0, cut);
    assert.equal(chatText(partial, { streaming: true }), WORDS, JSON.stringify(partial.slice(-12)));
  }
  assert.equal(stripFeel('a < b and c <f', { streaming: true }), 'a < b and c');
  assert.equal(stripFeel('a < b'), 'a < b');
});

test('a plan inside code is text, not a plan', () => {
  const t = 'The format is `<feel>calm</feel>` as you see.';
  assert.deepEqual(feelBlocks(t), []);
  assert.equal(chatText(t), t);
  const fenced = 'Example:\n```\n<feel>\ncalm\n</feel>\n```\nDone.';
  assert.equal(chatText(fenced), fenced);
  assert.deepEqual(buildSpeechRequest(fenced).cues, []);
});

test('plan lines: emotions, stances, curly quotes; anything else is dropped and named', () => {
  const { lines, dropped } = parseFeelBlock(
    'Calm\n“just great”: Frustrated Sarcastic\n"x": angry\n"y": proud ironic\nhello world\n"z": deadpan\n"w": happy deadpan\n'
  );
  assert.deepEqual(lines, [
    { quote: null, emo: 'calm', stance: 'sincere' },
    { quote: 'just great', emo: 'frustrated', stance: 'sarcastic' },
    { quote: 'w', emo: 'happy', stance: 'deadpan' },
  ]);
  assert.deepEqual(dropped, ['"x": angry', '"y": proud ironic', 'hello world', '"z": deadpan']);
});

test('quotes are searched forward from the previous cue: a repeated word resolves in order', () => {
  const t = 'The news is great. The build broke, great. And then it was great again.';
  const { cues } = placeCues(t, parseFeelBlock('happy\n"great": proud\n"great": frustrated sarcastic\n"great": proud').lines);
  const at = [];
  for (let i = t.indexOf('great'); i >= 0; i = t.indexOf('great', i + 1)) at.push(i);
  assert.deepEqual(cues.map((c) => [c.charStart, c.emo, c.stance]), [
    [0, 'happy', 'sincere'],
    [at[0], 'proud', 'sincere'],
    [at[1], 'frustrated', 'sarcastic'],
    [at[2], 'proud', 'sincere'],
  ]);
  // the search is case-free and starts at the first word: a quote of the opening word lands on it
  assert.equal(placeCues('Great news.', parseFeelBlock('calm\n"great": proud').lines).cues.at(-1).charStart, 0);
});

test('a quote not in the reply is dropped and reported; the rest stands', () => {
  const r = buildSpeechRequest(`${WORDS}\n<feel>\ncalm\n"the moon": proud\n"just great": frustrated sarcastic\n</feel>`);
  assert.deepEqual(r.dropped, ['"the moon" is not in the reply']);
  assert.deepEqual(r.cues.map((c) => c.emo), ['calm', 'frustrated']);
});

test('quotes match words, not parts of words, across markdown and case', () => {
  assert.equal(findQuote('a prefix and a fix', 'fix'), 'a prefix and a '.length);
  assert.equal(findQuote('It is **just great**, really', 'just great'), 8);
  assert.equal(findQuote("I’ll fix it", "I'll fix"), 0);
  const r = buildSpeechRequest('It was **just great**, really.\n<feel>\n"just great": frustrated sarcastic\n</feel>');
  assert.equal(r.text, 'It was just great, really.');
  assert.equal(r.cues[0].charStart, 7);
});

test('legacy inline tags are cues at their EXACT word — never moved to a sentence start, never merged', () => {
  const r = buildSpeechRequest('[calm] The voice path is done. It failed again, which is [frustrated] just great. Ok.');
  assert.equal(r.text, 'The voice path is done. It failed again, which is just great. Ok.');
  assert.deepEqual(r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 10), c.emo, c.stance]), [
    ['The voice ', 'calm', 'sincere'],
    ['just great', 'frustrated', 'sincere'],
  ]);
  // a short part is not merged into its neighbour
  const short = buildSpeechRequest('[happy] Yes. [proud] Done.');
  assert.equal(short.text, 'Yes. Done.');
  assert.deepEqual(short.cues.map((c) => [c.charStart, c.emo]), [[0, 'happy'], [5, 'proud']]);
});

test('a plan wins over legacy tags; no plan and no tag = no cue (today\'s look)', () => {
  const r = buildSpeechRequest('[proud] Hello there friend.\n<feel>\ncurious\n</feel>');
  assert.equal(r.text, 'Hello there friend.');
  assert.deepEqual(r.cues.map((c) => c.emo), ['curious']);
  assert.deepEqual(buildSpeechRequest('Just words, nothing planned.').cues, []);
});

test('UTF-16: a cue after an emoji and an accent points at its word', () => {
  const words = 'Le café 😀 est prêt. Ça marche, très bien.';
  const r = buildSpeechRequest(`${words}\n<feel>\ncalm\n"Ça marche": happy\n"très bien": proud deadpan\n</feel>`);
  assert.equal(r.text, words);
  assert.equal(r.cues[1].charStart, words.indexOf('Ça'));
  assert.equal(r.cues[2].charStart, words.indexOf('très'));
  assert.equal(r.cues[2].stance, 'deadpan');
});
