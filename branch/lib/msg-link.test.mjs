import assert from 'node:assert/strict';
import { test } from 'node:test';
import { around, isMsgId, msgLink, ownSessionPath, want, wantedFor } from './msg-link.ts';

const all = Array.from({ length: 100 }, (_, i) => ({ id: `msg_${i}` }));

test('the link carries the message in the address', () => {
  const l = new URL(msgLink('https://ap.example/session/main?id=ses_1', 'msg_9'));
  assert.deepEqual([l.searchParams.get('id'), l.searchParams.get('msg')], ['ses_1', 'msg_9']);
  assert.deepEqual([isMsgId('msg_9a'), isMsgId('msg_'), isMsgId('msg_9&x'), isMsgId(null)], [true, false, false, false]);
});

test('an old message comes with its neighbours, at either end of the session too', () => {
  const ids = (l) => [l[0].id, l.at(-1).id, l.length];
  assert.deepEqual(ids(around(all, all, 'msg_50', 2)), ['msg_48', 'msg_52', 5]);
  assert.deepEqual(ids(around(all, all, 'msg_0', 2)), ['msg_0', 'msg_2', 3]);
  assert.deepEqual(ids(around(all, all, 'msg_99', 2)), ['msg_97', 'msg_99', 3]);
});

test('a message the list hides is opened itself, never its neighbour; a missing one is null', () => {
  const shown = all.filter((_, i) => i % 10 === 0);
  assert.deepEqual(around(all, shown, 'msg_55', 1).map((m) => m.id), ['msg_50', 'msg_55', 'msg_60']);
  assert.equal(around(all, all, 'msg_x'), null);
});

test('an address of this app opens in place, another host does not', () => {
  const o = 'https://ap.example';
  assert.equal(ownSessionPath(`${o}/session/main?id=ses_1&msg=msg_2`, o), '/session/main?id=ses_1&msg=msg_2');
  assert.equal(ownSessionPath('/session/a', o), '/session/a');
  assert.equal(ownSessionPath('https://ap.example.evil/session/a', o), null);
  assert.equal(ownSessionPath(`${o}/api/artifact/x.html`, o), null);
  assert.equal(ownSessionPath(undefined, o), null);
});

test('what a page has to open waits for its own page only', () => {
  want({ slug: 'main', pin: 'ses_1', msg: 'msg_2' });
  assert.equal(wantedFor('other'), null);
  assert.equal(wantedFor('main').msg, 'msg_2');
  want(null);
  assert.equal(wantedFor('main'), null);
});
