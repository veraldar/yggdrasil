// the header's key matrix (addendum 15, H1): roots first everywhere; back everywhere but MAIN; the sessions icon only on MAIN; ⋮ not on the list
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { headKeys, MORE_ITEMS } = await import('./header-keys.ts');

test('MAIN: roots · sessions · ⋮ — no back (one level up from MAIN is the root list, which roots opens)', () => {
  assert.deepEqual(headKeys('main'), { roots: true, back: false, sessions: true, more: true });
});
test('the session list: roots · back — no sessions key (this is the list), no ⋮ (none of the four keys lives on a list)', () => {
  assert.deepEqual(headKeys('list'), { roots: true, back: true, sessions: false, more: false });
});
test('a session: roots · back · ⋮ — no sessions key (back already goes to the list)', () => {
  assert.deepEqual(headKeys('session'), { roots: true, back: true, sessions: false, more: true });
});
test('no page has two keys to one place: back and sessions never together', () => {
  for (const p of ['main', 'list', 'session'])
    assert.ok(!(headKeys(p).back && headKeys(p).sessions), p);
});
test('⋮ holds the four session keys, in order', () => {
  assert.deepEqual([...MORE_ITEMS], ['details', 'context', 'search', 'settings']);
});
