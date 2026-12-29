import assert from 'node:assert/strict';
import test from 'node:test';
import { noPicks, pickName, picksOf, rowsOf } from './registry.ts';

const line = (id, n, more = {}) => ({ id, repo: `acme/skin-${id}`, commit: n.repeat(40), sha256: n.repeat(64), kind: 'drawn', ...more });

test('a pick is the skin by its name; a line without one falls back to the id', () => {
  assert.equal(pickName(line('blob', 'a', { name: 'Mochi' })), 'Mochi');
  assert.equal(pickName(line('blob', 'a')), 'blob');
  assert.equal(pickName(line('blob', 'a', { name: '  ' })), 'blob');
});

test('an installed pack is no pick; another version of the same skin still is', () => {
  const lines = [line('blob', 'a'), line('vanta', 'b')];
  assert.deepEqual(picksOf(lines, [{ sha256: 'a'.repeat(64) }]).map((l) => l.id), ['vanta']);
  assert.deepEqual(picksOf(lines, [{ sha256: 'c'.repeat(64) }]).map((l) => l.id), ['blob', 'vanta']);
});

test('no picks: loading, an old brain, the reason, and all installed are four different words', () => {
  const all = [null, { available: false, reason: '' }, { available: true, reason: 'the skin list on GitHub could not be read just now' }, { available: true, reason: '' }].map(noPicks);
  assert.equal(new Set(all).size, 4);
  assert.match(all[2], /GitHub/);
});

test('an updated skin is one row: the pack installed last; the worn older one stays until the new one is worn', () => {
  const p = (id, sha256, installed) => ({ id, sha256, installed });
  const packs = [p('akari', 'old', 1), p('blob', 'b', 2), p('akari', 'new', 3)];
  const shas = (worn) => rowsOf(packs, worn).map((x) => x.sha256);
  assert.deepEqual(shas(null), ['b', 'new']);
  assert.deepEqual(shas('new'), ['b', 'new']);
  assert.deepEqual(shas('old'), ['old', 'b', 'new']);
  assert.deepEqual(rowsOf([p('x', '1'), p('y', '2')]).length, 2); // a brain that does not say when
});
