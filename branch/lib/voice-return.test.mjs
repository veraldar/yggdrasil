// Back on screen with a voice room: the agent must be there before the owner speaks
// (live 12-07 18:50:13–18:50:52Z, the hub root's MAIN: re-pinned at 18:50:27, but the agent came
// only 22 s later when a hold re-armed it — the owner's words before it went nowhere).
// Run: node --test lib/voice-return.test.mjs   (the real lib/voice-return.ts, fake room + channel)
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const R = await import('./voice-return.ts');

/** a pinned channel whose state the test moves */
function pinAt(state) {
  const subs = new Set();
  return {
    state: () => state,
    on: (f) => (subs.add(f), () => subs.delete(f)),
    set(s) {
      state = s;
      for (const f of [...subs]) f(s);
    },
    subs,
  };
}

function deps({ pin, room, agentPresent = false, agentAfterRearm = true }) {
  const calls = { look: 0, rearm: 0, rearmAt: [], refresh: 0, refreshAt: [] };
  let cur = room;
  return {
    calls,
    move: (r) => (cur = r),
    d: {
      pin,
      room: () => cur,
      agentIn: async () => (calls.look++, agentPresent),
      rearm: async () => (calls.rearm++, calls.rearmAt.push(Date.now()), agentAfterRearm),
      refresh: async () => (calls.refresh++, calls.refreshAt.push(Date.now())),
    },
  };
}

const FAST = { pin: 20_000, look: 1, rearm: 1, grace: 3_000 };

test('the 12-07 case: the channel comes back, the room is connected, no agent → re-armed at once', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const pin = pinAt('reconnecting');
    const { d, calls } = deps({ pin, room: { state: 'connected' } });
    const p = R.ensureAgentOnReturn(d, FAST);
    mock.timers.tick(14_000); // the channel takes its time (live: 14 s)
    assert.equal(calls.rearm, 0, 'nothing is dispatched into a room whose channel is still away');
    pin.set('pinned');
    const r = await p;
    assert.equal(r, 'rearmed');
    assert.equal(calls.rearm, 1);
    assert.equal(
      calls.rearmAt[0],
      1_014_000,
      'the moment the channel is back — not at the next hold'
    );
    assert.equal(pin.subs.size, 0, 'no listener left behind');
  } finally {
    mock.timers.reset();
  }
});

test('an agent already in the room: nothing is dispatched', async () => {
  const { d, calls } = deps({
    pin: pinAt('pinned'),
    room: { state: 'connected' },
    agentPresent: true,
  });
  assert.equal(await R.ensureAgentOnReturn(d, FAST), 'present');
  assert.equal(calls.rearm, 0);
});

test('no voice room on this page: nothing to do', async () => {
  const { d, calls } = deps({ pin: pinAt('pinned'), room: null });
  assert.equal(await R.ensureAgentOnReturn(d, FAST), 'no-room');
  assert.equal(calls.look + calls.rearm, 0);
});

test('a room CONNECTING (a fresh connect on its way) is left alone — no dispatch, no refresh', async () => {
  const { d, calls } = deps({ pin: pinAt('pinned'), room: { state: 'connecting' } });
  assert.equal(await R.ensureAgentOnReturn(d, FAST), 'not-connected');
  assert.equal(calls.rearm + calls.refresh, 0);
});

test('the 21:03 probe: pin back at once, the room still RECONNECTING (LiveKit backoff ~21 s) → dropped after the 3 s grace, not 21 s', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const pin = pinAt('reconnecting');
    const room = { state: 'reconnecting' };
    const { d, calls } = deps({ pin, room });
    const p = R.ensureAgentOnReturn(d, FAST);
    mock.timers.tick(400);
    pin.set('pinned'); // re-pinned +0.4 s (the kick)
    for (let t = 0; t < 40; t++) {
      mock.timers.tick(200);
      await Promise.resolve();
    }
    assert.equal(await p, 'refreshed');
    assert.equal(calls.refresh, 1);
    const at = calls.refreshAt[0] - 1_000_000;
    assert.ok(
      at >= 3_400 && at <= 3_700,
      `dropped ${at} ms after coming on screen (the backoff ran ~21 s)`
    );
    assert.equal(calls.rearm, 0, 'no dispatch into a dead room: the fresh connect mints its own');
  } finally {
    mock.timers.reset();
  }
});

test('a short background: the room reconnects by itself within the grace → only the agent check runs', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const room = { state: 'reconnecting' };
    const { d, calls } = deps({ pin: pinAt('pinned'), room, agentPresent: true });
    const p = R.ensureAgentOnReturn(d, FAST);
    mock.timers.tick(1_000);
    room.state = 'connected';
    for (let t = 0; t < 10; t++) {
      mock.timers.tick(200);
      await Promise.resolve();
    }
    assert.equal(await p, 'present');
    assert.equal(calls.refresh, 0, 'a room that came back is never dropped');
  } finally {
    mock.timers.reset();
  }
});

test('a room that reconnects within the grace but lost its agent → re-armed', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const room = { state: 'signalReconnecting' };
    const { d, calls } = deps({ pin: pinAt('pinned'), room });
    const p = R.ensureAgentOnReturn(d, FAST);
    mock.timers.tick(600);
    room.state = 'connected';
    for (let t = 0; t < 10; t++) {
      mock.timers.tick(200);
      await Promise.resolve();
    }
    assert.equal(await p, 'rearmed');
    assert.equal(calls.refresh, 0);
  } finally {
    mock.timers.reset();
  }
});

test('the channel never comes back: after the wait the check still runs (the tailnet has no pin)', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const pin = pinAt('reconnecting');
    const { d, calls } = deps({ pin, room: { state: 'connected' } });
    const p = R.ensureAgentOnReturn(d, FAST);
    mock.timers.tick(20_000);
    assert.equal(await p, 'rearmed');
    assert.equal(calls.rearm, 1);
  } finally {
    mock.timers.reset();
  }
});

test('a page whose room changed meanwhile (a new connect) does not re-arm the old one', async () => {
  const pin = pinAt('pinned');
  const old = { state: 'connected' };
  const x = deps({ pin, room: old });
  x.d.agentIn = async () => (x.move({ state: 'connected' }), false);
  assert.equal(await R.ensureAgentOnReturn(x.d, FAST), 'moved');
  assert.equal(x.calls.rearm, 0);
});

test('the re-arm brings no agent: says so (the page shows its usual error then)', async () => {
  const { d } = deps({ pin: pinAt('off'), room: { state: 'connected' }, agentAfterRearm: false });
  assert.equal(await R.ensureAgentOnReturn(d, FAST), 'missing');
});
