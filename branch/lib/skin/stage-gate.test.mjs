// addendum 22 C8: a stage that said "ready" is never dropped as "not ready" — the gate decides at once, and a late timer lets what waits go first
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { stageGate } = await import('./stage-gate.ts');

const gate = () => {
  const seen = [];
  return { g: stageGate((s, why) => seen.push(why ? `${s}: ${why}` : s)), seen };
};
/** the page's task queue by hand, one task at a time: `due(ms)` runs the ONE earliest timer due by then (node's mock timers would run a
 *  task and the 0 ms task it queues in the same tick, which is the thing under test) */
const run = (fn) => {
  const real = [globalThis.setTimeout, globalThis.clearTimeout];
  let now = 0;
  let ids = 0;
  const q = new Map();
  globalThis.setTimeout = (f, ms = 0) => (q.set(++ids, { f, at: now + ms }), ids);
  globalThis.clearTimeout = (id) => void q.delete(id);
  const due = (ms) => {
    now += ms;
    const [id, t] =
      [...q].filter(([, x]) => x.at <= now).sort((x, y) => x[1].at - y[1].at)[0] ?? [];
    if (!t) return false;
    q.delete(id);
    t.f();
    return true;
  };
  /** every task due within `ms`, in order */
  const tick = (ms) => {
    for (let more = due(ms); more; more = due(0));
  };
  try {
    fn(tick, due);
  } finally {
    [globalThis.setTimeout, globalThis.clearTimeout] = real;
  }
};

test('ready, then the limit runs out in the same turn (no render between): it stays ready', () =>
  run((tick) => {
    const { g, seen } = gate();
    g.within(3000, 'not ready');
    g.ready();
    tick(3000);
    tick(1);
    assert.equal(g.state, 'ready');
    assert.deepEqual(seen, ['ready']);
  }));

test('the limit fires late with the ready message already waiting: the message is handled first, the stage is kept', () =>
  run((tick, due) => {
    const { g, seen } = gate();
    g.within(3000, 'not ready');
    assert.ok(due(9000), 'the late timer runs, before the message that waits');
    assert.equal(g.state, 'loading', 'the timer itself does not decide');
    g.ready(); // the waiting message
    tick(1);
    assert.equal(g.state, 'ready');
    assert.deepEqual(seen, ['ready']);
  }));

test('a stage that never says ready is dropped, once', () =>
  run((tick) => {
    const { g, seen } = gate();
    g.within(3000, 'not ready');
    tick(2999);
    assert.equal(g.state, 'loading');
    tick(1);
    tick(1);
    assert.equal(g.state, 'failed');
    assert.deepEqual(seen, ['failed: not ready']);
  }));

test('a failed stage does not come back, and says why once', () =>
  run((tick) => {
    const { g, seen } = gate();
    g.fail('frame error');
    g.ready();
    g.fail('again');
    tick(5000);
    assert.equal(g.state, 'failed');
    assert.deepEqual(seen, ['failed: frame error']);
  }));

test('the last limit is the one that runs (15 s for the bytes, then 3 s to draw); ready may still fail later', () =>
  run((tick) => {
    const { g, seen } = gate();
    g.within(15000, 'not loaded');
    tick(1000);
    g.within(3000, 'not ready');
    tick(3000);
    tick(1);
    assert.deepEqual(seen, ['failed: not ready']);
    const b = gate();
    b.g.ready();
    b.g.fail('under 15 fps for 10 s');
    assert.deepEqual(b.seen, ['ready', 'failed: under 15 fps for 10 s']);
  }));

test('stop(): no verdict after the stage left the page, also between the timer and its verdict', () =>
  run((tick, due) => {
    const { g } = gate();
    g.within(3000, 'not ready');
    assert.ok(due(3000));
    g.stop();
    tick(1);
    assert.equal(g.state, 'loading');
  }));

test('a verdict with a longer way (a live stage behind its envelope): it waits for that way, and an older limit no longer counts', () =>
  run((tick) => {
    const { g, seen } = gate();
    let then;
    g.within(3000, 'not ready', (v) => (then = v));
    tick(3000);
    tick(1);
    assert.equal(g.state, 'loading', 'nothing is decided before the way is done');
    g.ready();
    then();
    assert.deepEqual(seen, ['ready']);

    const b = gate();
    b.g.within(3000, 'the first limit', (v) => (then = v));
    tick(3000);
    b.g.within(3000, 'the second limit');
    then?.();
    assert.equal(b.g.state, 'loading', 'the first limit was replaced');
    const c = gate();
    c.g.within(3000, 'never', (v) => (then = v));
    tick(3000);
    tick(1);
    then();
    assert.deepEqual(c.seen, ['failed: never']);
  }));
