// Mark table + framing (vanta emotion sync). Run: node --test lib/mood-sync.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { MarkTable, moodEvent } = await import('./mood-sync.ts');
const { FrameDecoder, encodeFrame, encodeMark, FRAME_PCM } = await import('./tts-frames.ts');

const R = 24000;
const pieces = [
  { startSample: 0, samples: 10 * R },
  { startSample: 10 * R, samples: 10 * R },
  { startSample: 20 * R, samples: 5 * R },
];

test('a mark fires when the PLAYING piece reaches its offset, once', () => {
  const t = new MarkTable();
  t.add(0, 0, 'curious', 'wrapper');
  t.add(1, 12 * R, 'proud', 'wrapper');
  assert.deepEqual(t.due(pieces, 0, 0, R).map((m) => m.emo), ['curious']);
  assert.deepEqual(t.due(pieces, 0, 9.9, R), []); // proud lives in piece 1
  assert.deepEqual(t.due(pieces, 1, 1.9, R), []);
  const f = t.due(pieces, 1, 2.0, R);
  assert.deepEqual(f.map((m) => [m.emo, m.mood]), [['proud', 'done']]);
  assert.deepEqual(t.due(pieces, 1, 2.5, R), []);
});

test('media time only: the same currentTime fires the same mark at any playbackRate', () => {
  for (const _rate of [1, 1.5, 2]) {
    const t = new MarkTable();
    t.add(0, 5 * R, 'calm', 'wrapper');
    assert.equal(t.due(pieces, 0, 4.999, R).length, 0);
    assert.equal(t.due(pieces, 0, 5.0, R).length, 1);
  }
});

test('lead fires early; unknown emos are no marks; a late mark after a seek collapses to the latest', () => {
  const t = new MarkTable();
  t.add(0, 5 * R, 'calm', 'wrapper');
  assert.equal(t.due(pieces, 0, 4.9, R, 0.1).length, 1);
  t.add(1, 1, 'excited', 'wrapper');
  t.add(2, 2, undefined, 'wrapper');
  assert.equal(t.marks.length, 1);
  const s = new MarkTable();
  s.add(0, 1 * R, 'curious', 'wrapper');
  s.add(1, 3 * R, 'focused', 'wrapper');
  s.add(2, 12 * R, 'proud', 'wrapper');
  const got = s.due(pieces, 1, 5, R); // jumped to 15 s: both earlier marks are stale
  assert.deepEqual(got.map((m) => m.emo), ['proud']);
});

test('rearm after a seek back replays from the place; the look for that place applies', () => {
  const t = new MarkTable();
  t.add(0, 0, 'curious', 'wrapper');
  t.add(1, 4 * R, 'proud', 'wrapper');
  t.due(pieces, 0, 6, R);
  t.rearm(2 * R);
  const got = t.due(pieces, 0, 2, R);
  assert.deepEqual(got.map((m) => m.emo), ['curious']);
  assert.deepEqual(t.due(pieces, 0, 4.0, R).map((m) => m.emo), ['proud']);
});

test('estimate: character share; re-anchors until fired; never overrides a wrapper mark', () => {
  const segs = [
    { emo: null, charStart: 0 },
    { emo: 'proud', charStart: 100 },
    { emo: 'happy', charStart: 300 },
  ];
  const t = new MarkTable();
  t.estimate(segs, 400, 40 * R);
  assert.deepEqual(t.marks.map((m) => [m.emo, m.at / R, m.via]), [['proud', 10, 'estimate'], ['happy', 30, 'estimate']]);
  t.estimate(segs, 400, 36 * R); // the stream ended shorter
  assert.deepEqual(t.marks.map((m) => m.at / R), [9, 27]);
  t.add(2, 28 * R, 'happy', 'wrapper');
  t.estimate(segs, 400, 20 * R);
  assert.deepEqual(t.marks.map((m) => [m.at / R, m.via]), [[10 / 2, 'estimate'], [28, 'wrapper']]);
});

test('the event carries the schema', () => {
  const t = new MarkTable();
  t.add(3, 36000, 'Proud', 'wrapper');
  const e = moodEvent(t.marks[0], R, 1.52, 1_700_000_000_000);
  assert.deepEqual({ ...e }, { emo: 'proud', mood: 'done', source: 'tag', t: 1.5, ms: 250, via: 'wrapper', ct: 1.52, at: 1_700_000_000 });
});

test('frames: any split of the stream decodes the same; unknown types skip; garbage lengths throw', () => {
  const pcm = new Uint8Array([1, 0, 2, 0, 3, 0]);
  const wire = [encodeMark({ i: 0, emo: 'calm', mood: 'idle', sample: 0 }), encodeFrame(FRAME_PCM, pcm), encodeFrame(9, new Uint8Array([7])), encodeMark({ i: 1, emo: 'proud', mood: 'done', sample: 3 })];
  const all = new Uint8Array(wire.reduce((n, w) => n + w.length, 0));
  let o = 0;
  for (const w of wire) (all.set(w, o), (o += w.length));
  for (const step of [1, 2, 3, 5, 7, 1000]) {
    const d = new FrameDecoder();
    const got = [];
    for (let i = 0; i < all.length; i += step) got.push(...d.push(all.subarray(i, i + step)));
    assert.deepEqual(got.map((f) => f.type), ['mark', 'pcm', 'mark'], `step ${step}`);
    assert.deepEqual([...got[1].data], [...pcm]);
    assert.equal(got[2].mark.sample, 3);
  }
  assert.throws(() => new FrameDecoder().push(new Uint8Array([1, 255, 255, 255, 255])));
});
