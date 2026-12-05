// Router + scheduler (one clock, arrival, hold, loop, seek). Run: node --test lib/skin3d/scheduler.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { route, clipLib, EMPTY_LIB, JOIN_WAIT_MAX } = await import('./router.ts');
const { timeline, frameAt, durations } = await import('./scheduler.ts');
const { parseChain } = await import('./chain.ts');
const { SKIN_STATES, ENTER_AT } = await import('./types.ts');

// a full clip set: enter/exit for every non-idle state (1.0 s / 0.8 s), loops, two direct transfers
const names = {},
  dur = {};
for (const s of SKIN_STATES) {
  names[`loop:${s}`] = `L_${s}`;
  dur[`L_${s}`] = 2;
  if (s !== 'idle') {
    names[`enter:${s}`] = `E_${s}`;
    dur[`E_${s}`] = 1.0;
    names[`exit:${s}`] = `X_${s}`;
    dur[`X_${s}`] = 0.8;
  }
}
names['idle>work'] = 'D_idle_work';
dur.D_idle_work = 1.25;
names['work>deleg'] = 'D_work_deleg';
dur.D_work_deleg = 0.9;
const LIB = clipLib(names, dur);

test('router: every ordered pair of the 7 states resolves; settle = when the last clip ends', () => {
  let pairs = 0;
  for (const a of SKIN_STATES)
    for (const b of SKIN_STATES) {
      if (a === b) {
        assert.deepEqual(route(a, b, LIB).segments, []);
        continue;
      }
      pairs++;
      const r = route(a, b, LIB);
      assert.ok(r.segments.length >= 1, `${a}>${b}`);
      assert.equal(r.settle, Math.max(...r.segments.map((s) => s.at + s.dur)));
      for (const s of r.segments) assert.ok(s.dur > 1 / 60, 'no clip shorter than a frame');
    }
  assert.equal(pairs, 42);
});

test("router: A→B = A's exit, B's enter at 60 %; hub cases; direct transfers win", () => {
  const r = route('work', 'done', LIB);
  assert.deepEqual(
    r.segments.map((s) => [s.kind, s.clip, s.at]),
    [
      ['exit', 'X_work', 0],
      ['enter', 'E_done', ENTER_AT * 0.8],
    ]
  );
  assert.equal(r.settle, ENTER_AT * 0.8 + 1.0);
  assert.deepEqual(
    route('idle', 'err', LIB).segments.map((s) => [s.kind, s.at]),
    [['enter', 0]]
  );
  assert.deepEqual(
    route('err', 'idle', LIB).segments.map((s) => [s.kind, s.at]),
    [['exit', 0]]
  );
  assert.deepEqual(
    route('idle', 'work', LIB).segments.map((s) => s.clip),
    ['D_idle_work']
  );
  assert.deepEqual(
    route('work', 'deleg', LIB).segments.map((s) => s.clip),
    ['D_work_deleg']
  );
  assert.equal(route('deleg', 'work', LIB).segments[0].kind, 'exit', 'a direct clip is one-way');
  // no clips at all (a pack without motion yet): instant cuts
  assert.deepEqual(route('work', 'done', EMPTY_LIB), {
    from: 'work',
    to: 'done',
    segments: [],
    settle: 0,
    loopFrom: 0,
  });
  assert.deepEqual(route('work', 'done', null).segments, []);
});

test('scheduler: arrival = max(route, fade), then the hold, then the next step', () => {
  const { chain } = parseChain('happy/work,confused/idle,angry/idle');
  const tl = timeline(chain, LIB);
  const [a, b, c] = tl.first.steps;
  assert.equal(a.arrive, 1.25, 'idle>work direct (1.25 s) outlasts the 0.25 s fade');
  assert.equal(a.end, 2.75);
  assert.equal(b.start, 2.75);
  assert.equal(b.arrive, 2.75 + 0.8, 'exit work back to idle');
  assert.equal(c.arrive - c.start, 0.25, 'same state: only the face fades');
  assert.equal(tl.first.total, c.end);
  const f = frameAt(tl, 0.1);
  assert.equal(f.phase, 'moving');
  assert.deepEqual(
    f.segments.map((s) => [s.clip, +s.local.toFixed(3)]),
    [['D_idle_work', 0.1]]
  );
  assert.ok(
    f.weights.happy > 0 &&
      f.weights.calm > 0 &&
      Math.abs(f.weights.happy + f.weights.calm - 1) < 1e-9
  );
  assert.equal(frameAt(tl, 0.3).weights.happy, 1, 'the fade is done at 250 ms');
  assert.equal(frameAt(tl, 2).phase, 'holding');
  assert.equal(frameAt(tl, 1e9).phase, 'done');
  assert.equal(frameAt(tl, 1e9).weights.frustrated, 1);
});

