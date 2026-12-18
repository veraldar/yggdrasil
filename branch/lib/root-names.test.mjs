// A root's name in the URL: /roots/thor, not /roots/thor-2 (lib/root-names.ts).
// Run: node --test lib/root-names.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameSlug, resolveRoot, rootHref, rootLabel, rootSlug, rowsOfTree } from './root-names.ts';

const rows = [
  { id: 'omarchy', name: 'omarchy' },
  { id: 'thor-2', name: 'thor' },
  { id: 'rt_mNHY_KilD2NGfq0F', name: 'sigyn' },
  { id: 'loki', name: 'Loki' },
  { id: 'net', name: 'net' },
];

test('a root wears its name, in lowercase; no name or the same name: its id', () => {
  assert.equal(rootSlug('thor-2', rows), 'thor');
  assert.equal(rootSlug('rt_mNHY_KilD2NGfq0F', rows), 'sigyn');
  assert.equal(rootSlug('loki', rows), 'loki');
  assert.equal(rootSlug('net', rows), 'net');
  assert.equal(rootSlug('nobody', rows), 'nobody');
  assert.equal(rootHref('thor-2', rows, '/settings'), '/roots/thor/settings');
  assert.equal(rootLabel('thor-2', rows), 'thor');
  assert.equal(rootLabel('loki', rows), 'Loki');
  assert.equal(rootLabel('zzz', rows), 'zzz');
});

test("a name two roots share, or another root's id, is nobody's: only ids work", () => {
  const clash = [
    ...rows,
    { id: 'twin-a', name: 'Twin' },
    { id: 'twin-b', name: 'twin' },
    { id: 'x', name: 'net' },
  ];
  assert.equal(rootSlug('twin-a', clash), 'twin-a');
  assert.equal(rootSlug('twin-b', clash), 'twin-b');
  assert.equal(rootSlug('x', clash), 'x', 'net is an id');
  assert.equal(rootSlug('net', clash), 'net');
  assert.equal(resolveRoot('twin', clash), 'twin', 'unknown word stays as typed');
  assert.equal(resolveRoot('net', clash), 'net');
});

test('a segment resolves to the id: id, name, any case, old links', () => {
  for (const [seg, id] of [
    ['thor', 'thor-2'],
    ['Thor', 'thor-2'],
    ['thor-2', 'thor-2'],
    ['THOR-2', 'thor-2'],
    ['sigyn', 'rt_mNHY_KilD2NGfq0F'],
    ['rt_mNHY_KilD2NGfq0F', 'rt_mNHY_KilD2NGfq0F'],
    ['loki', 'loki'],
    ['Loki', 'loki'],
    ['omarchy', 'omarchy'],
    ['unknown', 'unknown'],
  ])
    assert.equal(resolveRoot(seg, rows), id, seg);
});

test('names with spaces and odd characters make a clean segment, or fall back to the id', () => {
  assert.equal(nameSlug(' Lab 2 '), 'lab-2');
  assert.equal(nameSlug('é'), '');
  const r = [
    { id: 'lab-x', name: 'Lab 2' },
    { id: 'zz', name: '€' },
  ];
  assert.equal(rootSlug('lab-x', r), 'lab-2');
  assert.equal(resolveRoot('lab-2', r), 'lab-x');
  assert.equal(rootSlug('zz', r), 'zz');
});

test('a tree answer gives the rows', () => {
  const t = {
    home: { name: 'omarchy' },
    roots: [{ id: 'thor-2', name: 'thor' }, { name: 'peer' }],
  };
  assert.deepEqual(rowsOfTree(t), [
    { id: 'omarchy', name: 'omarchy' },
    { id: 'thor-2', name: 'thor' },
    { id: 'peer', name: 'peer' },
  ]);
});
