// the asks count behind the roots tile, the list's line and the sessions icon's badge: one definition
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { countAsks, asksUrl } = await import('../needs-count.ts');

test('a session asks when its card has a non-blank `needs`', () => {
  assert.equal(
    countAsks([
      { card: { needs: 'ship tonight?' } },
      { card: { needs: '  ' } },
      { card: null },
      {},
    ]),
    1
  );
});
test('archived sessions and the root-main card do not count', () => {
  assert.equal(
    countAsks([
      { archived: true, card: { needs: 'x' } },
      { card: { kind: 'root-main', needs: 'x' } },
      { card: { needs: 'y' } },
    ]),
    1
  );
});
test('anything that is not a list counts 0', () => {
  assert.equal(countAsks(null), 0);
  assert.equal(countAsks({ sessions: [] }), 0);
});
test('the home root reads its own list, another computer through home', () => {
  assert.equal(asksUrl(null), '/api/session');
  assert.equal(asksUrl('lab'), '/api/roots/lab/sessions');
});
