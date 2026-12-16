// The messages route keeps the brain's 502/504 (a stalled other root) instead of a 500.
// Run: node --test lib/peer-error.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peerStall } from './peer-error.ts';

test('a brain 504/502 with its words stays a gateway answer with them', () => {
  const e = Object.assign(new Error('brain 504 on /session/x/message'), { status: 504, brainError: 'no answer from loki' });
  assert.deepEqual(peerStall(e), { status: 504, body: { error: 'no answer from loki', code: 'peer_no_answer' } });
  assert.equal(peerStall(Object.assign(new Error('x'), { status: 502 })).status, 502);
});

test('everything else is not a stall: 500, 404, 503 drain, plain errors', () => {
  for (const e of [Object.assign(new Error('x'), { status: 500 }), Object.assign(new Error('x'), { status: 404 }), Object.assign(new Error('x'), { status: 503, draining: true }), new Error('boom'), null]) {
    assert.equal(peerStall(e), null);
  }
});
