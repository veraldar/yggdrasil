// The flapping channel (owner 11-29 10:01): a request that matters waits the channel out and
// goes again when it is back; a report is in the outbox BEFORE its first try, so a page that
// dies mid-way sends it on its next boot. Run: node --test lib/wire.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './wire.ts') return next(new URL('./wire.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const W = await import('./wire.ts');

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const reconnecting = () =>
  json({ error: 'pin-reconnecting' }, 503, { 'x-bifrost-via': 'reconnecting' });

async function drive(p, maxSteps = 2000) {
  let res;
  let err;
  p.then(
    (v) => (res = v),
    (e) => (err = e)
  );
  let steps = 0;
  while (res === undefined && err === undefined && steps++ < maxSteps) {
    await new Promise((ok) => setImmediate(ok));
    mock.timers.tick(1000);
  }
  return { res, err, steps };
}

test("what an answer means: the channel's, the brain's, or final", () => {
  assert.equal(W.verdictOf(null), 'channel');
  assert.equal(W.verdictOf(json({}, 200)), 'ok');
  assert.equal(W.verdictOf(reconnecting()), 'channel');
  assert.equal(
    W.verdictOf(json({ error: 'pin-refused' }, 503, { 'x-bifrost-via': 'refused' })),
    'final'
  );
  assert.equal(W.verdictOf(json({}, 502)), 'channel');
  assert.equal(W.verdictOf(json({}, 504)), 'channel');
  assert.equal(W.verdictOf(json({}, 429)), 'channel');
  assert.equal(W.verdictOf(json({}, 500)), 'brain');
  assert.equal(W.verdictOf(json({}, 400)), 'final');
  assert.equal(W.verdictOf(json({}, 409)), 'final');
});

test('patientFetch waits out a minute of flap (died, then pin-reconnecting) and lands once', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const t0 = Date.now();
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      const t = Date.now() - t0;
      if (t < 20_000) throw new TypeError('Failed to fetch');
      if (t < 60_000) return reconnecting();
      return json({ id: 'ses_1' });
    };
    const { res, steps } = await drive(W.patientFetch('/api/x', { method: 'POST', body: '{}' }));
    assert.equal(res.status, 200);
    assert.ok(steps >= 60 && steps < 70, `${steps} s`);
    assert.ok(n < 20, `${n} tries in a minute: waiting, not hammering`);
  } finally {
    mock.timers.reset();
  }
});

test('a brain that answers 500 is believed after its tries; a 400 at once', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let n = 0;
    globalThis.fetch = async () => (n++, json({ error: 'boom' }, 500));
    const { res } = await drive(W.patientFetch('/api/x', {}, { brainTries: 3 }));
    assert.equal(res.status, 500);
    assert.equal(n, 3);
    n = 0;
    globalThis.fetch = async () => (n++, json({ error: 'no' }, 400));
    const { res: r2 } = await drive(W.patientFetch('/api/x'));
    assert.equal(r2.status, 400);
    assert.equal(n, 1);
  } finally {
    mock.timers.reset();
  }
});

test('a channel that never comes back: it gives up at its deadline, not forever', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const { err, steps } = await drive(W.patientFetch('/api/x', {}, { untilMs: 120_000 }));
    assert.ok(err instanceof TypeError);
    assert.ok(steps >= 110 && steps <= 125, `${steps} s`);
    assert.equal(W.wireBusy(), false, 'nothing counted as on its way any more');
  } finally {
    mock.timers.reset();
  }
});

test('the outbox: written before the first try, kept while the channel is down, gone on delivery', async () => {
  store.clear();
  let seenInBox = null;
  let deliver = false;
  globalThis.fetch = async (url, init) => {
    seenInBox ??= W.outboxJobs().map((j) => j.key);
    if (!deliver) throw new TypeError('Failed to fetch');
    return json({ id: 'ses_9', title: 'fix main 10:01:33', body: JSON.parse(init.body) });
  };
  const job = {
    key: 'job0000001',
    url: '/api/session',
    at: Date.now(),
    body: { name: 'fix main 10:01:33' },
  };
  // the page gives up after 1.5 s (a real one waits 10 min) — or dies; the job stays
  await assert.rejects(W.outboxSend(job, { untilMs: 1_500 }));
  assert.deepEqual(seenInBox, ['job0000001'], 'in the outbox before the first try');
  assert.deepEqual(
    W.outboxJobs().map((j) => j.key),
    ['job0000001'],
    'still queued'
  );
  // the next boot sends it
  deliver = true;
  const sent = await W.outboxReplay();
  assert.equal(sent, 1);
  assert.deepEqual(W.outboxJobs(), [], 'delivered: gone from the outbox');
});

test('the outbox drops a refused job (a real answer), and one older than a day', async () => {
  store.clear();
  globalThis.fetch = async () => json({ error: 'an empty report' }, 400);
  const r = await W.outboxSend({
    key: 'job0000002',
    url: '/api/session',
    at: Date.now(),
    body: {},
  });
  assert.equal(r.status, 400);
  assert.deepEqual(W.outboxJobs(), []);
  W.outboxPut({
    key: 'old0000001',
    url: '/api/session',
    at: Date.now() - 25 * 3_600_000,
    body: {},
  });
  let calls = 0;
  globalThis.fetch = async () => (calls++, json({ id: 'x' }));
  assert.equal(await W.outboxReplay(), 0);
  assert.equal(calls, 0);
  assert.deepEqual(W.outboxJobs(), []);
});

test('a replay does not send again a job this page is still sending', async () => {
  store.clear();
  let calls = 0;
  let release;
  globalThis.fetch = () =>
    new Promise((ok) => {
      calls++;
      release = () => ok(json({ id: 'ses_7', title: 't' }));
    });
  const p = W.outboxSend({ key: 'job0000003', url: '/api/session', at: Date.now(), body: {} });
  await new Promise((ok) => setImmediate(ok));
  assert.equal(await W.outboxReplay(), 0);
  assert.equal(calls, 1);
  release();
  assert.equal((await p).status, 200);
});
