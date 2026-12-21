// the recede rule (spec §5 main): one tap or key brings the UI back and opens a guard window; nothing is swallowed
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
const { createRecede, nextActive, GUARD_MS } = await import('./recede.ts');

const fake = () => {
  const l = { pointerdown: [], keydown: [], click: [] };
  return {
    l,
    addEventListener: (k, f, cap) => l[k].push([f, cap]),
    removeEventListener: (k, f) => (l[k] = l[k].filter(([g]) => g !== f)),
    fire: (k, ev = {}) => l[k].slice().forEach(([f]) => f(ev)),
  };
};

test('the first tap brings the UI back once and opens the guard window; it never touches the event', () => {
  const w = fake();
  let t = 1000;
  let back = 0;
  const c = createRecede(
    w,
    () => back++,
    () => t
  );
  assert.equal(c.guard(), false, 'before any tap the dock click is a real click');
  assert.ok(
    w.l.pointerdown.every(([, cap]) => cap === true),
    'capture phase, ahead of the dock'
  );
  const ev = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      throw new Error('stopped');
    },
  };
  w.fire('pointerdown', ev);
  assert.equal(back, 1);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(c.guard(), true, 'the click that follows the tap is the one that must not send');
  t += GUARD_MS - 1;
  assert.equal(c.guard(), true);
  t += 2;
  assert.equal(c.guard(), false, 'a later tap on the dock counts again');
  w.fire('keydown');
  w.fire('pointerdown', ev);
  assert.equal(back, 1, 'brought back once per reply');
  assert.equal(c.guard(), false, 'and the guard is not re-armed by the next taps');
});

test('a key brings it back too; stop() removes the listeners', () => {
  const w = fake();
  let back = 0;
  const c = createRecede(w, () => back++);
  w.fire('keydown');
  assert.equal(back, 1);
  c.stop();
  assert.equal(w.l.pointerdown.length + w.l.keydown.length, 0);
});

test('the click after the bringing-back tap is swallowed (not on the deck), once, within the guard window', () => {
  const w = fake();
  let t = 1000;
  let back = 0;
  const deck = { deck: true };
  createRecede(
    w,
    () => back++,
    () => t,
    (x) => !!x?.deck
  );
  const ev = (target) => ({
    type: 'pointerdown',
    target,
    stopped: false,
    prevented: false,
    stopPropagation() {
      this.stopped = true;
    },
    preventDefault() {
      this.prevented = true;
    },
  });
  const down = ev({});
  w.fire('pointerdown', down);
  assert.equal(down.stopped || down.prevented, false, 'the pointerdown itself is never touched');
  const click = ev({});
  click.type = 'click';
  w.fire('click', click);
  assert.ok(
    click.stopped && click.prevented,
    'the follow-up click never reaches the dock or the voice'
  );
  const again = ev({});
  again.type = 'click';
  w.fire('click', again);
  assert.equal(again.stopped, false, 'only that one click');
  assert.equal(back, 1);
});

test('a tap on the deck brings the UI back and its click goes through; a late click is not swallowed', () => {
  const w = fake();
  let t = 1000;
  createRecede(
    w,
    () => {},
    () => t,
    (x) => !!x?.deck
  );
  const d = { type: 'pointerdown', target: { deck: true } };
  w.fire('pointerdown', d);
  const c = {
    type: 'click',
    target: { deck: true },
    stopped: false,
    stopPropagation() {
      this.stopped = true;
    },
    preventDefault() {},
  };
  w.fire('click', c);
  assert.equal(c.stopped, false, 'stop / pause / speed / sessions act as usual');
  const w2 = fake();
  createRecede(
    w2,
    () => {},
    () => t,
    () => false
  );
  w2.fire('pointerdown', { type: 'pointerdown', target: {} });
  t += GUARD_MS + 1;
  const late = {
    type: 'click',
    target: {},
    stopped: false,
    stopPropagation() {
      this.stopped = true;
    },
    preventDefault() {},
  };
  w2.fire('click', late);
  assert.equal(late.stopped, false, 'after the window a click is a click');
});

test('the reply stays on across the dips between its sentences and ends at idle', () => {
  let a = false;
  const seq = [
    ['loading', false],
    ['playing', true],
    ['loading', true],
    ['paused', true],
    ['playing', true],
    ['idle', false],
    ['loading', false],
  ];
  for (const [phase, want] of seq) {
    a = nextActive(a, true, phase);
    assert.equal(a, want, phase);
  }
  assert.equal(nextActive(true, false, 'playing'), false, 'no skin with recede: never');
});
