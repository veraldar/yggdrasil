// Chat-style follow (owner 11-24) — unit tests for the pure helpers behind the transcript scroll.
// Run: node --test lib/scroll-follow.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLLOW_PX, anchorShift, atBottom, follow, lastKey, msgKey, pickAnchor } from './scroll-follow.ts';

test('at the bottom, or within the small threshold: follow; further up: do not', () => {
  assert.equal(atBottom({ scrollHeight: 5000, scrollTop: 4220, clientHeight: 780 }), true); // 0 px
  assert.equal(atBottom({ scrollHeight: 5000, scrollTop: 4180, clientHeight: 780 }), true); // 40 px
  assert.equal(atBottom({ scrollHeight: 5000, scrollTop: 4220 - FOLLOW_PX + 1, clientHeight: 780 }), true);
  assert.equal(atBottom({ scrollHeight: 5000, scrollTop: 4220 - FOLLOW_PX, clientHeight: 780 }), false);
  assert.equal(atBottom({ scrollHeight: 5000, scrollTop: 1200, clientHeight: 780 }), false); // reading
  // a transcript shorter than the screen is always "at the bottom"
  assert.equal(atBottom({ scrollHeight: 400, scrollTop: 0, clientHeight: 780 }), true);
});

test('keys are the message id: a sliding window keeps every row on its own message', () => {
  const win = (from) => Array.from({ length: 5 }, (_, k) => ({ id: `msg_${from + k}`, time: from + k }));
  const before = win(0).map(msgKey);
  const after = win(2).map(msgKey); // two arrived, two dropped off the top
  // the rows both windows show keep their keys (an index key gave row 0 to a new message)
  assert.deepEqual(before.slice(2), after.slice(0, 3));
  assert.notEqual(msgKey({ id: 'msg_0', time: 0 }, 0), msgKey({ id: 'msg_2', time: 2 }, 0));
});

test('local rows (an echo, a queued message) get unique keys without an id', () => {
  const a = msgKey({ role: 'user', time: 1000 }, 7);
  const b = msgKey({ role: 'user', time: 1000, queued: true }, 8);
  const c = msgKey({ role: 'user', time: 1000 }, 9);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.ok(!a.startsWith('msg_'));
});

test('lastKey names the newest message; empty list has none', () => {
  assert.equal(lastKey([]), '');
  assert.equal(lastKey([{ id: 'a', time: 1 }, { id: 'b', time: 2 }]), 'b');
  assert.equal(lastKey([{ id: 'a', time: 1 }, { role: 'user', time: 5 }]), 'user-5');
});

test('the anchor is the first message still showing, with its offset under the view top', () => {
  const items = [
    { id: 'a', top: -900, bottom: -500 }, // above, gone
    { id: 'b', top: -500, bottom: 40 }, // its tail still shows: this is where the reader is
    { id: 'c', top: 54, bottom: 300 },
  ];
  assert.deepEqual(pickAnchor(items, 0), { id: 'b', y: -500 });
  assert.deepEqual(pickAnchor(items, 100), { id: 'c', y: -46 });
  assert.equal(pickAnchor([], 0), null);
  // works on any iterable (the page feeds a generator over the DOM rows)
  function* gen() { yield* items; }
  assert.deepEqual(pickAnchor(gen(), 0), { id: 'b', y: -500 });
});

test('the shift puts the anchor back where it sat', () => {
  const a = { id: 'b', y: 86 };
  assert.equal(anchorShift(a, 86), 0); // nothing moved (native anchoring already held it)
  assert.equal(anchorShift(a, -281), -367); // the window slid: the text rose 367 px → scroll up 367
  assert.equal(anchorShift(a, 300), 214); // something grew above: scroll down
  assert.equal(anchorShift(a, null), 0); // the message left the window: leave the view alone
});

// SESSION-VISIBILITY 11-30: the poll's "something new arrived" test was `fresh.length >
// seen` — but a poll returns at most `limit` (60) messages, so on MAIN (~1950) the count never
// grows: the hands-free "over" the voice agent committed never armed "working…" (15:28:22,
// 15:30:36, 15:33:06 — no [busy] arm in the phone diag) and a backgrounded reply never notified.
test('arrivedAtTail: a new message in a FULL window is an arrival (count stays 60)', async () => {
  const { arrivedAtTail, lastKey } = await import('./scroll-follow.ts');
  const win = (from) =>
    Array.from({ length: 60 }, (_, i) => ({ id: `m${from + i}`, time: 1000 + from + i, role: 'assistant' }));
  const before = win(0);
  const after = win(1); // one arrived, the oldest slid out: same length
  after[59] = { id: 'm60', time: 1060, role: 'user' };
  assert.equal(after.length, before.length);
  assert.equal(arrivedAtTail(lastKey(before), after), true);
  assert.equal(arrivedAtTail(lastKey(after), after), false, 'the same poll again: nothing new');
  assert.equal(arrivedAtTail('', after), false, 'the first poll of a page is never an arrival');
  assert.equal(arrivedAtTail(lastKey(before), []), false);
});

test('follow: only the reader moving up ends "at the end", never the page changing under them', () => {
  const at = (scrollTop, scrollHeight = 1076, clientHeight = 501) => ({ scrollTop, scrollHeight, clientHeight });
  const end = follow({ stuck: true, top: 0 }, at(575));
  assert.deepEqual(end, { stuck: true, top: 575 });
  // 12-27: the first-turn hint took 196 px in the frame of the opening scroll
  assert.equal(follow(end, at(575, 1076, 305)).stuck, true, 'a box opened under the transcript');
  assert.equal(follow(end, at(575, 1400)).stuck, true, 'the text grew');
  // the reader scrolls up: at once past 120 px, and pixel by pixel
  assert.equal(follow(end, at(300)).stuck, false);
  let f = end;
  for (let t = 574; t >= 440; t--) f = follow(f, at(t));
  assert.equal(f.stuck, false, 'a slow drag');
  // away stays away until the end is reached again
  assert.equal(follow(f, at(450)).stuck, false);
  assert.equal(follow(f, at(560)).stuck, true);
});
