// The roots sheet's trunk key (owner 12-12: reachable from every computer's roots list).
// Run: node --test lib/trunk-href.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trunkHref } from './auth-mode.ts';

test('trunk mode: same-origin /trunk — the app is served from the trunk itself', () => {
  assert.equal(trunkHref(true, undefined), '/trunk');
  assert.equal(trunkHref(true, 'https://ljoolq.veraldar.org'), '/trunk');
});

test('devices / tailnet mode: the door knows the trunk — its /trunk page, trailing slashes trimmed', () => {
  assert.equal(
    trunkHref(false, 'https://ljoolq.veraldar.org'),
    'https://ljoolq.veraldar.org/trunk'
  );
  assert.equal(
    trunkHref(false, 'https://ljoolq.veraldar.org///'),
    'https://ljoolq.veraldar.org/trunk'
  );
});

test('no trunk known and not trunk mode: no key at all (empty href)', () => {
  assert.equal(trunkHref(false, undefined), '');
  assert.equal(trunkHref(false, ''), '');
});
