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
/** what a plan line means (emotion, stance, quote): its `face` word has its own tests (lib/skin/face-shape.test.mjs) */
const meaning = (lines) => lines.map(({ face: _, ...l }) => l);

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

test('plan lines: the first emotion and stance count, any other word is dropped and named; a stance alone keeps the emotion', () => {
  const { lines, dropped } = parseFeelBlock(
    'Calm\n“just great”: Frustrated Sarcastic\n"x": grumpy\n"y": proud wry\nhello world\n"z": deadpan\n"w": happy deadpan\n"v": chatty, sincere'
  );
  assert.deepEqual(meaning(lines), [
    { quote: null, emo: 'calm', stance: 'sincere' },
    { quote: 'just great', emo: 'frustrated', stance: 'sarcastic' },
    { quote: 'y', emo: 'proud', stance: 'sincere' },
    { quote: 'z', emo: null, stance: 'deadpan' },
    { quote: 'w', emo: 'happy', stance: 'deadpan' },
    { quote: 'v', emo: null, stance: 'sincere' },
  ]);
  assert.deepEqual(dropped, ['word "grumpy"', '"x": grumpy', 'word "wry"', 'word "hello"', 'word "world"', 'hello world', 'word "chatty"']);
  // placed: a stance alone keeps the emotion before it; with none before it, it is dropped
  const t = 'x y z w v';
  const placed = placeCues(t, lines.slice(2));
  assert.deepEqual(placed.cues.map((c) => [t[c.charStart], c.emo, c.stance]), [
    ['y', 'proud', 'sincere'],
    ['z', 'proud', 'deadpan'],
    ['w', 'happy', 'deadpan'],
    ['v', 'happy', 'sincere'],
  ]);
  assert.deepEqual(placeCues('z', parseFeelBlock('"z": deadpan').lines).dropped, ['"z": a stance with no emotion before it']);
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

// ---- the flattened plan (owner 12-08: "I'm getting those words into the voice"): MAIN's stored replies
// as the brain's speech shaping left them before fix/feel-sanitize — the three samples from the lead (their
// tails verbatim), plus one cut mid-quote by the word cap
const FLAT = [
  {
    words:
      'VGGT really did run there, on the Mac. But no animation model has been tried at all yet. And everything new stopped with your own pause on December seventh. So say try TRELLIS and an animation model too.',
    tail: 'feel calm "VGGT really did run there": informative, sincere "no animation model has been tried at all": deadpan "everything new stopped with your own pause on December seventh": sincere "say try TRELLIS and an animation model too": inviting, determined /feel',
    cues: [['VGGT', 'calm', 'sincere'], ['no animat', 'calm', 'deadpan'], ['everythin', 'calm', 'sincere'], ['say try T', 'determined', 'sincere']],
  },
  {
    words:
      "You're right, and I mis-stated it. Hunyuan 3D 2. 1 stayed the winner of the head tests. Now you can watch the rigged body move here. My earlier never tried was me reading the wrong log.",
    tail: `feel calm "You're right, and I mis-stated it": sincere "Hunyuan 3D 2. 1 stayed the winner": informative, sincere "you can watch the rigged body move here": happy "My earlier never tried was me reading": sincere /feel`,
    cues: [["You're ri", 'calm', 'sincere'], ['Hunyuan 3', 'calm', 'sincere'], ['you can wa', 'happy', 'sincere'], ['My earlier', 'happy', 'sincere']],
  },
  {
    words:
      'No, it is not built yet. What exists is the design only. I read switch from main to main as moving your chat to another computer. Today that works by hand. Your yes starts it.',
    tail: 'feel calm "No, it is not built yet": sincere "What exists is the design only": informative, sincere "I read switch from main to main as moving your chat": informative "Today that works by hand": informative "Your yes starts it": determined, inviting /feel',
    // "informative" is a word for calm (spec rev 6 synonyms): its lines are calm cues, no longer dropped
    cues: [['No, it is ', 'calm', 'sincere'], ['What exist', 'calm', 'sincere'], ['I read swi', 'calm', 'sincere'], ['Today that', 'calm', 'sincere'], ['Your yes s', 'determined', 'sincere']],
  },
  {
    words: 'Today the emotion work went live in your voice app, and the dark slot that hid her lips is gone.',
    tail: 'feel calm "Today the emotion work went live in your voice app": happy "the dark slot tha',
    cues: [['Today the ', 'happy', 'sincere']],
  },
];
const PLAN_WORDS = /(^|[^\w/])(feel|\/feel|informative|inviting|sincere|deadpan)(?![\w])/i;

test('REGRESSION (owner 12-08): a flattened plan is never spoken nor shown — speech and bubble are the words only', () => {
  for (const f of FLAT) {
    const stored = `${f.words} ${f.tail}`;
    const r = buildSpeechRequest(stored);
    assert.equal(r.text, f.words, 'the voice says the words, all of them, and nothing after');
    assert.doesNotMatch(r.text, PLAN_WORDS);
    assert.equal(chatText(stored), f.words, 'the bubble shows the words only');
    assert.equal(stripFeel(stored), f.words);
  }
});

test('a flattened plan is still read as the plan it was: its cues, unknown words dropped, stances kept', () => {
  for (const f of FLAT) {
    const r = buildSpeechRequest(`${f.words} ${f.tail}`);
    assert.deepEqual(
      r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 10), c.emo, c.stance]),
      f.cues.map(([w, e, s]) => [f.words.slice(f.words.indexOf(w), f.words.indexOf(w) + 10), e, s]),
      f.tail
    );
    assert.ok(r.dropped.some((d) => /word "inviting"|is not in the reply/.test(d)) || !/inviting/.test(f.tail));
    assert.ok(!r.dropped.some((d) => /informative/.test(d)), 'informative is read as calm');
  }
});