test('scheduler: without clips a step arrives when its face has faded', () => {
  const tl = timeline(parseChain('happy/work,happy/done@1s').chain, null);
  assert.deepEqual(
    tl.first.steps.map((s) => [s.arrive - s.start, s.end - s.start]),
    [
      [0.25, 1.75],
      [0, 1],
    ]
  );
});

test('scheduler: seeking is a pure function of t (forward, back, any order)', () => {
  const tl = timeline(parseChain('proud/done,frustrated/err@0.5s,calm/idle').chain, LIB);
  const ts = Array.from({ length: 200 }, (_, i) => i * 0.037);
  const forward = ts.map((t) => frameAt(tl, t));
  const back = [...ts]
    .reverse()
    .map((t) => frameAt(tl, t))
    .reverse();
  assert.deepEqual(back, forward);
  // stepping a clock from 0 with 1/60 s lands on the same frames as jumping there
  let t = 0;
  for (let i = 0; i < 300; i++) t += 1 / 60;
  assert.deepEqual(frameAt(tl, t), frameAt(tl, 300 / 60 + (t - 300 / 60)));
});

test('scheduler: a loop starts its later passes from the last step', () => {
  const tl = timeline(parseChain('happy/work,angry/err&loop=1').chain, LIB);
  const { first, later } = durations(tl);
  assert.ok(later > 0 && first > 0);
  assert.equal(tl.later.steps[0].from, 'err', 'the second pass comes from err, not idle');
  assert.equal(tl.first.steps[0].from, 'idle');
  const f1 = frameAt(tl, first + 0.01),
    f2 = frameAt(tl, first + later + 0.01);
  assert.equal(f1.cycle, 1);
  assert.equal(f2.cycle, 2);
  const round = (f) =>
    JSON.parse(
      JSON.stringify({ ...f, cycle: 0 }, (k, v) =>
        typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v
      )
    );
  assert.deepEqual(round(f1), round(f2), 'every later pass is the same (to 1e-9 s)');
  assert.notEqual(frameAt(tl, 1e6).phase, 'done');
});

test('scheduler: an empty chain holds the initial look', () => {
  const f = frameAt(timeline({ steps: [], loop: true }), 5);
  assert.equal(f.phase, 'empty');
  assert.equal(f.weights.calm, 1);
});

test('a face change fades like an emotion change (250 ms smoothstep); frames carry the face weights', () => {
  const tl = timeline(parseChain('greed/idle@1s,wrath/idle@1s,calm/idle@1s').chain, null);
  assert.deepEqual(
    tl.first.steps.map((s) => [s.fade, s.arrive, s.end]),
    [
      [0.25, 0.25, 1.25],
      [0.25, 1.5, 2.5],
      [0.25, 2.75, 3.75],
    ]
  );
  assert.deepEqual(frameAt(tl, 0.125).faces, { greed: 0.5 }); // calm → greed, half way
  assert.equal(frameAt(tl, 0.125).weights.calm, 0.5); // the other half: calm's own face
  assert.equal(
    frameAt(tl, 1).weights.calm,
    0,
    'a step with a face shows no emotion face of its own'
  );
  assert.deepEqual(frameAt(tl, 1).faces, { greed: 1 });
  const mid = frameAt(tl, 1.375).faces; // greed → wrath
  assert.ok(Math.abs(mid.greed - 0.5) < 1e-9 && Math.abs(mid.wrath - 0.5) < 1e-9);
  assert.deepEqual(frameAt(tl, 3).faces, {}); // back to the emotion's own face
  assert.equal(frameAt(tl, 3).weights.calm, 1);
  assert.deepEqual(frameAt(tl, 99).faces, {});
});

// join keys (the motion session's rules, 3d/clips/body/manifest.json): loops 2 s whose last movie key is
// at 1.5 s; work>deleg is a forward movie transfer (A's last key → B's key 0), deleg>work its reverse
// (A's key 0 → B's last key)
const KEYS = Object.fromEntries(SKIN_STATES.map((s) => [`L_${s}`, 1.5]));
const JLIB = clipLib(
  { ...names, 'deleg>work': 'D_deleg_work', 'accent:happy': 'A_happy' },
  { ...dur, D_deleg_work: 0.9, A_happy: 0.5 },
  {
    keys: KEYS,
    joins: { 'work>deleg': [1.5, 0], 'deleg>work': [0, 1.5], 'idle>work': [1.5, 0] },
  }
);

