// S2's pure part. Run: node --test lib/quiet-gate.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { noteSound, noteMic, quietWait, voiceWait, quietFor, voiceAt, QUIET_MS } = await import('./quiet-gate.ts');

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
  noteMic(2.2, 9_000_000);
  assert.equal(quietWait(9_000_001), 0);
  delete globalThis.window;
});

test('Q5 a talk-over is judged on his voice: a faint sound holds the gate and is not his voice; speech is both', () => {
  noteMic(0.2, 10_000_000); // under the bars' floor: nothing
  assert.equal(quietWait(10_000_001), 0);
  noteMic(0.9, 11_000_000); // room noise, the reply leaking back
  assert.equal(quietWait(11_000_000), QUIET_MS);
  assert.ok(voiceAt() < 11_000_000, 'not his voice');
  noteMic(2.2, 12_000_000);
  assert.equal(voiceAt(), 12_000_000);
  noteSound(13_000_000); // a rig's sound is his voice
  assert.equal(voiceAt(), 13_000_000);
});

test('Q6 asked again, only his voice keeps a reply waiting: a room noise holds the first ask and not the next', () => {
  noteMic(2.2, 20_000_000); // his voice
  assert.equal(voiceWait(20_000_100), QUIET_MS - 100);
  noteMic(1.0, 20_001_000); // noise, alone
  assert.equal(quietWait(20_001_000), QUIET_MS);
  assert.equal(voiceWait(20_001_000), 0);
});
