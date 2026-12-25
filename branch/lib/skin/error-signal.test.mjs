// the held error clears with the next run's start, in the same snapshot: error → run start → run end = done
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { errorSignal } = await import('./error-signal.ts');
const { nextStamps, workStateOf } = await import('./snapshot.ts');

const quiet = { busy: false, error: false, subs: 0, needs: 0, filesIn: 0, filesOut: 0 };
/** feed the page's (busy, error, key) samples through the host's error signal and the contract's rule; the work state after each */
function play(samples, t0 = 1_000_000) {
  const sig = errorSignal();
  let prev = null;
  let stamps = {};
  const out = [];
  samples.forEach(([busy, error, key], i) => {
    const now = t0 + i * 400;
    const cur = { ...quiet, busy, error: sig(busy, error, key) };
    stamps = nextStamps(prev, cur, stamps, now);
    prev = cur;
    out.push(workStateOf(cur, stamps, now));
  });
  return out;
}

test('a failed turn is held; the next run clears it as it starts; the run that ends without an error of its own is done', () => {
  const states = play([
    [false, false, '0'], // idle
    [true, false, '0'], // a run
    [false, true, '1'], // it fails: the banner is up
    [false, true, '1'], // held
    [true, true, '1'], // the next run starts, the banner still up (not dismissed)
    [false, true, '1'], // it ends, the banner STILL up: the old error is not this run's
  ]);
  assert.deepEqual(states, ['idle', 'working', 'error', 'error', 'working', 'done']);
});

test('the same, when the owner dismissed the banner before the run (the flag is already down)', () => {
  const states = play([
    [true, false, '0'],
    [false, true, '1'],
    [false, false, '2'],
    [true, false, '2'],
    [false, false, '2'],
  ]);
  assert.deepEqual(states, ['working', 'error', 'error', 'working', 'done']);
});

test('a run shorter than one poll (busy for a single sample) still ends done', () => {
  const states = play([
    [false, true, '7'],
    [true, true, '7'],
    [false, true, '7'],
  ]);
  assert.deepEqual(states, ['error', 'working', 'done']);
});

test("an error that is new since the run started IS that run's failure", () => {
  const states = play([
    [false, true, '1'],
    [true, true, '1'],
    [true, true, '2'],
    [false, true, '2'],
  ]);
  assert.deepEqual(states, ['error', 'working', 'error', 'error']);
});

test('a failed turn already on the screen when the page opens is shown (nothing started under it)', () => {
  assert.deepEqual(
    play([
      [false, true, '3'],
      [false, true, '3'],
    ]),
    ['error', 'error']
  );
});

test('control: without the signal (the raw flag), the same history ends at idle — the bug', () => {
  let prev = null;
  let stamps = {};
  const out = [];
  [
    [false, true],
    [true, true],
    [false, true],
  ].forEach(([busy, error], i) => {
    const now = 1_000_000 + i * 400;
    const cur = { ...quiet, busy, error };
    stamps = nextStamps(prev, cur, stamps, now);
    prev = cur;
    out.push(workStateOf(cur, stamps, now));
  });
  assert.deepEqual(out, ['error', 'working', 'idle']);
});
