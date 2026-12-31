// R1230-2: the loading screen over a page whose skin is not complete: up from the start, down once, never for ever
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { dressVeil, DRESS_MAX_MS } = await import('./dress.ts');

const rig = (up = false) => {
  const log = [];
  let frame = null;
  let cap = null;
  const v = dressVeil(
    {
      show: () => log.push('show'),
      hide: (late) => log.push(late ? 'hide late' : 'hide'),
      settle: (f) => ((frame = f), () => (frame = null)),
      timer: (f, ms) => (assert.equal(ms, DRESS_MAX_MS), (cap = f), () => (cap = null)),
    },
    up
  );
  return { v, log, frame: () => frame?.(), cap: () => cap?.(), capSet: () => cap !== null };
};

test('put up while something is missing, taken down one frame after the last of it', () => {
  const r = rig();
  r.v.set('/a|', 'wait');
  r.v.set('/a|', 'wait');
  assert.deepEqual(r.log, ['show']);
  r.v.set('/a|', 'ready');
  assert.deepEqual(r.log, ['show'], 'the frame has to come first');
  r.frame();
  assert.deepEqual(r.log, ['show', 'hide']);
  assert.ok(!r.capSet());
});
test('what the last answer brought in (the figure of a name that just came) still holds it', () => {
  const r = rig(true);
  r.v.set('/a|', 'ready');
  r.v.set('/a|', 'wait');
  r.frame();
  assert.deepEqual(r.log, []);
  r.v.set('/a|', 'ready');
  r.frame();
  assert.deepEqual(r.log, ['hide']);
});
test('never twice on one page: a poll, another skin picked, a stage that starts again', () => {
  const r = rig();
  r.v.set('/a|', 'ready');
  r.frame();
  r.v.set('/a|', 'wait');
  assert.deepEqual(r.log, []);
  r.v.set('/b|', 'wait');
  assert.deepEqual(r.log, ['show'], 'the next page is an opening again');
});
test('never for ever: the cap shows the page as it is, and it stays shown', () => {
  const r = rig(true);
  r.v.set('/a|', 'wait');
  r.cap();
  r.v.set('/a|', 'wait');
  assert.deepEqual(r.log, ['hide late']);
});
test('nobody can say yet: the page stays as it is, and the answer still counts', () => {
  const r = rig();
  r.v.set('/a|', 'unknown');
  assert.deepEqual(r.log, []);
  r.v.set('/a|', 'wait');
  assert.deepEqual(r.log, ['show']);
});
test('no skin worn after all: the screen the first frame had goes', () => {
  const r = rig(true);
  r.v.set('/a|', 'ready');
  r.frame();
  assert.deepEqual(r.log, ['hide']);
});
