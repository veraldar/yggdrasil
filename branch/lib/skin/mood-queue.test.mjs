// Mood queue + sources, deterministic, NO audio, fake clock. Run: node --test lib/skin/mood-queue.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    return next(spec === '../mood-tags' ? '../mood-tags.ts' : spec, ctx);
  },
});
const { MoodQueue } = await import('./mood-queue.ts');
const { estimateItems, mouthAt, mouthLevels, tableItems } = await import('./mood-sources.ts');
const { parseMoodTags } = await import('../mood-tags.ts');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);
function rig() {
  const log = [];
  const q = new MoodQueue({ fire: (e) => log.push(['fire', e.emo, e.mood, e.t, e.ms]), end: () => log.push(['end']) });
  return { q, log };
}
const sum = (w) => Object.values(w).reduce((a, b) => a + b, 0);

test('(a) table: nothing fires early; the neutral pose holds; each item fires once, in order', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[6, 'happy'], [1, 'curious'], [3.2, 'proud', 250]]));
  let r = q.tick(0);
  assert.equal(r.active, null);
  assert.deepEqual([r.weights.calm, r.lastFired], [1, null]);
  r = q.tick(0.99);
  assert.equal(log.length, 0);
  r = q.tick(1.0);
  assert.equal(r.active, 'curious');
  near(r.weights.calm, 1); // a fade starts at its own time
  q.tick(1.05);
  q.tick(1.05);
  assert.deepEqual(log, [['fire', 'curious', 'work', 1, 250]]);
});

test('crossfade over ms with ease in-out: start, midpoint, end; weights always sum to 1', () => {
  const { q } = rig();
  q.enqueue(tableItems([[1, 'curious'], [3.2, 'proud', 250]]));
  q.tick(1);
  near(q.tick(1.125).weights.curious, 0.5);
  near(q.tick(1.125).weights.calm, 0.5);
  near(q.tick(1.0625).weights.curious, 0.15625); // p=.25 → smoothstep
  near(q.tick(1.25).weights.curious, 1);
  near(q.tick(3.0).weights.curious, 1);
  near(q.tick(3.2).weights.curious, 1);
  const m = q.tick(3.325);
  near(m.weights.curious, 0.5);
  near(m.weights.proud, 0.5);
  assert.equal(m.active, 'proud');
  near(q.tick(3.45).weights.proud, 1);
  const q2 = rig().q;
  q2.enqueue(tableItems([[1, 'curious'], [3.2, 'proud'], [3.3, 'happy']]));
  for (let t = 0; t < 6; t += 0.013) near(sum(q2.tick(t).weights), 1, 1e-9);
});

test('a new item during a fade starts from where the fade is; ms override honoured', () => {
  const { q } = rig();
  q.enqueue(tableItems([[1, 'happy', 1000], [1.5, 'frustrated', 100]]));
  const r = q.tick(1.5);
  near(r.weights.happy, 0.5); // smoothstep(.5) of the 1000 ms fade
  near(r.weights.calm, 0.5);
  near(q.tick(1.55).weights.frustrated, 0.5);
  near(q.tick(1.6).weights.frustrated, 1);
});

test('unknown or missing emo holds the current expression and never throws', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[1, 'proud']]));
  q.enqueue([{ at_media_seconds: 2, emo: 'excited' }, { at_media_seconds: 3 }, { emo: 'happy' }, null, undefined, { at_media_seconds: NaN, emo: 'calm' }, { at_media_seconds: 4, emo: 7 }]);
  q.enqueue('junk');
  for (const t of [0.5, 1, 2, 3, 4, 10]) q.tick(t);
  assert.deepEqual(log.map((l) => l[1]), ['proud']);
  near(q.tick(10).weights.proud, 1);
  assert.doesNotThrow(() => q.tick(NaN));
  assert.doesNotThrow(() => q.setMouth(undefined));
});

test('case-insensitive emo; moods map to the base states', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[0, 'CALM'], [1, 'Determined'], [2, 'frustrated'], [3, 'Curious'], [4, 'focused'], [5, 'happy']]));
  q.tick(9);
  assert.deepEqual(log.map((l) => [l[1], l[2]]), [['calm', 'idle'], ['determined', 'deleg'], ['frustrated', 'err'], ['curious', 'work'], ['focused', 'work'], ['happy', 'idle']]);
});

