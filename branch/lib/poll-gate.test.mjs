// One messages fetch at a time, and exactly one more for an ask that matters. Run: node --test lib/poll-gate.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pollGate } from './poll-gate.ts';

const tick = () => new Promise((r) => setImmediate(r));

/** a page whose fetches end when the test says so */
function rig() {
  const page = { hidden: false, slug: 'main' };
  const gate = pollGate({ hidden: () => page.hidden, current: () => page.slug });
  const fetched = []; // { who, limit, end(), fail() }
  const run = (who) => (limit) =>
    new Promise((resolve, reject) => fetched.push({ who, limit, end: resolve, fail: () => reject(new Error('timed out')) }));
  /** an ask and whether it has been answered */
  const ask = (opts, key = page.slug) => {
    const a = { answered: false };
    a.done = gate.ask(key, run(key), opts).then(
      () => (a.answered = true),
      () => (a.answered = 'failed')
    );
    return a;
  };
  return { page, gate, fetched, ask };
}

test('an ask that matters, made while a fetch is out, gets exactly one more — however many asked', async () => {
  const { fetched, ask } = rig();
  ask();
  const asks = [ask({ follow: true }), ask({ follow: true }), ask({ follow: true })];
  assert.equal(fetched.length, 1, 'never two at once');
  fetched[0].end();
  await tick();
  assert.equal(fetched.length, 2);
  assert.deepEqual(asks.map((a) => a.answered), [false, false, false], 'not answered by the fetch that was already out');
  fetched[1].end();
  await tick();
  assert.equal(fetched.length, 2, 'one, no more');
  assert.deepEqual(asks.map((a) => a.answered), [true, true, true]);
});

test('the timer tick owes nothing: a slow line is not polled back to back', async () => {
  const { fetched, ask } = rig();
  ask();
  const t = ask();
  await tick();
  assert.equal(t.answered, true, 'a dropped tick does not wait');
  fetched[0].end();
  await tick();
  assert.equal(fetched.length, 1);
});

test('the fetch that was out fails or times out: the owed one still follows', async () => {
  const { fetched, ask } = rig();
  const first = ask();
  const a = ask({ follow: true });
  fetched[0].fail();
  await tick();
  assert.equal(first.answered, 'failed');
  assert.equal(fetched.length, 2);
  fetched[1].fail();
  await tick();
  assert.equal(a.answered, true, 'the waiter is released when the owed fetch fails too');
  ask();
  assert.equal(fetched.length, 3, 'and the gate is open again');
});

test('hidden page: no fetch, and nothing is owed to the resume', async () => {
  const { page, gate, fetched, ask } = rig();
  ask();
  page.hidden = true;
  const unseen = ask({ follow: true });
  page.hidden = false;
  fetched[0].end();
  await tick();
  assert.equal(fetched.length, 1, 'asked while hidden');
  assert.equal(unseen.answered, true);

  ask(); // 2nd
  const a = ask({ follow: true });
  page.hidden = true;
  fetched[1].end();
  await tick();
  assert.equal(fetched.length, 2, 'hidden when the fetch ended');
  assert.equal(a.answered, true, 'a waiter is not left hanging');

  page.hidden = false;
  ask(); // 3rd
  const b = ask({ follow: true });
  gate.drop(); // the page went hidden and came back while the fetch was out
  fetched[2].end();
  await tick();
  assert.equal(fetched.length, 3, 'dropped at hide');
  assert.equal(b.answered, true);
});

test('the session switched or the page was left: nothing is fetched for the old one', async () => {
  const { page, fetched, ask } = rig();
  ask();
  const a = ask({ follow: true });
  page.slug = 'other';
  fetched[0].end();
  await tick();
  assert.equal(fetched.length, 1);
  assert.equal(a.answered, true);

  ask(); // 2nd, for 'other'
  ask({ follow: true });
  page.slug = ''; // left
  fetched[1].end();
  await tick();
  assert.equal(fetched.length, 2);
});

test('an ask for the new session while the old one’s fetch is out: one fetch, for the new one', async () => {
  const { page, fetched, ask } = rig();
  ask();
  ask({ follow: true, limit: 180 });
  page.slug = 'other';
  ask({ follow: true });
  fetched[0].end();
  await tick();
  assert.deepEqual(fetched.map((f) => [f.who, f.limit]), [['main', undefined], ['other', undefined]], 'the old window does not carry over');
});

test('load more sees its own window: a later ask without one keeps it, a newer window replaces it', async () => {
  const { fetched, ask } = rig();
  ask();
  const more = ask({ follow: true, limit: 180 });
  ask({ follow: true }); // the run ended meanwhile
  fetched[0].end();
  await tick();
  assert.equal(fetched[1].limit, 180);
  assert.equal(more.answered, false);
  fetched[1].end();
  await tick();
  assert.equal(more.answered, true);

  ask();
  ask({ follow: true, limit: 300 });
  ask({ follow: true, limit: 420 });
  fetched[2].end();
  await tick();
  assert.equal(fetched[3].limit, 420);
});

test('an ask that arrives during the owed fetch is owed one of its own', async () => {
  const { fetched, ask } = rig();
  ask();
  ask({ follow: true });
  fetched[0].end();
  await tick();
  const late = ask({ follow: true });
  fetched[1].end();
  await tick();
  assert.equal(fetched.length, 3);
  assert.equal(late.answered, false);
  fetched[2].end();
  await tick();
  assert.equal(late.answered, true);
});
