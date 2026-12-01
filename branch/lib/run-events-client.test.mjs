// SESSION-VISIBILITY 11-30 — the run-events subscription must survive a refused reconnect.
// Run: node --test lib/run-events-client.test.mjs   (node ≥ 23.6 strips the .ts types itself)
//
// FakeES follows the HTML spec where it matters: a NETWORK error leaves readyState CONNECTING
// (the browser retries by itself); a non-200 / non-event-stream answer "fails the connection":
// readyState CLOSED, onerror once, never retried. (Chromium 153 does exactly this — see
// artifacts/session-visibility-fix.md, premise check.)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openRunEvents, runEventsUrl } from './run-events-client.ts';

function fakeES() {
  const made = [];
  class FakeES {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      made.push(this);
    }
    close() {
      this.readyState = 2;
      this.closedByUser = true;
    }
    // server answers
    opened() {
      this.readyState = 1;
      this.onopen?.({});
    }
    frame(data) {
      this.onmessage?.({ data });
    }
    networkDrop() {
      this.readyState = 0; // CONNECTING: the browser's own retry is under way
      this.onerror?.({});
    }
    refused() {
      this.readyState = 2; // e.g. the worker's 503 pin-reconnecting
      this.onerror?.({});
    }
  }
  return { FakeES, made };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a stream refused once (503 while the pinned channel comes back) is opened again', async () => {
  const { FakeES, made } = fakeES();
  const got = [];
  const reopens = [];
  const sub = openRunEvents('main', (d) => got.push(d), {
    ES: FakeES,
    minMs: 10,
    maxMs: 40,
    onReopen: (n, w) => reopens.push([n, w]),
  });
  assert.equal(made.length, 1);
  assert.equal(made[0].url, runEventsUrl('main'));
  made[0].opened();
  made[0].frame('hb');
  made[0].refused();
  await sleep(30);
  assert.equal(made.length, 2, 'a CLOSED source must be replaced — the old page code never did');
  made[1].opened();
  made[1].frame('idle');
  assert.deepEqual(got, ['hb', 'idle'], 'frames of the new stream reach the page');
  assert.deepEqual(reopens, [[1, 10]]);
  sub.close();
});

test('a network drop is left to the browser (no second source while it retries)', async () => {
  const { FakeES, made } = fakeES();
  const sub = openRunEvents('main', () => {}, { ES: FakeES, minMs: 10 });
  made[0].opened();
  made[0].networkDrop();
  await sleep(30);
  assert.equal(made.length, 1);
  sub.close();
});

test('refusals back off (doubling, capped) and an open resets the pause', async () => {
  const { FakeES, made } = fakeES();
  const waits = [];
  const sub = openRunEvents('s', () => {}, {
    ES: FakeES,
    minMs: 5,
    maxMs: 20,
    onReopen: (_n, w) => waits.push(w),
  });
  for (let i = 0; i < 4; i++) {
    made[made.length - 1].refused();
    await sleep(waits[waits.length - 1] + 15);
  }
  assert.deepEqual(waits, [5, 10, 20, 20]);
  made[made.length - 1].opened();
  made[made.length - 1].refused();
  assert.equal(waits[waits.length - 1], 5, 'a healthy open starts the next loss short again');
  sub.close();
});

test('close() stops everything: no reopen after unsubscribe', async () => {
  const { FakeES, made } = fakeES();
  const sub = openRunEvents('s', () => {}, { ES: FakeES, minMs: 5 });
  made[0].refused();
  sub.close();
  await sleep(20);
  assert.equal(made.length, 1);
});
