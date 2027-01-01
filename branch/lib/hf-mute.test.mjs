// node --test branch/lib/hf-mute.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEAD_AFTER_MS, MUTE_KEY, OPEN_AFTER_MS, barsLabel, micStep, notTheirReply, openAfter, saveMicOff, savedMicOff } from './hf-mute.ts';

const store = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), m };
};
const step = (off, ev, conv = 'classic') => micStep(conv, off, ev);
const tap = (words) => ({ kind: 'tap', words });

test('rule 1: a sent turn turns the mic off; a mic off by hand stays off by hand', () => {
  assert.deepEqual(step(null, { kind: 'sent' }), { off: 'sent', act: 'shut' });
  assert.deepEqual(step('sent', { kind: 'sent' }), { off: 'sent', act: 'none' });
  assert.deepEqual(step('hand', { kind: 'sent' }), { off: 'hand', act: 'none' });
});

test('rule 2: one tap on the bars — send, off by hand, or on; never a send while off', () => {
  assert.deepEqual(step(null, tap(true)), { off: null, act: 'send' });
  assert.deepEqual(step(null, tap(false)), { off: 'hand', act: 'shut' });
  for (const off of ['sent', 'hand']) for (const words of [false, true]) assert.deepEqual(step(off, tap(words)), { off: null, act: 'open' });
});

test('rules 3 and 4: nothing left to wait for opens a sent mic, never one turned off by hand', () => {
  assert.deepEqual(step('sent', { kind: 'nothing-left' }), { off: null, act: 'open' });
  assert.deepEqual(step('hand', { kind: 'nothing-left' }), { off: 'hand', act: 'none' });
  assert.deepEqual(step(null, { kind: 'nothing-left' }), { off: null, act: 'none' });
});

test('rule 4: hands-free begun or ended clears either reason', () => {
  for (const off of [null, 'sent', 'hand']) assert.equal(step(off, { kind: 'hands-free' }).off, null);
});

test('rule 6: the chip flipped to "new" opens a sent mic and leaves a hand one; back to "classic" changes nothing', () => {
  assert.deepEqual(step('sent', { kind: 'conv' }, 'new'), { off: null, act: 'open' });
  assert.deepEqual(step('hand', { kind: 'conv' }, 'new'), { off: 'hand', act: 'none' });
  for (const off of [null, 'sent', 'hand']) assert.deepEqual(step(off, { kind: 'conv' }, 'classic'), { off, act: 'none' });
});

test('"new": the bars send, a sent turn leaves the mic alone', () => {
  for (const off of [null, 'hand']) {
    assert.deepEqual(step(off, tap(false), 'new'), { off, act: 'send' });
    assert.deepEqual(step(off, { kind: 'sent' }, 'new'), { off, act: 'none' });
  }
});

test('rule 8: the bars say what the tap will do', () => {
  assert.equal(barsLabel('classic', null, false), 'turn the mic off');
  assert.equal(barsLabel('classic', null, true), 'send what you said');
  assert.equal(barsLabel('classic', 'sent', true), 'turn the mic on');
  assert.equal(barsLabel('classic', 'hand', false), 'turn the mic on');
  assert.equal(barsLabel('new', null, false), 'send what you said');
  assert.equal(barsLabel('new', 'hand', false), 'send what you said');
});

test('rule 3: when a sent mic may open — never into speech or a send; late only when a turn is out and nothing comes', () => {
  const f = { up: true, speaking: false, committing: false, owed: true, processing: false, running: false };
  assert.equal(openAfter(f), OPEN_AFTER_MS);
  assert.equal(openAfter({ ...f, processing: true }), DEAD_AFTER_MS);
  assert.equal(openAfter({ ...f, processing: true, running: true }), null);
  // after a refresh the run shows before the label does
  assert.equal(openAfter({ ...f, running: true }), null);
  for (const k of ['speaking', 'committing']) for (const owed of [false, true]) assert.equal(openAfter({ ...f, owed, [k]: true }), null);
  assert.equal(openAfter({ ...f, up: false }), null);
  assert.ok(DEAD_AFTER_MS > OPEN_AFTER_MS);
});

test('rule 3: once their reply is over, a run that is not theirs never holds the mic', () => {
  const f = { up: true, speaking: false, committing: false, owed: false, processing: false, running: true };
  assert.equal(openAfter(f), OPEN_AFTER_MS);
  assert.equal(openAfter({ ...f, processing: true }), OPEN_AFTER_MS); // the page took that run up: still not theirs
});

test('rule 7: the reason outlives the page; on leaves nothing behind', () => {
  const s = store();
  assert.equal(savedMicOff('classic', s), null);
  for (const off of ['hand', 'sent']) {
    saveMicOff(off, s);
    assert.equal(savedMicOff('classic', s), off);
  }
  saveMicOff(null, s);
  assert.equal(s.m.has(MUTE_KEY), false);
});

test('a mute saved by the key before this build reads as "by hand"; "new" never restores a sent mic', () => {
  const s = store();
  s.setItem(MUTE_KEY, '1');
  assert.equal(savedMicOff('classic', s), 'hand');
  assert.equal(savedMicOff('new', s), 'hand');
  saveMicOff('sent', s);
  assert.equal(savedMicOff('new', s), null);
});

test('a store that refuses (private mode) reads as "on" and never throws', () => {
  const no = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  saveMicOff('sent', no);
  saveMicOff(null, no);
  assert.equal(savedMicOff('classic', no), null);
});

test('rule 3: only the answer to the sent turn ends its wait — not a report, not a reply that was there before', () => {
  assert.equal(notTheirReply({ time: 20 }, 10), false);
  assert.equal(notTheirReply({ time: 20, autoReply: true }, 10), true);
  assert.equal(notTheirReply({ time: 10 }, 10), true);
  assert.equal(notTheirReply(undefined, 10), false); // unknown (a line of the page's own): the wait ends, never a dead mic
});
