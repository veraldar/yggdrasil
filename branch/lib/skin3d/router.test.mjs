// Lead-ins (the motion's joins rev 4): a route out of a loop waits for the NEAREST join key ahead and plays
// the lead-in from it to the route's start key; a held once-state leads in from its held key. Run:
// node --test lib/skin3d/router.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { route, clipLib, leadKey, JOIN_WAIT_MAX } = await import('./router.ts');
const { timeline, frameAt } = await import('./scheduler.ts');
const { parseChain } = await import('./chain.ts');

// idle as in the motion set: 1.583 s, join keys every ≤ 0.333 s, the routes out start on key 0
const IDLE = 1.58333;
const J = [0, 0.33333, 0.625, 0.95833, 1.25];
const names = {
  'loop:idle': 'state_idle',
  'loop:work': 'state_work',
  'loop:in': 'state_in',
  'loop:out': 'state_out',
  'enter:work': 'enter_work',
  'exit:work': 'exit_work',
  'in>out': 'transfer_in-out',
};
const dur = {
  state_idle: IDLE,
  state_work: 1.375,
  state_in: 0.83333,
  state_out: 0.54167,
  enter_work: 1.0,
  exit_work: 0.9,
  'transfer_in-out': 0.8,
  lead_idle_k08: 0.25,
  lead_idle_k15: 0.25,
  lead_idle_k23: 0.3,
  lead_idle_k30: 0.25,
  lead_work_k10: 0.2,
  lead_in_k20: 0.25,
};
const leads = {
  loops: {
    idle: {
      joins: J,
      lead: {
        [leadKey(J[1], 0)]: 'lead_idle_k08',
        [leadKey(J[2], 0)]: 'lead_idle_k15',
        [leadKey(J[3], 0)]: 'lead_idle_k23',
        [leadKey(J[4], 0)]: 'lead_idle_k30',
      },
    },
    work: { joins: [0, 0.41667, 0.83333], lead: { [leadKey(0.41667, 0)]: 'lead_work_k10' } },
  },
  once: { in: { held: 0.83333, lead: { [leadKey(0.83333, 0)]: 'lead_in_k20' } } },
  routes: { 'enter:work': [0, 0], 'exit:work': [0, 0], 'in>out': [0, 0.54167] },
};
const LIB = clipLib(names, dur, { leads });
const OLD = clipLib(names, dur); // the same clips without the motion's join data
const near = (a, b) => Math.abs(a - b) < 1e-6;

test('a route out of a loop waits for the nearest join key and leads in from it to its start key', () => {
  // 0.5 s into idle: the next join key is 0.625 (0.125 s away) → lead_idle_k15 (0.25 s), then enter_work
  const r = route('idle', 'work', LIB, { phase: 0.5 });
  assert.deepEqual(
    r.segments.map((s) => [s.clip, s.kind]),
    [
      ['lead_idle_k15', 'lead'],
      ['enter_work', 'enter'],
    ]
  );
  assert.ok(
    near(r.segments[0].at, 0.125) && near(r.segments[1].at, 0.375),
    JSON.stringify(r.segments)
  );
  assert.ok(near(r.settle, 1.375));
  // just before key 0 wraps: no lead-in, the route starts on its own key
  const w = route('idle', 'work', LIB, { phase: 1.4 });
  assert.deepEqual(
    w.segments.map((s) => s.clip),
    ['enter_work']
  );
  assert.ok(near(w.segments[0].at, IDLE - 1.4));
  // on a join key: no wait
  const k = route('idle', 'work', LIB, { phase: J[3] });
  assert.ok(near(k.segments[0].at, 0) && k.segments[0].clip === 'lead_idle_k23');
});

test('the wait is never more than JOIN_WAIT_MAX: any phase of the loop', () => {
  for (let p = 0; p < IDLE; p += 0.01) {
    const r = route('idle', 'work', LIB, { phase: p });
    assert.ok(
      r.segments[0].at <= JOIN_WAIT_MAX + 1e-9 && r.segments[0].at <= 0.3334,
      `phase ${p}: wait ${r.segments[0].at}`
    );
    // the route proper always starts on its start key: right after a lead-in or right on key 0
    const lead = r.segments[0].kind === 'lead';
    assert.ok(!lead || near(r.segments[1].at, r.segments[0].at + r.segments[0].dur));
  }
});

test('the exit of a loop leads in the same way, and the enter keeps its 60 % overlap after it', () => {
  // work: 0.2 s in, next join key 0.41667 → lead_work_k10, the exit, then the enter at 60 % of the exit
  const r = route(
    'work',
    'in',
    clipLib({ ...names, 'enter:in': 'enter_in' }, { ...dur, enter_in: 0.7 }, { leads }),
    { phase: 0.2 }
  );
  assert.deepEqual(
    r.segments.map((s) => s.clip),
    ['lead_work_k10', 'exit_work', 'enter_in']
  );
  const [l, x, e] = r.segments;
  assert.ok(
    near(l.at, 0.21667) && near(x.at, l.at + l.dur) && near(e.at, x.at + 0.6 * x.dur),
    JSON.stringify(r.segments)
  );
});

test('a held once-state leads in from its held key to a route that starts on its first key', () => {
  const r = route('in', 'out', LIB, { phase: null });
  assert.deepEqual(
    r.segments.map((s) => [s.clip, s.at]),
    [
      ['lead_in_k20', 0],
      ['transfer_in-out', 0.25],
    ]
  );
  assert.ok(near(r.loopFrom, 0.54167), "a reversed transfer ends on B's last movie key");
});

test("without the motion's join data (or a missing lead-in) the routes are as before", () => {
  for (const p of [0.1, 0.5, 0.9, 1.3]) {
    assert.deepEqual(
      route('idle', 'work', OLD, { phase: p }),
      route('idle', 'work', clipLib(names, dur, {}), { phase: p })
    );
    assert.ok(!route('idle', 'work', OLD, { phase: p }).segments.some((s) => s.kind === 'lead'));
  }
  // idle at 0.2 s with a lead-in table that lacks the pair: the old wait (key 0 is 1.38 s away → start now)
  const holey = clipLib(names, dur, {
    leads: { ...leads, loops: { idle: { joins: J, lead: {} } } },
  });
  const r = route('idle', 'work', holey, { phase: 0.2 });
  assert.deepEqual(
    r.segments.map((s) => [s.clip, s.at]),
    [['enter_work', 0]]
  );
});

test('a chain on the timeline: the lead-in is a segment of its step, the face waits for the arrival', () => {
  const { chain } = parseChain('calm/idle@1s,focused/work@1s');
  const tl = timeline(chain, LIB);
  const step = tl.first.steps[1];
  assert.equal(step.route.segments[0].kind, 'lead');
  // in the lead-in the frame plays it; the step arrives after the route
  const f = frameAt(tl, step.start + step.route.segments[0].at + 0.05);
  assert.equal(f.segments[0]?.clip, step.route.segments[0].clip);
  assert.ok(step.arrive >= step.start + step.route.settle - 1e-9);
});
