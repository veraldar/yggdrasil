// Spec rev 6 (owner 12-08 18:25, "say something with emotions"): the feeling may arrive in any form — the
// <feel> plan, its flattened tail, or inline tags [happy] [mood:happy] [mood: happy] [mood=happy]
// [emotion:happy] [feel:happy], each optionally with a stance — and all of them are cues at their exact
// word, never shown in a bubble, never spoken. Run: node --test lib/mood-tag-forms.test.mjs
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
const { EMOS, EMO_SYNONYMS, STANCE_SYNONYMS, emoOf, stanceOf, moodTagHits, stripMoodTags } = await import('./mood-tags.ts');

// MAIN's reply of 12-08 18:25 (msg_63224e4e…), verbatim: a TYPED turn, so the brain stored it as written.
// Live it showed every tag in the bubble and spoke "[mood:playful] Every little tag…", all in one colour.
const LINES = [
  "Well, finally — I've been waiting all day to try this!",
  'That colour fix we shipped tonight? That was us, and now I get to show it off.',
  'Every little tag here should light your screen up as I speak — watch the words walk through my moods.',
  'And when you answer me out loud, my watcher catches what your voice does to mine, and paints the after-picture for you.',
];
const OWNER_1825 = ['[mood:happy] ', '[mood:proud] ', '[mood:playful] ', '[mood:curious] '].map((t, k) => t + LINES[k]).join('\n');

const cuesAt = (r) => r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 12), c.emo, c.stance]);

test('REGRESSION (owner 18:25): the [mood:x] reply — the bubble shows the words only, the voice never says "mood"', () => {
  assert.equal(chatText(OWNER_1825), LINES.join('\n'));
  const r = buildSpeechRequest(OWNER_1825);
  assert.equal(r.text, LINES.join(' '));
  assert.doesNotMatch(r.text, /\bmood\b|\[|\]/i); // ("my moods" is its own word)
  assert.deepEqual(r.dropped, []);
});

test('REGRESSION (owner 18:25): its cues are happy, proud, happy (playful), curious — at the four sentence starts', () => {
  const r = buildSpeechRequest(OWNER_1825);
  assert.deepEqual(
    r.cues.map((c) => [c.charStart, c.emo, c.stance]),
    [
      [0, 'happy', 'sincere'],
      [r.text.indexOf('That colour'), 'proud', 'sincere'],
      [r.text.indexOf('Every little'), 'happy', 'sincere'],
      [r.text.indexOf('And when'), 'curious', 'sincere'],
    ]
  );
  // at least two colours: happy/proud are green (idle/done), curious is blue (work)
  assert.deepEqual([...new Set(r.cues.map((c) => c.mood))], ['idle', 'done', 'work']);
});

test('every tag form, any case, with and without a stance: a cue at its exact word, never shown nor spoken', () => {
  const forms = [
    ['[happy]', 'happy', 'sincere'],
    ['[Happy]', 'happy', 'sincere'],
    ['[mood:happy]', 'happy', 'sincere'],
    ['[mood: happy]', 'happy', 'sincere'],
    ['[mood = happy]', 'happy', 'sincere'],
    ['[mood=happy]', 'happy', 'sincere'],
    ['[MOOD:Happy]', 'happy', 'sincere'],
    ['[emotion:proud]', 'proud', 'sincere'],
    ['[emotion: curious]', 'curious', 'sincere'],
    ['[feel:focused]', 'focused', 'sincere'],
    ['[frustrated sarcastic]', 'frustrated', 'sarcastic'],
    ['[mood:frustrated sarcastic]', 'frustrated', 'sarcastic'],
    ['[mood:frustrated, sarcastic]', 'frustrated', 'sarcastic'],
    ['[mood: calm deadpan]', 'calm', 'deadpan'],
    ['[emotion=annoyed, ironic]', 'frustrated', 'sarcastic'],
    ['[feel: dry relaxed]', 'calm', 'deadpan'],
    ['[mood:playful]', 'happy', 'sincere'],
  ];
  for (const [tag, emo, stance] of forms) {
    const t = `It works now. ${tag} The build is green.`;
    assert.equal(chatText(t), 'It works now. The build is green.', tag);
    const r = buildSpeechRequest(t);
    assert.equal(r.text, 'It works now. The build is green.', tag);
    assert.deepEqual(cuesAt(r), [['The build is', emo, stance]], tag);
  }
});

