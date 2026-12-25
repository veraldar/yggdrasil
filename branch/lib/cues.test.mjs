// E2's state machine. Run: node --test lib/cues.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
const { LineCue, cuesOn } = await import('./cues.ts');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function rig(opts = {}) {
  const log = [];
  let t = 1_000_000;
  const c = new LineCue({ drop: () => log.push('drop'), back: () => log.push('back') }, () => t, 40, 1_000, opts.eligible);
  return { c, log, adv: (ms) => (t += ms) };
}

test('K1 a drop shorter than the threshold is silent, and so is its return', async () => {
  const { c, log } = rig();
  c.lost();
  await wait(10);
  c.back();
  await wait(60);
  assert.deepEqual(log, []);
});

test('K2 a drop past the threshold cues once, the return cues once, in reverse order of the pair', async () => {
  const { c, log } = rig();
  c.lost();
  await wait(80);
  c.lost(); // a second report of the same drop changes nothing
  await wait(40);
  c.back();
  c.back();
  assert.deepEqual(log, ['drop', 'back']);
});

test('K3 a flapping line cues once per debounce window', async () => {
  const { c, log, adv } = rig();
  for (let i = 0; i < 4; i++) {
    c.lost();
    await wait(80);
    adv(200); // 200 ms of the clock per flap: all inside the 1 s window
    c.back();
  }
  assert.deepEqual(log, ['drop', 'back']);
  adv(2_000); // the window is over: the next drop is news again
  c.lost();
  await wait(80);
  c.back();
  assert.deepEqual(log, ['drop', 'back', 'drop', 'back']);
});

test('K4 oz-cues=0 silences both', async () => {
  store.set('oz-cues', '0');
  assert.equal(cuesOn(), false);
  const { c, log } = rig();
  c.lost();
  await wait(80);
  c.back();
  assert.deepEqual(log, []);
  store.delete('oz-cues');
  assert.equal(cuesOn(), true);
});

test('K5 not eligible (hands-free left meanwhile): no cue, and no return cue for it', async () => {
  let ok = true;
  const { c, log } = rig({ eligible: () => ok });
  c.lost();
  ok = false;
  await wait(80);
  ok = true;
  c.back();
  assert.deepEqual(log, []);
});
