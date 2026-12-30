// The computers waiting to join, as the trunk lists them (R1227-22/23), and who may add them.
// Run: node --test lib/pending-joins.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lib from './pending-joins.ts';

const NOW = Date.parse('2026-12-27T18:00:00Z');
// one card of GET /t/roots/pending, field for field as trunk/src/v1/roots/mod.rs card() writes it
const CARD = {
  id: 'enr_unit1',
  hostname: 'mac-studio',
  name: 'sif',
  os: 'macos',
  arch: 'arm64',
  version: '1.0.0',
  build_id: 'b',
  has_app: true,
  has_voice: false,
  wg_fp: 'AB12-CD34',
  root_fp: 'k',
  dtls_fp: '',
  status: 'pending',
  created_at: NOW - 100_000,
  expires_in: 1700,
  region_mismatch: false,
  needs_code: false,
  trunk: 'https://trunk.example.org',
};
const left = (j, now = NOW) => Math.max(0, Math.round((Date.parse(j.expires_at) - now) / 1000));

test('a live request keeps its time: the trunk sends expires_in (seconds), not expires_at', () => {
  const [j] = lib.pendingFromTrunk([CARD], NOW);
  assert.equal(left(j), 1700);
  assert.equal(lib.secondsLeft(j, NOW), 1700);
  assert.equal(lib.secondsLeft(j, NOW + 60_000), 1640);
  assert.equal(j.name, 'sif');
  assert.equal(j.approve_url, '/auth/root?e=enr_unit1');
});

test('expires_at (RFC 3339 or unix ms) is still read', () => {
  const at = NOW + 240_000;
  const { expires_in: _, ...card } = CARD;
  for (const expires_at of [at, new Date(at).toISOString()])
    assert.equal(
      lib.secondsLeft(lib.pendingFromTrunk([{ ...card, expires_at }], NOW)[0], NOW),
      240
    );
});

test('over is 0; a request without a readable time is not called expired', () => {
  assert.equal(lib.secondsLeft(lib.pendingFromTrunk([{ ...CARD, expires_in: 0 }], NOW)[0], NOW), 0);
  const { expires_in: _, ...card } = CARD;
  for (const c of [card, { ...card, expires_at: 'soon' }, { ...card, expires_in: null }])
    assert.equal(lib.secondsLeft(lib.pendingFromTrunk([c], NOW)[0], NOW), null);
});

test('only an admin device may add: the role of THIS device in GET /t/me, not the account’s', () => {
  const me = (device, account = 'admin') => ({
    account: { role: account },
    device: { id: 'dev_1', role: device },
  });
  assert.equal(lib.mayApprove(me('admin')), true);
  assert.equal(lib.mayApprove(me('member')), false);
  assert.equal(lib.mayApprove(me('member', 'member')), false);
  // the trunk's own word goes first: its permissions page can allow a user branch
  assert.equal(lib.mayApprove({ ...me('member'), may_join: true }), true);
  assert.equal(lib.mayApprove({ ...me('member'), may_join: false }), false);
  for (const x of [null, {}, { account: { role: 'admin' } }, { device: 'dev_1' }])
    assert.equal(lib.mayApprove(x), null);
});
