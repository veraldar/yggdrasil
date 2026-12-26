// The feeling track on every root (12-09): the plans the five roots' models really wrote, read leniently —
// an arrow wherever ":" stands, an in-line chain ("words": calm → proud), several <feel> blocks with no
// quoted words (feeling k from sentence k). Nothing already read changes meaning (feel-plan.test.mjs and
// mood-tag-forms.test.mjs stay as they were). Run: node --test lib/feel-roots.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { parseFeelBlock, placeCues, placePlan, sharePoints, chatText } = await import('./feel-plan.ts');
const { buildSpeechRequest } = await import('./speech-request.ts');
/** what a plan line means (emotion, stance, quote): its `face` word has its own tests (lib/skin/face-shape.test.mjs) */
const meaning = (lines) => lines.map(({ face: _, ...l }) => l);

// the stored replies of the integrator's check (12-09 06:47, one voice turn per root's MAIN), verbatim
const ROOTS = {
  hub: 'Pixel3D is already working on the hair-free body right now, on its way soon.\n\n<feel>\ncalm\n"Pixel3D is already working": proud\n</feel>',
  thor: 'Everything\'s quiet and holding steady — the proposal is written, the backups are verified, and the stand-down rule is holding clean, so honestly the foundations we laid have carried the whole thing while we slept, and I\'m proud of how far this little machine has come.\n\n<feel>\ncalm\n"Everything\'s quiet and holding steady" → calm\n"foundations we laid have carried the whole thing" → proud\n</feel>',
  loki: "I'm calm and steady here, and everything you've built is running proudly on your own hardware.\n\n<feel>\ncalm, sincere\n</feel>\n<feel>\nproud, sincere\n</feel>",
  'omarchy-lab':
    "Everything's quiet this morning — the boards are routed, the price breakdown is done, and all labs are calm, and I'm quietly proud of how far this whole thing has come.",
  'debian-box':
    'Since our last talk the whole system has settled calmly into place, and every root now runs exactly as it should — that\'s a build I\'m honestly proud of.\n\n<feel>\ncalm\n"Since our last talk… proud of." : calm → proud, sincere\n</feel>',
};
const words = (t) => t.replace(/\n\n<feel>[\s\S]*$/, '');
const cuesAt = (r) => r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 14), c.emo, c.stance]);

test('the five roots: what the card follows (12-09)', () => {
  const want = {
    // the anchor is the reply's own first words: proud from the start (the prompt's example fixes the model)
    hub: [['Pixel3D is alr', 'proud', 'sincere']],
    // arrows instead of ":" — read as before, now without a dropped "→" word
    thor: [["Everything's q", 'calm', 'sincere'], ['foundations we', 'proud', 'sincere']],
    // two blocks, no quoted words, one sentence: calm from the start, proud from the clause past the half
    loki: [["I'm calm and s", 'calm', 'sincere'], ['and everything', 'proud', 'sincere']],
    // no plan at all: today's look
    'omarchy-lab': [],
    // one line, calm → proud inside a one-sentence quote: proud from the clause past the quote's half
    'debian-box': [['Since our last', 'calm', 'sincere'], ["that's a build", 'proud', 'sincere']],
  };
  for (const [root, reply] of Object.entries(ROOTS)) {
    const r = buildSpeechRequest(reply);
    assert.equal(r.text, words(reply), `${root}: the voice says the words only`);
    assert.equal(chatText(reply), words(reply), `${root}: the bubble shows the words only`);
    assert.deepEqual(cuesAt(r), want[root], root);
    assert.deepEqual(r.dropped, [], `${root}: nothing dropped`);
  }
});

test('an arrow stands wherever ":" does: →, ->, =>, ⇒', () => {
  for (const sep of [':', ' :', ' →', '→', ' ->', ' =>', ' ⇒']) {
    const { lines, dropped } = parseFeelBlock(`calm\n"the test failed"${sep} frustrated sarcastic`);
    assert.deepEqual(meaning(lines)[1], { quote: 'the test failed', emo: 'frustrated', stance: 'sarcastic' }, sep);
    assert.deepEqual(dropped, [], sep);
  }
});

