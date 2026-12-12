// Mood tags (vanta emotion sync). Run: node --test lib/mood-tags.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIN_SEGMENT_CHARS, moodOf, parseMoodTags, stripMoodTags } from './mood-tags.ts';

const LONG = 'This sentence is deliberately long enough to stand alone as its own spoken segment today.';

test('the seven tags parse, any case; display and speech carry none', () => {
  const p = parseMoodTags(`[Curious] ${LONG} [PROUD] ${LONG}`);
  assert.equal(p.segments.length, 2);
  assert.deepEqual(p.segments.map((s) => [s.emo, s.mood]), [['curious', 'work'], ['proud', 'done']]);
  assert.doesNotMatch(p.display, /\[/);
  assert.doesNotMatch(p.speech, /\[|proud|curious/i);
  assert.equal(p.raw, `[Curious] ${LONG} [PROUD] ${LONG}`);
  assert.equal(p.segments[0].charStart, 0);
  assert.equal(p.segments[1].charStart, LONG.length + 1);
  assert.equal(p.speech.slice(p.segments[1].charStart), LONG);
});

test('mood table', () => {
  const m = { calm: 'idle', happy: 'idle', curious: 'work', focused: 'work', determined: 'deleg', frustrated: 'err', proud: 'done' };
  for (const [e, b] of Object.entries(m)) assert.equal(moodOf(e), b);
  assert.equal(moodOf('excited'), null);
  assert.equal(moodOf(undefined), null);
  assert.equal(moodOf('__proto__'), null);
});

test('unknown brackets stay plain text; tags in code are never read', () => {
  const t = `see [whimsical] and [1] here, [sic] [x] [link](https://a.b) [happy](https://c.d) [happy][ref] \`[proud]\` inline\n\`\`\`\n[happy] fenced\n\`\`\`\nend`;
  const p = parseMoodTags(t);
  assert.equal(p.display, t);
  assert.equal(p.segments.length, 1);
  assert.equal(p.segments[0].emo, null);
  assert.equal(stripMoodTags(t), t);
});

test('an untagged lead keeps emo null; a tag with nothing after it is dropped', () => {
  const p = parseMoodTags(`${LONG} [calm][happy] ${LONG} [proud]`);
  assert.deepEqual(p.segments.map((s) => s.emo), [null, 'happy']);
});

test('a mid-sentence tag moves to the next sentence start', () => {
  const a = 'I looked into the cache layer for a while and ';
  const p = parseMoodTags(`${a}[proud] found the bug in it. Then we went on to fix the other thing as well, quickly.`);
  assert.equal(p.segments[0].emo, null);
  assert.match(p.segments[0].text, /found the bug in it\.$/);
  assert.equal(p.segments.length, 2);
  assert.equal(p.segments[1].emo, 'proud');
  assert.match(p.segments[1].text, /^Then we went on/);
});

test('a mid-sentence tag in the last sentence snaps back to its own start', () => {
  const p = parseMoodTags(`${LONG} And then it was [proud] done and shipped to everyone who was waiting for it.`);
  assert.equal(p.segments.length, 2);
  assert.equal(p.segments[1].emo, 'proud');
  assert.match(p.segments[1].text, /^And then it was done/);
});

test('segments under the minimum merge forward, keeping the first tag', () => {
  const p = parseMoodTags(`[curious] Hmm. [happy] ${LONG} [calm] ${LONG}`);
  assert.equal(p.segments.length, 2);
  assert.equal(p.segments[0].emo, 'curious');
  assert.ok(p.segments[0].text.startsWith('Hmm. This sentence'));
  assert.equal(p.segments[1].emo, 'calm');
  assert.ok(MIN_SEGMENT_CHARS >= 50 && MIN_SEGMENT_CHARS <= 70);
});

test('the clean hook applies per segment and charStart indexes the speech', () => {
  const p = parseMoodTags(`[calm] **${LONG}** [proud] \`\`\`js\nx\n\`\`\` ${LONG}`, {
    clean: (s) => s.replace(/\*\*/g, '').replace(/```[\s\S]*?```/g, ' (code block) ').replace(/\s+/g, ' ').trim(),
  });
  for (const s of p.segments) assert.equal(p.speech.slice(s.charStart, s.charStart + s.text.length), s.text);
  assert.doesNotMatch(p.speech, /\*\*|```/);
});

test('streaming hides a half-typed tag; final text keeps it', () => {
  assert.equal(stripMoodTags('Done. [cal', { streaming: true }), 'Done.');
  assert.equal(stripMoodTags('Done. [', { streaming: true }), 'Done.');
  assert.equal(stripMoodTags('Done. [cal'), 'Done. [cal');
  assert.equal(stripMoodTags('a [link', { streaming: true }), 'a [link');
});

test('whitespace around a stripped tag closes up', () => {
  assert.equal(stripMoodTags('a [calm] b'), 'a b');
  assert.equal(stripMoodTags('[calm] hello'), 'hello');
  assert.equal(stripMoodTags('line one\n[happy] line two'), 'line one\nline two');
  assert.equal(stripMoodTags('x[calm]y'), 'xy');
});

test('never throws on junk', () => {
  for (const v of ['', '[', ']]', '[calm', '```', '`[calm]', null, undefined, 5]) {
    parseMoodTags(v);
    stripMoodTags(v);
  }
  const p = parseMoodTags('[calm]');
  assert.deepEqual(p.segments, []);
  assert.equal(p.speech, '');
});
