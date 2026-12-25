// S2's pure part. Run: node --test lib/quiet-gate.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { noteSound, noteMic, quietWait, quietFor, QUIET_MS } = await import('./quiet-gate.ts');

test('Q1 S2: a reply waits until 0.4 s after the last sound', () => {
  const t = 1_000_000;
  noteSound(t);
  assert.equal(quietWait(t), QUIET_MS);
  assert.equal(quietWait(t + 150), QUIET_MS - 150);
  assert.equal(quietWait(t + 400), 0);
  assert.equal(quietWait(t + 5000), 0);
});

test('Q2 an older sound never moves the last one back', () => {
  noteSound(2_000_000);
  noteSound(1_999_000);
  assert.equal(quietWait(2_000_100), QUIET_MS - 100);
});

test('Q3 quiet for = ms since the last sound', () => {
  noteSound(5_000_000);
  assert.equal(quietFor(5_002_500), 2500);
});

test('Q4 the rig can say the mic is not the owner', () => {
  globalThis.window = { __ozQuietIgnoreMic: true };
  noteMic(9_000_000);
  assert.equal(quietWait(9_000_001), 0);
  delete globalThis.window;
});