test('an in-line chain shares out the quoted words: sentence k when it has the sentences, else past each share', () => {
  // two sentences inside the quote: the second feeling from the second sentence
  const t = 'It was a long day. The build broke twice. Then it passed.';
  const two = placeCues(t, parseFeelBlock('"It was a long day. The build broke twice.": calm → frustrated').lines);
  assert.deepEqual(two.cues.map((c) => [t.slice(c.charStart, c.charStart + 9), c.emo]), [['It was a ', 'calm'], ['The build', 'frustrated']]);
  // one sentence: the clause start at or past its share of the quote
  const one = 'The cache layer took all morning, but the fix is finally in and the tests are green.';
  const r = placeCues(one, parseFeelBlock('"The cache layer took all morning, but the fix is finally in and the tests are green": focused -> proud').lines);
  assert.deepEqual(r.cues.map((c) => [one.slice(c.charStart, c.charStart + 7), c.emo]), [['The cac', 'focused'], ['but the', 'proud']]);
  // three feelings, stances kept per part
  const s3 = 'First this. Then that. And finally the end.';
  const r3 = placeCues(s3, parseFeelBlock('"First this. Then that. And finally the end.": calm → frustrated sarcastic → happy').lines);
  assert.deepEqual(r3.cues.map((c) => [s3.slice(c.charStart, c.charStart + 4), c.emo, c.stance]), [
    ['Firs', 'calm', 'sincere'],
    ['Then', 'frustrated', 'sarcastic'],
    ['And ', 'happy', 'sincere'],
  ]);
  // an unquoted chain on the start line: the whole reply
  const w = 'All good here. But the deploy failed.';
  const u = buildSpeechRequest(`${w}\n<feel>\ncalm → frustrated\n</feel>`);
  assert.deepEqual(cuesAt(u), [['All good here.', 'calm', 'sincere'], ['But the deploy', 'frustrated', 'sincere']]);
});

test('several blocks without quoted words: feeling k from sentence k, the last one to the end', () => {
  const t = 'One. Two. Three. Four.';
  const r = placePlan(t, ['calm', 'curious', 'proud']);
  assert.deepEqual(r.cues.map((c) => [t.slice(c.charStart, c.charStart + 3), c.emo]), [['One', 'calm'], ['Two', 'curious'], ['Thr', 'proud']]);
  // a stance-only block keeps the emotion before it
  const s = placePlan('Fine. Just great.', ['frustrated', 'sarcastic']);
  assert.deepEqual(s.cues.map((c) => [c.charStart, c.emo, c.stance]), [[0, 'frustrated', 'sincere'], [6, 'frustrated', 'sarcastic']]);
  // no clause to start on: the first word past the share
  const w = 'one two three four five six seven eight';
  const p = placePlan(w, ['calm', 'happy']);
  assert.deepEqual(p.cues.map((c) => [w.slice(c.charStart, c.charStart + 4), c.emo]), [['one ', 'calm'], ['five', 'happy']]);
  // too short for every feeling: the extra one has no room (named), never a cue on top of another
  const tiny = placePlan('Ok.', ['calm', 'proud', 'happy']);
  assert.deepEqual(tiny.cues.map((c) => c.emo), ['calm']);
  assert.equal(tiny.dropped.filter((d) => /no room/.test(d)).length, 2);
});

test('what was read before keeps its meaning', () => {
  // blocks with quoted words: the last block counts, as before
  const t = 'Hello there. The build broke. Fixed now.';
  const r = placePlan(t, ['happy\n"The build broke": frustrated', 'calm\n"Fixed now": proud']);
  assert.deepEqual(r.cues.map((c) => [t.slice(c.charStart, c.charStart + 5), c.emo]), [['Hello', 'calm'], ['Fixed', 'proud']]);
  // one block with two lines and no quotes: CHANGED 12-09 (home MAIN on qwen4) — they share the reply like
  // anchorless blocks; the later line no longer takes the start back
  assert.deepEqual(placePlan(t, ['calm\nproud']).cues.map((c) => [c.charStart, c.emo]), [[0, 'calm'], [13, 'proud']]);
  // one block, one feeling: from the first word
  assert.deepEqual(placePlan(t, ['curious']).cues.map((c) => [c.charStart, c.emo]), [[0, 'curious']]);
  // a quote line with a comma between emotion and stance, no arrow: one cue, as before
  assert.deepEqual(meaning(parseFeelBlock('"x": proud, sincere').lines), [{ quote: 'x', emo: 'proud', stance: 'sincere' }]);
  // a hyphen inside words is no arrow
  assert.deepEqual(meaning(parseFeelBlock('"well-known": calm').lines), [{ quote: 'well-known', emo: 'calm', stance: 'sincere' }]);
});

test('sharePoints: sentences first, then clauses past each share, never backwards', () => {
  const t = 'Alpha beta gamma, delta epsilon; zeta eta — theta iota kappa.';
  const pts = sharePoints(t, 0, t.length, 3);
  assert.equal(pts.length, 3);
  assert.ok(pts[0] < pts[1] && pts[1] < pts[2]);
  assert.deepEqual(pts.map((p) => t.slice(p, p + 4)), ['Alph', 'zeta', 'thet']);
  assert.deepEqual(sharePoints(t, 0, t.length, 1), [0]);
});