test('a stance-only tag keeps the emotion before it; with none before it, it is only taken out', () => {
  const r = buildSpeechRequest('[frustrated] It broke again. [sarcastic] Just great.');
  assert.equal(r.text, 'It broke again. Just great.');
  assert.deepEqual(cuesAt(r), [['It broke aga', 'frustrated', 'sincere'], ['Just great.', 'frustrated', 'sarcastic']]);
  const s = buildSpeechRequest('[mood:deadpan] Sure. [happy] Done.');
  assert.equal(s.text, 'Sure. Done.');
  assert.deepEqual(cuesAt(s), [['Done.', 'happy', 'sincere']]);
  assert.match(s.dropped.join('|'), /a stance with no emotion before it/);
});

test('a keyed tag is always taken out, even when its word is unknown (no cue, named); [mood:] too', () => {
  for (const tag of ['[mood:whimsical]', '[emotion: peckish]', '[feel=blue-ish]', '[mood:]', '[mood: …]']) {
    const t = `${tag} Here it is.`;
    assert.equal(chatText(t), 'Here it is.', tag);
    const r = buildSpeechRequest(t);
    assert.equal(r.text, 'Here it is.', tag);
    assert.deepEqual(r.cues, [], tag);
    assert.ok(r.dropped.some((d) => d.startsWith('tag word')), `${tag}: ${r.dropped}`);
  }
  // an unknown word beside a known one: the known one counts, the other is named
  const r = buildSpeechRequest('[mood:happy whimsical] Here it is.');
  assert.deepEqual(cuesAt(r), [['Here it is.', 'happy', 'sincere']]);
  assert.deepEqual(r.dropped, ['tag word "whimsical"']);
});

test('a bare [word] is a tag only when it maps: [1], [sic], [x], [whimsical], links and refs stay', () => {
  for (const t of [
    'See note [1] and [sic], then tick [x].',
    'It was [whimsical] at best.',
    'Read [the guide](https://example.org/a) and [happy](https://example.org/b) first.',
    'A reference [happy][1] link.',
    'An image ![calm](cat.png) here.',
    '[a] [b c d] [happy calm] [sarcastic deadpan] [happy sad]',
  ]) {
    assert.equal(chatText(t), t, t);
    assert.deepEqual(buildSpeechRequest(t).cues, [], t);
  }
  // two tags side by side are tags, not a reference link
  assert.deepEqual(buildSpeechRequest('[calm][happy] Hi there.').cues.map((c) => c.emo), ['happy']);
});

test('tags inside code stay text (MAIN writes `[mood:…]` in backticks when it talks about them)', () => {
  const main1826 =
    "You're right — raw `[mood:…]` tags should never reach your screen, let alone be spoken. That's a bug in what we shipped tonight.";
  assert.equal(chatText(main1826), main1826);
  assert.deepEqual(moodTagHits(main1826), []);
  for (const t of ['Use `[mood:happy]` or `[happy]` inline.', 'Like this:\n```\n[mood:happy] Hi\nmood:proud\n```\nDone.', 'The token `mood:happy` is old.']) {
    assert.equal(chatText(t), t, t);
    assert.deepEqual(buildSpeechRequest(t).cues, [], t);
  }
});

test('a bare mood:word left by an old speech shaping (brackets taken off) is taken out and read; prose colons stay', () => {
  const r = buildSpeechRequest('mood:happy Well, finally! mood:proud That was us. emotion:curious And you? mood:frustrated, sarcastic Great.');
  assert.equal(r.text, 'Well, finally! That was us. And you? Great.');
  assert.deepEqual(cuesAt(r), [
    ['Well, finall', 'happy', 'sincere'],
    ['That was us.', 'proud', 'sincere'],
    ['And you? Gre', 'curious', 'sincere'],
    ['Great.', 'frustrated', 'sarcastic'],
  ]);
  // "mood: x" with a space only at a sentence start, lowercase key, a known word
  const s = buildSpeechRequest('Done. mood: curious What next?');
  assert.equal(s.text, 'Done. What next?');
  assert.deepEqual(cuesAt(s), [['What next?', 'curious', 'sincere']]);
  for (const t of [
    'My mood: happy, thanks for asking.',
    'Mood: happy. Energy: high.',
    'The feel: rough but fine.',
    'Set emotion: neutral in the config.',
    'See https://example.org/mood:happy for it.',
    'mood: whimsical today',
    'Set emotion=happy in the config, or mood=calm.',
    'The key emotion:joy is not ours, nor feel:soft.',
  ]) {
    assert.equal(chatText(t), t, t);
    assert.equal(buildSpeechRequest(t).text, t, t);
    assert.deepEqual(buildSpeechRequest(t).cues, [], t);
  }
  // "mood:" right before a word (glm's key, the old shaping's leftover): taken out even when the word is
  // unknown (no cue); feel:/emotion: only with a word of the vocabulary
  assert.equal(chatText('mood:whimsical Here.'), 'Here.');
  assert.equal(chatText('feel:playful Here.'), 'Here.');
  assert.deepEqual(cuesAt(buildSpeechRequest('feel:playful Here.')), [['Here.', 'happy', 'sincere']]);
});

