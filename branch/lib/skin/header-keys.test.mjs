// the header's key matrix (addendum 15, H1): roots first everywhere; no back key anywhere (rev 2.8); the sessions icon only on MAIN; ⋮ not on the list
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

test('MAIN: roots · sessions · ⋮', () => {
  assert.deepEqual(headKeys('main'), { roots: true, sessions: true, more: true });
});
test('the session list: roots alone — no sessions key (this is the list), no ⋮ (none of the session keys lives on a list)', () => {
  assert.deepEqual(headKeys('list'), { roots: true, sessions: false, more: false });
});
test('a session: the same keys as MAIN — sessions too (addendum 22 C1)', () => {
  assert.deepEqual(headKeys('session'), { roots: true, sessions: true, more: true });
});
test('no page has a back key (rev 2.8, owner 12-23: back is the phone\'s)', () => {
  for (const p of ['main', 'list', 'session']) assert.ok(!('back' in headKeys(p)), p);
});
test('⋮ holds the two session keys, in order: log · context (addendum 22: search moved to the row; no settings key)', () => {
  assert.deepEqual([...MORE_ITEMS], ['details', 'context']);
});

test('the default layout is the one constant: row 1 trunk · artifacts · search · sessions, row 2 incognito · log · context', async () => {
  const { HEADER_DEFAULT } = await import('./header-default.ts');
  assert.deepEqual([...HEADER_DEFAULT.row1], ['roots', 'artifacts', 'search', 'sessions']);
  assert.deepEqual([...HEADER_DEFAULT.row2], ['incognito', 'log', 'context']);
});
