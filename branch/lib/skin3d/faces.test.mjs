// Face cells: which two cells show and how much of the second. Run: node --test lib/skin3d/faces.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { pickCells } = await import('./faces.ts');

const withBase = (cells) => [
  ...cells,
  { key: '(base)', w: Math.max(0, 1 - cells.reduce((s, c) => s + c.w, 0)) },
];

test('the two strongest cells and the mix; the base cell weighs 1 − Σ cells; a third face drops', () => {
  assert.deepEqual(
    pickCells(
      withBase([
        { key: 'happy', w: 0.6 },
        { key: 'angry', w: 0.4 },
      ])
    ),
    {
      a: 'happy',
      b: 'angry',
      t: 0.4,
    }
  );
  assert.deepEqual(pickCells(withBase([{ key: 'happy', w: 0.6 }])), {
    a: 'happy',
    b: '(base)',
    t: 0.4,
  });
  assert.deepEqual(pickCells(withBase([{ key: 'happy', w: 1 }])), { a: 'happy', b: 'happy', t: 0 });
  assert.deepEqual(pickCells(withBase([])), { a: '(base)', b: '(base)', t: 0 });
  const r = pickCells(
    withBase([
      { key: 'sad', w: 0.2 },
      { key: 'happy', w: 0.4 },
      { key: 'angry', w: 0.4 },
    ])
  );
  assert.deepEqual(r, { a: 'angry', b: 'happy', t: 0.5 });
});
