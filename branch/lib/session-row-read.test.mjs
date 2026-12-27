// The session list's row reader (lib/session-row-read.ts): another root's transcript never holds
// the list. Run: node --test lib/session-row-read.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAside, readRow, readRowInTime } from './session-row-read.ts';

const msg = { info: { role: 'user' }, parts: [{ type: 'text', text: 'hello' }] };
const answer = () => ({ data: [msg], headers: new Headers({ 'x-transcript-at': '4' }) });
/** a brain that answers after `ms` (or fails then), and counts what it finished */
const brain = (ms, { fail = false } = {}) => {
  const seen = { done: 0 };
  const fetch = () =>
    new Promise((res, rej) =>
      setTimeout(() => {
        seen.done++;
        if (fail) rej(new Error('brain 504'));
        else res(answer());
      }, ms)
    );
  return { fetch, seen };
};

test("another root's slow transcript is given up on, and still read to the end", async () => {
  const b = brain(400);
  const t0 = Date.now();
  await assert.rejects(readRowInTime(b.fetch, 'ses_far', true, 50), /no transcript of ses_far/);
  assert.ok(Date.now() - t0 < 300, `waited ${Date.now() - t0} ms`);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(b.seen.done, 1, 'the read was not cut off');
});

test("another root's answer in time is the row", async () => {
  const r = await readRowInTime(brain(5).fetch, 'ses_far', true, 1000);
  assert.equal(r.total, 5);
  assert.equal(r.all.length, 1);
});

test('a session of this root is always waited for', async () => {
  const r = await readRowInTime(brain(150).fetch, 'ses_own', false, 20);
  assert.equal(r.total, 5);
});

test('a read that fails after it was given up on raises nothing on its own', async () => {
  const b = brain(100, { fail: true });
  await assert.rejects(readRowInTime(b.fetch, 'ses_far', true, 20), /no transcript/);
  // an unhandled rejection here fails this test run
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(b.seen.done, 1);
});

test('a roll-up is nothing a row shows, and its request is no message still waiting for an answer', async () => {
  const pair = [
    { info: { role: 'user' }, parts: [{ type: 'compaction', auto: true }] },
    { info: { role: 'assistant', summary: true, mode: 'compaction' }, parts: [{ type: 'text', text: '[This roll-up covers the conversation up to 12-27]' }] },
  ];
  assert.deepEqual([msg, ...pair, { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'live' }] }].map(isAside), [false, true, true, false]);
  // a tail whose only words are the roll-up's says nothing: the transcript is read whole
  const asked = [];
  const fetch = async (path) => (asked.push(path), { data: path.includes('last=') ? pair : [msg, ...pair], headers: new Headers({ 'x-transcript-at': '1' }) });
  const r = await readRow(fetch, 'ses_own', false);
  assert.equal(asked.length, 2);
  assert.equal(r.total, 3);
});
