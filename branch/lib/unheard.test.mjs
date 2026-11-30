// SESSION-VISIBILITY 11-30 — hands-free says every unheard reply, oldest first.
// Run: node --test lib/unheard.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newestReplyTime, nextUnheard } from './unheard.ts';

const a = (time, text, done = true) => ({ role: 'assistant', text, time, done });
const u = (time, text) => ({ role: 'user', text, time });
// 11-30: the 15:36:47 and 15:38:18 replies landed in one wait; only the newest could be said
const msgs = [u(1, 'q'), a(2, 'old, heard'), u(3, 'no no no'), a(4, 'reply A'), a(5, ''), a(6, 'reply B'), a(7, 'still streaming', false)];

test('the oldest unheard finished reply comes first, then the next', () => {
  assert.equal(nextUnheard(msgs, 2)?.text, 'reply A');
  assert.equal(nextUnheard(msgs, 4)?.text, 'reply B', 'an empty step is skipped');
  assert.equal(nextUnheard(msgs, 6), undefined, 'a reply still streaming is never said');
});

test('a stop marks the whole backlog heard: the newest finished reply', () => {
  assert.equal(newestReplyTime(msgs), 6);
  assert.equal(newestReplyTime([u(1, 'q')]), 0);
});