test('clear on stop: queue empty, neutral pose, mood-end, nothing fires afterwards', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[1, 'proud'], [5, 'happy']]));
  q.tick(2);
  q.clear();
  const r = q.tick(6);
  assert.equal(r.active, null);
  assert.equal(r.lastFired, null);
  assert.equal(r.weights.calm, 1);
  assert.deepEqual(log.at(-1), ['end']);
  assert.equal(log.filter((l) => l[0] === 'fire').length, 1);
});

test('seek back replays silently and announces only the look that applies there', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[1, 'curious'], [4, 'proud'], [8, 'happy']]));
  q.tick(9);
  log.length = 0;
  const r = q.tick(5);
  assert.equal(r.active, 'proud');
  near(r.weights.proud, 1);
  assert.deepEqual(log.map((l) => l[1]), ['proud']);
  q.tick(9);
  assert.deepEqual(log.map((l) => l[1]), ['proud', 'happy']);
  log.length = 0;
  q.tick(0.2); // before the first item: neutral again
  assert.deepEqual(log, [['end']]);
});

test('replaceUnfired keeps what fired and re-anchors the rest', () => {
  const { q, log } = rig();
  q.enqueue(tableItems([[1, 'curious'], [10, 'proud']]));
  q.tick(2);
  q.replaceUnfired(tableItems([[1, 'curious'], [6, 'proud']]));
  q.tick(5.9);
  assert.equal(log.length, 1);
  q.tick(6);
  assert.deepEqual(log.map((l) => l[1]), ['curious', 'proud']);
});

test('(b) estimate from a parsed reply, fake clock: starts, correction when the real length is known', () => {
  const s = 'This sentence is deliberately long enough to stand alone as its own spoken segment today.';
  const p = parseMoodTags(`[curious] ${s} [proud] ${s} [happy] ${s}`);
  const total = p.speech.length;
  const items = estimateItems(p.segments, total);
  const dur = total / 14;
  assert.deepEqual(items.map((i) => i.emo), ['curious', 'proud', 'happy']);
  near(items[1].at_media_seconds, (p.segments[1].charStart / total) * dur);
  const { q, log } = rig();
  q.enqueue(items);
  q.tick(items[1].at_media_seconds - 0.01);
  assert.deepEqual(log.map((l) => l[1]), ['curious']);
  // the audio turns out shorter (20 s): the unfired marks move
  q.replaceUnfired(estimateItems(p.segments, total, { durationSec: 20 }));
  near(q.tick(20 * (p.segments[1].charStart / total) - 0.01).weights.proud, 0);
  assert.equal(q.tick(20 * (p.segments[1].charStart / total) + 0.01).active, 'proud');
  assert.deepEqual(estimateItems(p.segments, 0), []);
  assert.deepEqual(estimateItems([{ emo: null, charStart: 0 }], 10), []); // untagged lead: nothing
});

test('mouth: setMouth clamps; PCM RMS over 40 ms windows', () => {
  const { q } = rig();
  q.setMouth(3);
  assert.equal(q.tick(0).mouth, 1);
  q.setMouth(-1);
  assert.equal(q.tick(0).mouth, 0);
  const R = 24000;
  const pcm = new Int16Array(R); // 1 s: 0.5 s silence, 0.5 s tone
  for (let i = R / 2; i < R; i++) pcm[i] = Math.round(Math.sin((i * 2 * Math.PI * 200) / R) * 12000);
  const lv = mouthLevels(pcm, R);
  assert.equal(lv.length, 25);
  assert.equal(mouthAt(lv, 0.2), 0);
  assert.ok(mouthAt(lv, 0.75) > 0.8);
  assert.equal(mouthAt(lv, 5), 0);
});

test('stance rides each item (spec rev 4): sincere by default, sarcastic/deadpan kept, junk = sincere; seek replays it', () => {
  const fired = [];
  const q = new MoodQueue({ fire: (e) => fired.push([e.emo, e.stance, +e.t.toFixed(2)]), end() {} });
  q.enqueue([
    { at_media_seconds: 0, emo: 'calm' },
    { at_media_seconds: 1, emo: 'frustrated', stance: 'sarcastic' },
    { at_media_seconds: 2, emo: 'determined', stance: 'Deadpan' },
    { at_media_seconds: 3, emo: 'proud', stance: 'ironic' },
  ]);
  for (let t = 0; t <= 3.5; t += 0.25) q.tick(t);
  assert.deepEqual(fired, [
    ['calm', 'sincere', 0],
    ['frustrated', 'sarcastic', 1],
    ['determined', 'deadpan', 2],
    ['proud', 'sincere', 3],
  ]);
  assert.equal(q.tick(1.5).lastFired.stance, 'sarcastic'); // a seek back: the stance in force there
});