test('plan structure only: emotion words inside sentences are speech, never stripped', () => {
  for (const t of [
    "Stay calm, I'm happy to help.",
    'I feel calm about it, honestly.',
    'Do you feel proud of it? I feel focused today.',
    'We were frustrated, then happy, then proud of the result.',
    'Say "deadpan" if you want it dry: sincere words work too.',
    'You will feel it when it ships. feel free to ask.',
  ]) {
    const r = buildSpeechRequest(t);
    assert.equal(r.text, t, t);
    assert.deepEqual(r.cues, []);
    assert.equal(chatText(t), t, t);
  }
});

test('a well-formed plan and legacy tags still work beside the flattened-form reader', () => {
  const r = buildSpeechRequest(`${WORDS}\n\n${PLAN}`);
  assert.equal(r.text, WORDS);
  assert.equal(r.cues.length, 5);
  assert.equal(chatText(`${WORDS}\n\n${PLAN}`), WORDS);
  const t = buildSpeechRequest('[calm] Fine. It broke, which is [frustrated] just great.');
  assert.deepEqual(t.cues.map((c) => c.emo), ['calm', 'frustrated']);
});

test('a quote abbreviated with an ellipsis still finds its words (". . ." or "…")', () => {
  const t = 'Then the cyborg skin got the mouth fixed: the dark slot that hid her lips and the second mouth are gone.';
  const at = t.indexOf('the dark slot');
  assert.equal(findQuote(t, 'the dark slot that hid her lips . . . are gone'), at);
  assert.equal(findQuote(t, 'the dark slot … are gone'), at);
  assert.equal(findQuote(t, 'the dark slot ... are gone'), at);
  assert.equal(findQuote(t, 'the dark slot . . . were gone'), -1); // the words after it must be there too
  const r = buildSpeechRequest(`${t} feel calm "the dark slot that hid her lips . . . are gone": proud /feel`);
  assert.equal(r.text, t);
  assert.deepEqual(r.cues.map((c) => [c.charStart, c.emo]), [[0, 'calm'], [at, 'proud']]);
});
