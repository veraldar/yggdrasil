// Face-cell swaps become binary. Run: node --test lib/skin3d/cells.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { cellSwapNames } = await import('./cells.ts');

const tt = [{ material: 2, offset: [0.25, 0], scale: [1, 1] }];
const vrm = (preset, custom = {}) => ({
  extensions: { VRMC_vrm: { expressions: { preset, custom } } },
});

test('a texture-transform-only expression is a cell swap', () => {
  assert.deepEqual(cellSwapNames(vrm({ happy: { textureTransformBinds: tt }, neutral: {} })), [
    'happy',
  ]);
});

test('custom expressions count too', () => {
  assert.deepEqual(cellSwapNames(vrm({}, { pride: { textureTransformBinds: tt } })), ['pride']);
});

test('morphs, colours or an explicit isBinary leave it alone', () => {
  const m = [{ node: 0, index: 1, weight: 1 }];
  const c = [{ material: 0, type: 'color', targetValue: [1, 0, 0, 1] }];
  assert.deepEqual(
    cellSwapNames(
      vrm({
        a: { textureTransformBinds: tt, morphTargetBinds: m },
        b: { textureTransformBinds: tt, materialColorBinds: c },
        c: { textureTransformBinds: tt, isBinary: true },
        d: { morphTargetBinds: m },
        e: { textureTransformBinds: [] },
      })
    ),
    []
  );
});

test('no VRMC_vrm (VRM 0.x or not a VRM): nothing', () => {
  assert.deepEqual(cellSwapNames({}), []);
  assert.deepEqual(cellSwapNames(null), []);
  assert.deepEqual(cellSwapNames({ extensions: { VRM: {} } }), []);
});
