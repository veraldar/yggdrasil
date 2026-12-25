// Voice over the pinned channel (live 12-01 21:22:55): the channel stalled for ~20 s, the voice
// warm-up's signal sat on it and the page showed "voice connect failed: signal timeout (12s)".
// The channel was found lost 3 s later and pinned again 4 s after that, and nothing connected
// voice again. A signal that failed on the channel waits for it and connects once more; a "no"
// from a channel that stayed up still fails at once.
// Run: node --test lib/voice-channel.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './voice-channel.ts')
      return next(new URL('./voice-channel.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const V = await import('./voice-channel.ts');

/** lib/pinned.ts's state machine, driven by the test */
function fakePin(initial = 'pinned', answers = undefined) {
  let s = initial;
  const ls = new Set();
  return {
    answers,
    state: () => s,
    on: (f) => {
      ls.add(f);
      return () => ls.delete(f);
    },
    set(next) {
      s = next;
      for (const f of [...ls]) f(next);
    },
    listeners: () => ls.size,
  };
}

/** a LiveKit room whose connect does what the test says */
function fakeRoom(connect) {
  const r = { dropped: 0, connect, disconnect: async () => void r.dropped++ };
  return r;
}

/** run `p` on mocked time, `stepMs` at a time; `at(ms)` hooks fire as time passes */
async function drive(p, at = {}, stepMs = 100, maxMs = 120_000) {
  let res;
  let err;
  let done = false;
  p.then(
    (v) => ((res = v), (done = true)),
    (e) => ((err = e), (done = true))
  );
  const t0 = Date.now();
  const due = Object.entries(at)
    .map(([k, f]) => [Number(k), f])
    .sort((a, b) => a[0] - b[0]);
  while (!done && Date.now() - t0 < maxMs) {
    for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
    if (done) break;
    mock.timers.tick(stepMs);
    const t = Date.now() - t0;
    while (due.length && due[0][0] <= t) due.shift()[1]();
  }
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
  return { res, err, ms: Date.now() - t0 };
}

function timed(f) {
  return async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
      await f();
    } finally {
      mock.timers.reset();
    }
  };
}

test(
  'a signal with no answer fails at 12 s as silent, and its room is dropped (no late join)',
  timed(async () => {
    const room = fakeRoom(() => new Promise(() => {}));
    const { err, ms } = await drive(V.signal(room, 'wss://ap', 'tok'));
    assert.ok(err instanceof V.SignalFailed);
    assert.equal(err.message, 'signal timeout (12s)'); // the words the owner saw, unchanged
    assert.equal(err.silent, true);
    assert.equal(room.dropped, 1);
    assert.ok(ms >= 12_000 && ms < 12_500, `${ms} ms`);
  })
);

test(
  'a signal refused outright fails at once, not silent; a signal that connects keeps its room',
  timed(async () => {
    const no = fakeRoom(async () => {
      throw new Error('could not establish signal connection: upgrade refused (502)');
    });
    const a = await drive(V.signal(no, 'wss://ap', 'tok'));
    assert.ok(a.err instanceof V.SignalFailed);
    assert.equal(a.err.silent, false);
    assert.match(a.err.message, /upgrade refused/);
    assert.equal(no.dropped, 1);
    assert.ok(a.ms < 500);

    const ok = fakeRoom(async () => {});
    const b = await drive(V.signal(ok, 'wss://ap', 'tok'));
    assert.equal(b.err, undefined);
    assert.equal(ok.dropped, 0);
  })
);

test(
  'the 12-01 stall: pinned but carrying nothing, the signal times out; lost 3 s later, pinned 4 s after that → connect again',
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    const room = fakeRoom(() => new Promise(() => {}));
    const first = await drive(V.signal(room, 'wss://ap', 'tok'));
    assert.equal(first.err.silent, true);
    // the page still says "pinned" when the signal gives up: a stall nobody has noticed yet
    const r = await drive(w.back(first.err), {
      3_000: () => pin.set('reconnecting'), // the page finds the channel lost
      7_000: () => pin.set('pinned'), // and has it again
    });
    assert.equal(r.res, true, 'the channel came back: connect once more');
    assert.ok(r.ms >= 7_000 && r.ms < 7_500, `${r.ms} ms (back the moment it is pinned)`);
    assert.equal(pin.listeners(), 0);
  })
);

