import assert from 'node:assert/strict';
import test from 'node:test';
import { filterItems } from './oz-list';

test('empty q returns everything in order', () => {
  const items = [
    { key: 'b', label: 'Beta' },
    { key: 'a', label: 'Alpha' },
    { key: 'c', sub: 'Gamma' },
  ];
  assert.deepEqual(filterItems(items, ''), items);
});

test('whitespace-only q behaves like empty', () => {
  const items = [
    { key: 'b', label: 'Beta' },
    { key: 'a', label: 'Alpha' },
  ];
  assert.deepEqual(filterItems(items, '   \t\n '), items);
});

test('case-insensitive substring match on key', () => {
  const items = [{ key: 'role-user' }, { key: 'role-admin' }];
  assert.deepEqual(filterItems(items, 'USER'), [{ key: 'role-user' }]);
  assert.deepEqual(filterItems(items, 'le-us'), [{ key: 'role-user' }]);
});

test('match on label', () => {
  const items = [
    { key: 'k1', label: 'Administrator' },
    { key: 'k2', label: 'Viewer' },
  ];
  assert.deepEqual(filterItems(items, 'admin'), [{ key: 'k1', label: 'Administrator' }]);
});

test('match on sub', () => {
  const items = [
    { key: 'k1', sub: 'Can edit everything' },
    { key: 'k2', sub: 'Read only' },
  ];
  assert.deepEqual(filterItems(items, 'only'), [{ key: 'k2', sub: 'Read only' }]);
});

test('no match returns empty array', () => {
  const items = [{ key: 'a', label: 'Alpha' }];
  assert.deepEqual(filterItems(items, 'zzz'), []);
});

test("query 'undefined' must not match items lacking label/sub", () => {
  const items = [{ key: 'solo' }, { key: 'other', label: 'Other', sub: 'Sub' }];
  assert.deepEqual(filterItems(items, 'undefined'), []);
});
