// FIX-TRANSCRIPT-SESSION-NOISE — which turns MAIN's transcript hides by default.
// Run: node --test lib/session-activity.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSessionActivity, shownTurns } from './session-activity.ts';

// the 2 Dec 19:04 shape, as the messages GET hands it to the page
const LJOOLQ = {
  role: 'user',
  text: '[ljoolq friction forensics] INTERIM — retry is ready (full report follows in my turn report).',
  from: { session: 'ses_f9f78c23f5834dbd92a37467e1991c55', title: 'ljoolq friction forensics' },
};
const ANSWER = { role: 'assistant', text: 'Your instinct was right…', parent: 'm-ljoolq' };
const OWNER = { role: 'user', text: 'what is the friction on ljoolq?' };
const ASYNC = { role: 'user', text: 'ASYNC-DONE turn=msg_a session=ses_b title="Ship"', auto: true };
const LAB = { role: 'user', text: 'lab report', from: { session: 'ses_l', title: 'lead', root: 'omarchy-lab' } };

test('a turn another session wrote is session activity (the 19:04 leak)', () => {
  assert.equal(isSessionActivity(LJOOLQ), true);
  assert.equal(isSessionActivity(LAB), true);
});

test("a turn the brain relayed (ASYNC-DONE) is session activity", () => {
  assert.equal(isSessionActivity(ASYNC), true);
});

test("the owner's own turns and every reply stay", () => {
  assert.equal(isSessionActivity(OWNER), false);
  assert.equal(isSessionActivity(ANSWER), false);
  // a reply never counts, even one that carried sender fields by mistake
  assert.equal(isSessionActivity({ ...ANSWER, auto: true, from: LJOOLQ.from }), false);
});

test('hidden: only the owner and the replies; revealed: everything, same order', () => {
  const all = [OWNER, LJOOLQ, ANSWER, ASYNC, LAB];
  assert.deepEqual(shownTurns(all, true), [OWNER, ANSWER]);
  assert.equal(shownTurns(all, false), all);
});
