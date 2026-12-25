// The A/B switch's pure parts. Run: node --test lib/conv.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
const { readConv, writeConv, CONV_TOAST, CONV_DEFAULT, convLine } = await import('./conv.ts');

test('C1 a device is classic until its owner flips the chip (the default is one constant)', () => {
  assert.equal(CONV_DEFAULT, 'classic');
  assert.equal(readConv(), CONV_DEFAULT);
});

test('C2 the choice persists per device (oz-conv), both ways', () => {
  writeConv('new');
  assert.equal(store.get('oz-conv'), 'new');
  assert.equal(readConv(), 'new');
  writeConv('classic');
  assert.equal(store.get('oz-conv'), 'classic');
  assert.equal(readConv(), 'classic');
});

test('C3 anything else stored reads as the default', () => {
  store.set('oz-conv', 'wild');
  assert.equal(readConv(), CONV_DEFAULT);
});

test('C4 the toast says the two lines, nothing more', () => {
  assert.equal(CONV_TOAST.new, 'new conversation rules');
  assert.equal(CONV_TOAST.classic, 'classic');
});

test('C5 the diag line carries the mode', () => {
  assert.equal(convLine('new', 'duck on'), 'conv=new duck on');
});