test('router: a movie transfer waits for its join key in A (≤ 0.4 s, else it cross-fades at once); the loop after it starts at its join in B', () => {
  // forward: from A's last movie key (1.5 s); A is 1.2 s in → wait 0.3 s; B's loop from key 0
  const f = route('work', 'deleg', JLIB, { phase: 1.2 });
  assert.deepEqual([+f.segments[0].at.toFixed(6), +f.settle.toFixed(6), f.loopFrom], [0.3, 1.2, 0]);
  // the key 1.1 s away (A 0.4 s in): too far for a state change, start now
  assert.equal(JOIN_WAIT_MAX, 0.4);
  assert.equal(route('work', 'deleg', JLIB, { phase: 0.4 }).segments[0].at, 0);
  // past the key (1.8 s, in the closing blend): the next pass's key is 1.7 s away → now
  assert.equal(route('work', 'deleg', JLIB, { phase: 1.8 }).segments[0].at, 0);
  // the phase wraps (a loop several passes in): 5.2 s = 1.2 s into a pass → 0.3 s
  assert.equal(+route('work', 'deleg', JLIB, { phase: 5.2 }).segments[0].at.toFixed(6), 0.3);
  // reverse: from A's key 0 (0.3 s away at 1.7 s), B's loop from its last movie key
  const r = route('deleg', 'work', JLIB, { phase: 1.7 });
  assert.deepEqual([+r.segments[0].at.toFixed(6), r.loopFrom], [0.3, 1.5]);
  // a reverse whose key is too far still ends where B's loop goes on
  assert.deepEqual(
    [
      route('deleg', 'work', JLIB, { phase: 0.5 }).segments[0].at,
      route('deleg', 'work', JLIB, { phase: 0.5 }).loopFrom,
    ],
    [0, 1.5]
  );
  // on the key: no wait; phase unknown: no wait
  assert.equal(route('work', 'deleg', JLIB, { phase: 1.5 }).segments[0].at, 0);
  assert.equal(route('work', 'deleg', JLIB).segments[0].at, 0);
  // a pack without keys: no wait (as before)
  assert.equal(route('work', 'deleg', LIB, { phase: 1.2 }).segments[0].at, 0);
  // several start keys in A (a loop with join keys every 0.5 s): the nearest one ahead
  const multi = clipLib(names, dur, { keys: KEYS, joins: { 'work>deleg': [[0.5, 1.0, 1.5], 0] } });
  assert.equal(+route('work', 'deleg', multi, { phase: 0.4 }).segments[0].at.toFixed(6), 0.1);
  assert.equal(+route('work', 'deleg', multi, { phase: 1.1 }).segments[0].at.toFixed(6), 0.4);
  assert.equal(
    route('work', 'deleg', multi, { phase: 1.55 }).segments[0].at,
    0,
    'next key 0.95 s away'
  );
});

test("router: exits start on A's key 0, enters from idle too (within 0.4 s); a once-state (in / out) is held on its last key: no wait", () => {
  const x = route('done', 'err', JLIB, { phase: 1.8 });
  assert.deepEqual(
    x.segments.map((s) => [s.kind, +s.at.toFixed(6)]),
    [
      ['exit', 0.2],
      ['enter', +(0.2 + ENTER_AT * 0.8).toFixed(6)],
    ]
  );
  assert.equal(
    route('done', 'err', JLIB, { phase: 0.5 }).segments[0].at,
    0,
    'key 0 is 1.5 s away: now'
  );
  assert.deepEqual(
    route('idle', 'err', JLIB, { phase: 1.75 }).segments.map((s) => +s.at.toFixed(6)),
    [0.25]
  );
  assert.equal(route('in', 'err', JLIB, { phase: 0.3 }).segments[0].at, 0);
  assert.equal(route('out', 'idle', JLIB, { phase: 0.3 }).segments[0].at, 0);
  assert.equal(JLIB.accent.happy, 'A_happy');
});

test('scheduler: a chain keeps the loop phase, so its transfers start on their join keys when close; frames carry loopTime', () => {
  // idle 1.2 s hold (from t 0, idle loop at 0) → work: the idle>work transfer waits 0.3 s for idle's last key (1.5 s)
  const tl = timeline(parseChain('calm/idle@1.2s,calm/work@3.2s,calm/deleg').chain, JLIB);
  const s1 = tl.first.steps[1];
  assert.deepEqual([s1.start, +s1.route.segments[0].at.toFixed(6)], [1.2, 0.3]);
  // work's loop starts on arrival at key 0; 3.2 s later (1.2 s into its second pass) work>deleg waits 0.3 s
  const s2 = tl.first.steps[2];
  assert.equal(+s2.route.segments[0].at.toFixed(6), 0.3);
  const f = frameAt(tl, s1.arrive + 0.25);
  assert.equal(+f.loopTime.toFixed(6), 0.25);
  // every route of the chain starts within 0.4 s of its step
  for (const s of tl.first.steps)
    for (const g of s.route.segments.slice(0, 1)) assert.ok(g.at <= 0.4 + 1e-9);
});
