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
const { createRecede, GUARD_MS } = await import('./recede.ts');

const fake = () => {
  const l = { pointerdown: [], keydown: [] };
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