test(
  "a page load: the channel's first open is no loss — the 12-01 stall after it is still waited out (rig V1)",
  timed(async () => {
    // the warm-up starts on page load, while the channel is still opening; the first version
    // counted that as a loss and connected again at once — onto the still-stalled channel
    const pin = fakePin('connecting');
    const w = V.watchChannel(pin);
    pin.set('pinned');
    const room = fakeRoom(() => new Promise(() => {}));
    const first = await drive(V.signal(room, 'wss://ap', 'tok'));
    const r = await drive(w.back(first.err), {
      1_400: () => pin.set('reconnecting'), // the rig's V1: found lost 15 s after the signal left
      2_400: () => pin.set('pinned'),
    });
    assert.equal(r.res, true);
    assert.ok(r.ms >= 2_400 && r.ms < 2_900, `${r.ms} ms: not before the channel is back`);
  })
);

test(
  'the channel was lost during the signal and is already back when it fails → connect again at once',
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    pin.set('reconnecting');
    pin.set('pinned');
    const e = new V.SignalFailed(new Error('could not establish signal connection'), false);
    const r = await drive(w.back(e));
    assert.equal(r.res, true);
    assert.ok(r.ms < 500);
  })
);

test(
  'the channel is still away when the signal fails (stream closed) → wait, connect again once pinned',
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    pin.set('reconnecting');
    const e = new V.SignalFailed(new Error('stream closed'), false);
    const r = await drive(w.back(e), { 2_500: () => pin.set('pinned') });
    assert.equal(r.res, true);
    assert.ok(r.ms >= 2_500 && r.ms < 3_000, `${r.ms} ms`);
  })
);

test(
  "voice's own no on a channel that stayed up fails at once (no wait, no second try)",
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    const e = new V.SignalFailed(new Error('upgrade refused (401)'), false);
    const r = await drive(w.back(e));
    assert.equal(r.res, false);
    assert.ok(r.ms < 500, `${r.ms} ms`);
    assert.equal(pin.listeners(), 0);
  })
);

test(
  'silence on a channel that never moves is not the channel: give up after 20 s',
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    const r = await drive(w.back(new V.SignalFailed('signal timeout (12s)', true)));
    assert.equal(r.res, false);
    assert.ok(r.ms >= 20_000 && r.ms < 20_500, `${r.ms} ms`);
  })
);

test(
  'a channel that is visibly away is followed for a minute: a 30 s outage still ends in voice (rig run 3)',
  timed(async () => {
    // the trunk-rtc rig once saw the bridge answer nothing for 30+ s after a reconnect
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    const r = await drive(w.back(new V.SignalFailed('signal timeout (12s)', true)), {
      1_000: () => pin.set('reconnecting'),
      35_000: () => pin.set('pinned'),
    });
    assert.equal(r.res, true);
    assert.ok(r.ms >= 35_000 && r.ms < 35_500, `${r.ms} ms`);
  })
);

test(
  'a channel that does not come back within a minute: give up',
  timed(async () => {
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    pin.set('reconnecting');
    const r = await drive(w.back(new V.SignalFailed('stream closed', false)));
    assert.equal(r.res, false);
    assert.ok(r.ms >= 60_000 && r.ms < 60_500, `${r.ms} ms`);
  })
);

test(
  'no pinned channel (tailnet door, fallback, refused): never waits',
  timed(async () => {
    for (const s of ['off', 'fallback', 'refused']) {
      const pin = fakePin(s);
      const w = V.watchChannel(pin);
      const r = await drive(w.back(new V.SignalFailed('signal timeout (12s)', true)));
      assert.equal(r.res, false, s);
      assert.ok(r.ms < 500, `${s}: ${r.ms} ms`);
    }
    // lost, then the box key does not match: nothing to wait for
    const pin = fakePin('pinned');
    const w = V.watchChannel(pin);
    pin.set('reconnecting');
    const r = await drive(w.back(new V.SignalFailed('stream closed', false)), {
      1_000: () => pin.set('refused'),
    });
    assert.equal(r.res, false);
    assert.ok(r.ms >= 1_000 && r.ms < 1_500, `${r.ms} ms`);
  })
);

