// 12-30, the sessions page: a swipe closes instead of erasing; suggested and closed rows.
// Run: node --test lib/session-close.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bustCache, sharedClosed } from './oc-cache.ts';
import { closedRows, closedUnder, suggestedOf } from './session-close.ts';
import { pickListed } from './session-list-pick.ts';

const s = (id, over = {}) => ({ id, title: id, parentID: 'main', time: { updated: 1 }, ...over });

test('a mark stands until the session is closed or the owner writes in it', () => {
  const m = { by: 'MAIN', at: 100, why: 'done' };
  assert.deepEqual(suggestedOf(s('a', { close_suggested: m, time: { user: 99 } })), m);
  assert.equal(suggestedOf(s('a', { close_suggested: m, time: { user: 101 } })), null);
  assert.equal(suggestedOf(s('a', { close_suggested: m, archived: true })), null);
  assert.equal(suggestedOf(s('a')), null);
});

test('one closed row per close, the latest first; what closed with it is counted, not listed', () => {
  const all = [
    s('main', { parentID: null }),
    s('lead', { archived: true, time: { archived: 10 } }),
    s('kid', { parentID: 'lead', archived: true, time: { archived: 10 } }),
    s('grandkid', { parentID: 'kid', archived: true, time: { archived: 10 } }),
    s('open', {}),
    s('sub', { parentID: 'open', archived: true, time: { archived: 20 } }),
    s('orphan', { parentID: 'gone', archived: true, time: { archived: 5 } }),
    s('peer', { archived: true, card: { kind: 'root-main' } }),
  ];
  assert.deepEqual(
    closedRows(all).map((x) => x.id),
    ['sub', 'lead', 'orphan']
  );
  assert.equal(closedUnder(all)('lead'), 2);
  assert.equal(closedUnder(all)('sub'), 0);
});

test('a parent loop ends', () => {
  const all = [
    s('a', { parentID: 'b', archived: true }),
    s('b', { parentID: 'a', archived: true }),
  ];
  assert.equal(closedUnder(all)('a'), 1);
});

test('the limit never hides a suggested session', () => {
  const many = Array.from({ length: 40 }, (_, i) => s(`n${i}`, { time: { updated: 1000 + i } }));
  const old = s('old', { close_suggested: { by: 'MAIN', at: 9, why: 'x' }, time: { updated: 1 } });
  assert.ok(pickListed([...many, old]).some((x) => x.id === 'old'));
  assert.ok(!pickListed([...many, s('old')]).some((x) => x.id === 'old'));
});

test('the closed list is read once for everyone, again after a bust, and a failure is not kept', async () => {
  let reads = 0;
  const read = async () => ++reads;
  assert.deepEqual(await Promise.all([sharedClosed(read), sharedClosed(read)]), [1, 1]);
  assert.equal(await sharedClosed(read), 1);
  bustCache();
  assert.equal(await sharedClosed(read), 2);
  bustCache();
  await assert.rejects(sharedClosed(async () => Promise.reject(new Error('down'))));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await sharedClosed(read), 3);
});