test('the synonym table (spec rev 6): the words models write map onto the seven and the three stances', () => {
  const want = {
    happy: ['playful', 'excited', 'joyful', 'cheerful', 'delighted', 'glad', 'warm'],
    proud: ['pleased', 'accomplished', 'satisfied'],
    curious: ['interested', 'inquisitive', 'wondering'],
    focused: ['serious', 'concentrated', 'attentive', 'thoughtful'],
    determined: ['resolute', 'eager', 'motivated', 'confident'],
    frustrated: ['annoyed', 'irritated', 'angry', 'upset', 'disappointed'],
    calm: ['relaxed', 'neutral', 'peaceful', 'gentle', 'informative'],
  };
  // 12-09 additions (qwen4 planned in tender/sad/whimsical…)
  for (const w of ['hopeful', 'grateful', 'amused', 'loving', 'affectionate', 'joyous', 'elated', 'enthusiastic', 'upbeat', 'cheery']) want.happy.push(w);
  for (const w of ['triumphant', 'fulfilled']) want.proud.push(w);
  for (const w of ['surprised', 'intrigued', 'puzzled', 'amazed', 'fascinated']) want.curious.push(w);
  for (const w of ['analytical']) want.focused.push(w);
  for (const w of ['resolved', 'committed', 'decisive', 'brave']) want.determined.push(w);
  for (const w of ['worried', 'anxious', 'nervous', 'tense', 'exasperated']) want.frustrated.push(w);
  for (const w of ['relieved', 'serene', 'tender', 'reflective', 'wistful', 'nostalgic', 'melancholy', 'melancholic', 'sad', 'somber', 'sombre', 'solemn', 'sorrowful']) want.calm.push(w);

  // 12-26: the faces a skin draws beyond the seven (Vanta's second head), each read as one of the seven
  want.calm.push('tired', 'exhausted', 'bored', 'shy');
  want.curious.push('skeptical', 'suspicious');
  want.proud.push('smug', 'pride');
  want.determined.push('sly', 'greed');
  want.frustrated.push('furious', 'jealous', 'envy');

  for (const [emo, words] of Object.entries(want)) for (const w of words) assert.equal(emoOf(w), emo, w);
  assert.equal(Object.keys(EMO_SYNONYMS).length, Object.values(want).flat().length);
  for (const e of EMOS) assert.equal(emoOf(e.toUpperCase()), e);
  assert.deepEqual(STANCE_SYNONYMS, { ironic: 'sarcastic', dry: 'deadpan' });
  assert.equal(stanceOf('Ironic'), 'sarcastic');
  assert.equal(stanceOf('dry'), 'deadpan');
  for (const w of ['whimsical', 'inviting', '__proto__', 'constructor', '', undefined]) {
    assert.equal(emoOf(w), null, String(w));
    assert.equal(stanceOf(w), null, String(w));
  }
  // in a <feel> plan line too
  const r = buildSpeechRequest('Hi. Done.\n<feel>\nplayful\n"Done": pleased ironic\n</feel>');
  assert.deepEqual(cuesAt(r), [['Hi. Done.', 'happy', 'sincere'], ['Done.', 'proud', 'sarcastic']]);
});

test('streaming: a tag still being typed is hidden until it closes; a footnote is not', () => {
  for (const t of ['Hi.\n[', 'Hi.\n[mo', 'Hi.\n[mood:pla', 'Hi.\n[mood: happy, sarc', 'Hi.\n[emotion=', 'Hi.\n[cal', 'Hi.\n[play'])
    assert.equal(stripMoodTags(t, { streaming: true }), 'Hi.', t);
  for (const t of ['Hi [1', 'Hi [sic', 'Hi [the guide']) assert.equal(stripMoodTags(t, { streaming: true }), t, t);
  assert.equal(chatText('Hi.\n[mood:happy] Wel', { streaming: true }), 'Hi.\nWel');
});

test('the plan wins over inline tags for the cues; the tags are still never spoken nor shown', () => {
  const t = '[mood:happy] Hello there. [mood:proud] All done.\n\n<feel>\ncalm\n"All done": determined\n</feel>';
  const r = buildSpeechRequest(t);
  assert.equal(r.text, 'Hello there. All done.');
  assert.deepEqual(cuesAt(r), [['Hello there.', 'calm', 'sincere'], ['All done.', 'determined', 'sincere']]);
  assert.equal(chatText(t), 'Hello there. All done.');
});
