// A lead's kept to-do list as the app reads it (lib/todo.ts). Run: node --test lib/todo.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { todoCount, todoHead, todoItems } from './todo.ts';

test('a row says how far the list is only for a record that has one', () => {
  assert.deepEqual(todoCount({ done: 2, total: 5, now: 'albums' }), { done: 2, total: 5 });
  // no list, the lead tools off, an older brain, rubbish
  for (const v of [
    undefined,
    null,
    {},
    { done: 0, total: 0 },
    { done: '2', total: 5 },
    { total: 5 },
    [],
    'x',
  ])
    assert.equal(todoCount(v), null, JSON.stringify(v));
});

const titles = new Map([
  ['ses_new', 'Albums · renamed since'],
  ['ses_hidden', 'Secret'],
]);
const list = [
  {
    id: '1',
    content: 'done part',
    status: 'completed',
    session: { id: 'ses_new', title: 'albums' },
    waiting_on: 'history',
  },
  {
    id: '2',
    content: 'gone worker',
    status: 'in_progress',
    session: { id: 'ses_deleted', title: 'uploader' },
  },
  {
    id: '3',
    content: 'a name only',
    status: 'pending',
    session: { title: 'the designer' },
    waiting_on: 'albums',
  },
  { id: '4', content: 'dropped', status: 'cancelled' },
  {
    id: '5',
    content: 'another branch’s',
    status: 'pending',
    session: { id: 'ses_hidden', title: 'Secret' },
  },
];

test('items: cancelled left out, workers under their current title, a deleted one said gone', () => {
  const items = todoItems(list, titles, new Set(['ses_hidden']));
  assert.deepEqual(items, [
    {
      id: '1',
      text: 'done part',
      status: 'done',
      who: { title: 'Albums · renamed since', id: 'ses_new' },
    },
    { id: '2', text: 'gone worker', status: 'work', who: { title: 'uploader', gone: true } },
    {
      id: '3',
      text: 'a name only',
      status: 'open',
      who: { title: 'the designer' },
      waits: 'albums',
    },
    { id: '5', text: 'another branch’s', status: 'open' },
  ]);
  assert.deepEqual(todoHead(items), { done: 1, total: 4, now: 'gone worker' });
});

test('the folded line: the first in work, else the first open, nothing when all are done', () => {
  const of = (...s) =>
    todoItems(
      s.map((status, i) => ({ content: `c${i}`, status })),
      new Map()
    );
  assert.equal(todoHead(of('completed', 'pending', 'in_progress')).now, 'c2');
  assert.equal(todoHead(of('completed', 'pending')).now, 'c1');
  assert.equal(todoHead(of('completed')).now, '');
  assert.deepEqual(todoItems('not a list', new Map()), []);
});
