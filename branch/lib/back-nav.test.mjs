// the back arrow pops history when the page below is its target, else replaces (lib/back-nav.ts)
// Run: node --test lib/back-nav.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { backStep } = await import('./back-nav.ts');
const E = (...u) => u.map((url) => ({ url: 'http://h' + url }));

test('session → gallery: the arrow pops to the session (the old Link pushed it again)', () => {
  const e = E('/roots', '/session/main', '/artifacts?from=main');
  assert.equal(backStep('/session/main', e, 2), 'back');
});

test('list → gallery: the arrow pops; / and /roots are one screen', () => {
  assert.equal(backStep('/', E('/roots', '/artifacts'), 1), 'back');
  assert.equal(backStep('/roots', E('/', '/artifacts'), 1), 'back');
  assert.equal(backStep('/omarchy', E('/omarchy/', '/artifacts'), 1), 'back');
});

test('cold open (nothing below, or something else below): replace, never push', () => {
  assert.equal(backStep('/session/main', E('/artifacts?from=main'), 0), 'replace');
  assert.equal(backStep('/session/main', E('/api/artifact/x.html', '/artifacts?from=main'), 1), 'replace');
  assert.equal(backStep('/session/main', undefined, undefined), 'replace');
  assert.equal(backStep('/session/main', [], 3), 'replace');
});

test('the full trip ends on the list: simulated stack', () => {
  // [list, main] → gallery → artifact → back (gallery) → arrow → back → back
  let stack = ['/roots', '/session/main', '/artifacts?from=main', '/api/artifact/x.html'];
  let i = 3;
  i -= 1; // browser back from the artifact → gallery
  const step = backStep('/session/main', stack.map((url) => ({ url })), i);
  assert.equal(step, 'back');
  i -= 1; // history.back()
  assert.equal(stack[i], '/session/main');
  i -= 1; // the next back
  assert.equal(stack[i], '/roots');
});
