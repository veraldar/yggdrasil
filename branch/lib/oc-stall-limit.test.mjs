// 12-14 friction 6804 (3): the app's 10-min stall watchdog aborted remote turns that were only
// waiting for a quota reset (#6735/#6743: a lab session started by home, no stream events while it
// held). Run: node --test lib/oc-stall-limit.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const MIN = 60_000;
const { stallLimitMs, STALL_MS, REMOTE_HOLD_MS } = await import('./oc-stall-limit.ts');

test('an ordinary run keeps the 10-minute limit', () => {
  assert.equal(stallLimitMs({}, Date.now()), STALL_MS);
  assert.equal(stallLimitMs(null, Date.now()), STALL_MS);
  assert.equal(STALL_MS, 10 * MIN);
});

test('a session another root started (report_to) is never stall-aborted', () => {
  assert.equal(stallLimitMs({ report_to: { root: 'omarchy', session: 'ses_p' } }, Date.now()), Infinity);
});

test('a session held for a quota reset is not stalled until it passes', () => {
  const now = Date.now();
  assert.equal(stallLimitMs({ paused: { until: now + 30 * MIN } }, now), Infinity);
  assert.equal(stallLimitMs({ paused: { until: now - 1 } }, now), STALL_MS, 'a reset that is past holds nothing');
});

test("the proxy of another root's session waits for that root's own quota wait (6 h cap), not 10 min", () => {
  const limit = stallLimitMs({ remote: { root: 'omarchy-lab', session: 'ses_x' } }, Date.now());
  assert.equal(limit, REMOTE_HOLD_MS);
  assert.ok(limit >= 6 * 60 * MIN && limit < Infinity);
});
