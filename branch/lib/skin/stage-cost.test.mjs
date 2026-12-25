// the two cost rules of a stage: levels on [data-levels] quantised to 1/64 with no write when unchanged (contract §4.1),
// and the main layer hidden when covered (§5)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { levelWriter, levelTarget, mainLayerVisibility, levelLoopOn, LEVEL_TICK_MS } =
  await import('./stage-cost.ts');

const el = () => {
  const writes = [];
  return { writes, style: { setProperty: (k, v) => writes.push([k, v]) } };
};
const doc = (marked) => {
  const root = el();
  const mark = marked ? el() : null;
  return {
    root,
    mark,
    d: { documentElement: root, querySelector: (s) => (s === '[data-levels]' ? mark : null) },
  };
};

test('levels go on the [data-levels] element when the stage marks one, else on <html>', () => {
  const a = doc(true);
  assert.equal(levelTarget(a.d), a.mark);
  const b = doc(false);
  assert.equal(levelTarget(b.d), b.root);
  const w = levelWriter();
  assert.ok(w(a.d, 0.5, 0.25));
  assert.deepEqual(a.mark.writes, [
    ['--v', '0.5'],
    ['--m', '0.25'],
  ]);
  assert.deepEqual(a.root.writes, [], 'nothing on <html> while a subtree is marked');
  assert.ok(levelWriter()(b.d, 0.5, 0.25));
  assert.deepEqual(b.root.writes, [
    ['--v', '0.5'],
    ['--m', '0.25'],
  ]);
});

test('levels are quantised to 1/64 and a write is skipped while the quantised pair is unchanged', () => {
  const a = doc(true);
  const w = levelWriter();
  assert.ok(w(a.d, 0.5, 0));
  // 0.5 + under a half step → the same step: no write
  assert.equal(w(a.d, 0.5 + 0.004, 0.003), false);
  assert.equal(w(a.d, 0.5 - 0.004, 0), false);
  assert.equal(a.mark.writes.length, 2);
  // a full step moves it
  assert.ok(w(a.d, 0.5 + 1 / 64, 0));
  assert.deepEqual(a.mark.writes.slice(-2), [
    ['--v', String(33 / 64)],
    ['--m', '0'],
  ]);
  // every written value is on the 1/64 grid, clamped to 0..1
  assert.ok(w(a.d, 7, -3));
  assert.deepEqual(a.mark.writes.slice(-2), [
    ['--v', '1'],
    ['--m', '0'],
  ]);
  for (const [, v] of a.mark.writes) assert.equal(Number.isInteger(Number(v) * 64), true, v);
});

test('a new document (the frame reloaded) gets the levels again, even when they did not move', () => {
  const w = levelWriter();
  const a = doc(false);
  const b = doc(false);
  assert.ok(w(a.d, 0.25, 0.25));
  assert.equal(w(a.d, 0.25, 0.25), false);
  assert.ok(w(b.d, 0.25, 0.25));
  assert.equal(w(null, 0.25, 0.25), false, 'no document: nothing to write, no throw');
});

test('the main layer is hidden when covered and visible again when uncovered', () => {
  assert.equal(mainLayerVisibility(true), 'hidden');
  assert.equal(mainLayerVisibility(false), 'visible');
});

const POSES = [
  'idle',
  'working',
  'delegating',
  'done',
  'error',
  'in',
  'out',
  'speaking',
  'listening',
];
const base = {
  ready: true,
  hidden: false,
  covered: false,
  pose: 'idle',
  handsFree: false,
  caption: false,
};

test('the level loop runs only while the mouth, the mic or the caption can move', () => {
  for (const pose of POSES) {
    const moves = pose === 'speaking' || pose === 'listening';
    assert.equal(levelLoopOn({ ...base, pose }), moves, `pose ${pose}`);
    // a caption line shown, or hands-free with its room up, keeps it going in any pose
    assert.equal(levelLoopOn({ ...base, pose, caption: true }), true, `caption in ${pose}`);
    assert.equal(levelLoopOn({ ...base, pose, handsFree: true }), true, `hands-free in ${pose}`);
  }
});

test('the level loop never runs for a stage that is not ready, a hidden document or a covered stage', () => {
  for (const pose of POSES)
    for (const caption of [false, true])
      for (const handsFree of [false, true]) {
        const on = { ...base, pose, caption, handsFree };
        assert.equal(levelLoopOn({ ...on, ready: false }), false);
        assert.equal(levelLoopOn({ ...on, hidden: true }), false);
        assert.equal(levelLoopOn({ ...on, covered: true }), false);
      }
});

test('the loop ticks at the live rate (25 Hz), not once per frame', () => {
  assert.equal(LEVEL_TICK_MS, 40);
});
