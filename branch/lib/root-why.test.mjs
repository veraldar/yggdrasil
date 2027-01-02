// A root's "why slow? / why stale?" as the brain says it. Run: node --test lib/root-why.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRootWhy } from './root-why.ts';

test('a slow and a stale answer pass, seconds become milliseconds', () => {
  assert.deepEqual(readRootWhy({ kind: 'slow', line: 'a job is using 10 of 16 cores.', since: 1_800_000_000 }), {
    kind: 'slow',
    line: 'a job is using 10 of 16 cores.',
    since: 1_800_000_000_000,
  });
  assert.deepEqual(readRootWhy({ kind: 'stale', line: 'No answer for 6 min.', since: 1_800_000_000_000 }), {
    kind: 'stale',
    line: 'No answer for 6 min.',
    since: 1_800_000_000_000,
  });
  assert.equal(readRootWhy({ kind: 'slow', line: 'x' }).since, null);
});

test('all well, an older brain or a broken answer: nothing', () => {
  for (const v of [
    null,
    undefined,
    'slow',
    [],
    {},
    { kind: 'hot', line: 'x' },
    { kind: 'slow' },
    { kind: 'slow', line: '   ' },
    { kind: 'stale', line: 7 },
  ])
    assert.equal(readRootWhy(v), null, JSON.stringify(v));
});

test('a very long line is cut', () => {
  assert.equal(readRootWhy({ kind: 'slow', line: 'x'.repeat(5000) }).line.length, 400);
});
