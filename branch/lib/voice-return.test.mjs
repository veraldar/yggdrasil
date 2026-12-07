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
  const calls = { look: 0, rearm: 0, rearmAt: [] };
  let cur = room;
  return {
    calls,
    move: (r) => (cur = r),
    d: {
      pin,
      room: () => cur,
      agentIn: async () => (calls.look++, agentPresent),
      rearm: async () => (calls.rearm++, calls.rearmAt.push(Date.now()), agentAfterRearm),
    },
  };
}

const FAST = { pin: 20_000, look: 1, rearm: 1 };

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

test('a room that is not connected is left to its own reconnect (no dispatch race)', async () => {
  const { d, calls } = deps({ pin: pinAt('pinned'), room: { state: 'reconnecting' } });
  assert.equal(await R.ensureAgentOnReturn(d, FAST), 'not-connected');
  assert.equal(calls.rearm, 0);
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
