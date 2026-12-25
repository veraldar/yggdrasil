// node --test branch/lib/hf-mute.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MUTE_KEY, saveMute, savedMute } from './hf-mute.ts';

const store = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), m };
};

test('nothing saved = the mic is on', () => assert.equal(savedMute(store()), false));
test('muted outlives the page, unmuted leaves nothing behind', () => {
  const s = store();
  saveMute(true, s);
  assert.equal(savedMute(s), true);
  saveMute(false, s);
  assert.equal(savedMute(s), false);
  assert.equal(s.m.has(MUTE_KEY), false);
});
test('a store that refuses (private mode) reads as "on" and never throws', () => {
  const no = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  saveMute(true, no);
  saveMute(false, no);
  assert.equal(savedMute(no), false);
});
