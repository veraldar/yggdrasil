// The roots sheet's trunk key (owner 12-12: reachable from every computer's roots list).
// The key is ALWAYS same-origin /trunk — separate installs must never cross-link (12-12 fix: in
// devices mode the link used to open the door's known trunk address, which on ap pointed at a
// different install entirely).
// Run: node --test lib/trunk-href.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trunkHref } from './auth-mode.ts';

test('trunk mode: same-origin /trunk — the app is served from the trunk itself', () => {
  assert.equal(trunkHref(true, undefined), '/trunk');
  assert.equal(trunkHref(true, 'https://trunk.example.org'), '/trunk');
});

test('devices / tailnet mode, trunk known: same-origin /trunk — never the foreign address', () => {
  assert.equal(trunkHref(false, 'https://trunk.example.org'), '/trunk');
  assert.equal(trunkHref(false, 'https://trunk.example.org///'), '/trunk');
});

test('devices / tailnet mode, no trunk known: still same-origin /trunk (the key always renders)', () => {
  assert.equal(trunkHref(false, undefined), '/trunk');
  assert.equal(trunkHref(false, ''), '/trunk');
});
