// Run: node --test lib/swipe-guard.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { inSideScroller } = await import('./swipe-guard.ts');
const el = (sc) => ({ closest: () => sc });
test('a target inside an overflowing code block is the block\'s gesture', () => {
  assert.equal(inSideScroller(el({ scrollWidth: 900, clientWidth: 300 })), true);
});
test('a code block that fits, or no block at all, lets the swipe through', () => {
  assert.equal(inSideScroller(el({ scrollWidth: 300, clientWidth: 300 })), false);
  assert.equal(inSideScroller(el(null)), false);
  assert.equal(inSideScroller(null), false);
  assert.equal(inSideScroller({}), false);
});
