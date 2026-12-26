import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failedRun } from './failed-run.ts';

const u = (id) => ({ info: { id, role: 'user' } });
const a = (id, parentID, error) => ({ info: { id, role: 'assistant', parentID, ...(error && { error: { name: error } }) } });
const own = new Set(['u1', 'u2']);

test("the owner's turn that failed is named; an answer, a stop, a machine's turn and an older failure are not", () => {
  assert.equal(failedRun([u('u1'), a('a1', 'u1', 'UnknownError')], own), 'a1');
  assert.equal(failedRun([u('u1'), a('a1', 'u1')], own), '');
  assert.equal(failedRun([u('u1'), a('a1', 'u1', 'MessageAbortedError')], own), '');
  assert.equal(failedRun([u('m1'), a('a1', 'm1', 'UnknownError')], own), '');
  assert.equal(failedRun([u('u1'), a('a1', 'u1', 'UnknownError'), u('u2')], own), '');
  assert.equal(failedRun([u('u1'), a('a1', 'u1', 'UnknownError'), a('a2', 'u1')], own), '');
  assert.equal(failedRun([], own), '');
});
