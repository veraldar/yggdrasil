import assert from 'node:assert/strict';
import { test } from 'node:test';
import { learnHomeName } from './learn-home-name.ts';

const rig = (answers) => {
  const waits = [];
  let n = 0;
  return { waits, asked: () => n, ask: async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a instanceof Error) throw a; return a; }, wait: async (ms) => void waits.push(ms) };
};
const tree = { home: { name: 'omarchy' } };

test('the first answer is enough: one request, no wait', async () => {
  const r = rig([tree]);
  assert.equal(await learnHomeName(r.ask, () => true, r.wait), 'omarchy');
  assert.deepEqual([r.asked(), r.waits], [1, []]);
});

test('a request that fails (no answer, an error) is made again, ever more slowly, 30 s at most', async () => {
  const r = rig([null, new Error('429'), null, null, null, null, tree]);
  assert.equal(await learnHomeName(r.ask, () => true, r.wait), 'omarchy');
  assert.deepEqual(r.waits, [2000, 4000, 8000, 16000, 30000, 30000]);
});

test('a tree without a name ends it: nothing to learn, no endless asking', async () => {
  const r = rig([{ roots: [] }]);
  assert.equal(await learnHomeName(r.ask, () => true, r.wait), '');
  assert.equal(r.asked(), 1);
});

test('the page left: no further request, and a late answer is not used', async () => {
  let live = true;
  const r = rig([null, tree]);
  assert.equal(await learnHomeName(r.ask, () => live, async () => void (live = false)), null);
  assert.equal(r.asked(), 1);
  live = true;
  assert.equal(await learnHomeName(async () => ((live = false), tree), () => live), null);
});