test(
  'a failure before the signal (the token) is not waited for, even on a lost channel',
  timed(async () => {
    const pin = fakePin('reconnecting');
    const w = V.watchChannel(pin);
    pin.set('pinned');
    const r = await drive(w.back(new Error('no voice token (500 — empty answer)')));
    assert.equal(r.res, false);
    w.stop();
    assert.equal(pin.listeners(), 0);
  })
);

/** what livekit-client's Room.connect throws when its signal client timed out (2.22: Room.ts
 *  connectSignal copies the cause's reason and message onto a serverUnreachable error) */
function livekitTimeout() {
  const e = new Error(
    'could not establish signal connection: signal connection timed out while waiting for the first message'
  );
  e.name = 'ConnectionError';
  e.reason = 5; // ConnectionErrorReason.Timeout
  e.reasonName = 'ServerUnreachable';
  return e;
}

/** LiveKit gives up by itself: `afterMs` into the connect */
const givesUp = (afterMs) =>
  fakeRoom(() => new Promise((_, fail) => setTimeout(() => fail(livekitTimeout()), afterMs)));

/** a channel that answers a request `ms` after it was asked (null: never) */
const answersAfter = (ms) => (bound) =>
  new Promise((ok) => setTimeout(() => ok(ms !== null && ms <= bound), Math.min(ms ?? bound, bound)));

test(
  'the 12-25 silence: LiveKit times out by itself on a slow channel that is never lost → connect again once it answers',
  timed(async () => {
    const pin = fakePin('pinned', answersAfter(3_500));
    const w = V.watchChannel(pin);
    const first = await drive(V.signal(givesUp(8_100), 'wss://ap', 'tok'));
    assert.match(first.err.message, /waiting for the first message/);
    assert.equal(first.err.silent, true, "LiveKit's own timeout is silence, not a no");
    const r = await drive(w.back(first.err));
    assert.equal(r.res, true, 'the channel answers again: connect once more');
    assert.ok(r.ms >= 3_500 && r.ms < 4_000, `${r.ms} ms: when it answers, not before`);
    assert.equal(pin.listeners(), 0);
  })
);

test(
  'LiveKit times out by itself and the channel turns out lost → connect again once it is pinned',
  timed(async () => {
    const pin = fakePin('pinned', answersAfter(null));
    const w = V.watchChannel(pin);
    const first = await drive(V.signal(givesUp(5_100), 'wss://ap', 'tok'));
    const r = await drive(w.back(first.err), {
      6_000: () => pin.set('reconnecting'),
      8_000: () => pin.set('pinned'),
    });
    assert.equal(r.res, true);
    assert.ok(r.ms >= 8_000 && r.ms < 8_500, `${r.ms} ms`);
  })
);

test(
  'a channel that never answers and is never lost: give up after 20 s',
  timed(async () => {
    const pin = fakePin('pinned', answersAfter(null));
    const w = V.watchChannel(pin);
    const r = await drive(w.back(new V.SignalFailed(livekitTimeout(), true)));
    assert.equal(r.res, false);
    assert.ok(r.ms >= 20_000 && r.ms < 20_500, `${r.ms} ms`);
  })
);

test(
  "voice's own no is not asked about: no request goes out",
  timed(async () => {
    let asked = 0;
    const pin = fakePin('pinned', async () => (asked++, true));
    const w = V.watchChannel(pin);
    const r = await drive(w.back(new V.SignalFailed(new Error('upgrade refused (401)'), false)));
    assert.equal(r.res, false);
    assert.equal(asked, 0);
  })
);

test("LiveKit's timeout is still the number voice-channel.ts reads (a livekit-client upgrade)", async () => {
  const { ConnectionError, ConnectionErrorReason } = await import('livekit-client');
  assert.equal(ConnectionErrorReason.Timeout, livekitTimeout().reason);
  const e = ConnectionError.timeout('x');
  assert.equal(e.name, 'ConnectionError');
  const err = await V.signal(fakeRoom(async () => Promise.reject(e)), 'wss://ap', 'tok').catch((x) => x);
  assert.equal(err.silent, true);
  const no = ConnectionError.notAllowed('x', 401);
  const b = await V.signal(fakeRoom(async () => Promise.reject(no)), 'wss://ap', 'tok').catch((x) => x);
  assert.equal(b.silent, false);
});
