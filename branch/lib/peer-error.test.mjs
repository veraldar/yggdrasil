// The messages route keeps the brain's 502/504 (a stalled other root) instead of a 500.
// Run: node --test lib/peer-error.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brainFailure, peerStall } from './peer-error.ts';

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

import { OFFLINE_HEADER, offlineAge, offlineAgo, offlineRunState } from './peer-error.ts';
const hdr = (o) => ({ get: (k) => (k.toLowerCase() in o ? o[k.toLowerCase()] : null) });

test('an answer is offline exactly when the brain marked it, with the copy age', () => {
  assert.equal(OFFLINE_HEADER, 'x-peer-offline');
  assert.equal(offlineAge(hdr({})), null, 'live answer');
  assert.equal(offlineAge(undefined), null);
  assert.equal(offlineAge(hdr({ 'x-peer-offline': '7200000' })), 7_200_000);
  assert.equal(offlineAge(hdr({ 'x-peer-offline': '0' })), 0, 'a present header is offline even at age 0');
  assert.equal(offlineAge(hdr({ 'x-peer-offline': 'garbage' })), 0, 'still offline, age unknown');
});

// the page's wedge guard (session/[slug]/page.tsx) aborts on `runState.endsWith('|0|user')` and the
// busy clear needs a state whose completed field is not "0": an offline copy matches neither
test('the run state of an offline copy is inert for every check the page makes', () => {
  const st = offlineRunState('msg_c3a981');
  assert.equal(st, 'msg_c3a981|0|offline');
  assert.equal(st.endsWith('|0|user'), false, 'wedge guard 1 (unanswered prompt) cannot match');
  assert.equal(st.endsWith('|0|assistant'), false, 'no in-progress step to arm a busy indicator');
  assert.equal(st.split('|')[1] !== '0', false, 'never reads as a settled, completed run');
  assert.equal(offlineRunState(undefined), 'none|0|offline');
});

test('how old, in words', () => {
  assert.equal(offlineAgo(30_000), '1 min');
  assert.equal(offlineAgo(25 * 60_000), '25 min');
  assert.equal(offlineAgo(2 * 3_600_000), '2 h');
  assert.equal(offlineAgo(125 * 60_000), '2 h 5 min');
  assert.equal(offlineAgo(27 * 3_600_000), '1 d 3 h');
});

test('12-19: a send the brain failed on tells the owner why (the balance), not "brain 500 on …"', () => {
  const why = "z.ai refused this computer's key: its account has no balance or plan; recharge, or give this computer another key in its settings";
  const e = Object.assign(new Error('brain 500 on /session/ses_1/message'), { status: 500, brainError: why });
  assert.deepEqual(brainFailure(e), { status: 500, body: { error: why } });
  // a refusal below 500 keeps its status; no reason from the brain = nothing to add
  assert.equal(brainFailure(Object.assign(new Error('x'), { status: 409, brainError: 'busy' })).status, 409);
  assert.equal(brainFailure(Object.assign(new Error('brain 500 on /x'), { status: 500, brainError: '' })), null);
  assert.equal(brainFailure(new Error('boom')), null);
  assert.equal(brainFailure(null), null);
});
