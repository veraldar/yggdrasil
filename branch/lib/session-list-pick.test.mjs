// 12-24 — the owner: "I dont see it in the sesion list" (the IoT fleet lead, done 12-17, not
// closed, the brain's 135th session). The list kept only the newest 50.
// Run: node --test lib/session-list-pick.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENRICH_MAX, listCard, nameHits, pickListed, plainPreview } from './session-list-pick.ts';

// the brain's list on 12-24: 845 sessions, newest first, most of the old ones closed
const brain = Array.from({ length: 845 }, (_, i) => ({
  id: `ses_${i}`,
  title: i === 135 ? 'IoT fleet lead' : `s${i}`,
  archived: i >= 50 && i % 6 !== 0 && i !== 135,
}));

test('an older session that is not closed stays on the list', () => {
  const { rich, plain } = pickListed(brain);
  const ids = [...rich, ...plain].map((s) => s.id);
  assert.ok(ids.includes('ses_135'), 'the fleet lead is listed');
  assert.ok(!rich.some((s) => s.id === 'ses_135'), 'but its transcript is not read');
});

test('the transcript is read for the newest 50 only, as before', () => {
  const { rich } = pickListed(brain);
  assert.equal(rich.length, ENRICH_MAX);
  assert.deepEqual(
    rich.map((s) => s.id),
    brain.slice(0, 50).map((s) => s.id)
  );
});

test('older closed sessions stay off the list; the newest closed ones stay for the toggle', () => {
  const withClosed = brain.map((s, i) => (i === 3 ? { ...s, archived: true } : s));
  const { rich, plain } = pickListed(withClosed);
  assert.ok(
    rich.some((s) => s.id === 'ses_3'),
    'a closed one among the newest 50 is kept'
  );
  assert.ok(
    plain.every((s) => s.archived !== true),
    'no older closed one'
  );
  assert.equal(plain.length, brain.slice(50).filter((s) => !s.archived).length);
});

test('a short list is listed whole', () => {
  const few = brain.slice(0, 7);
  const { rich, plain } = pickListed(few);
  assert.equal(rich.length, 7);
  assert.equal(plain.length, 0);
});

test('an older session shows its last headline', () => {
  assert.equal(
    plainPreview({ headline: 'hub runs b39b2c66,\n6 roots on v1.2.2' }),
    'hub runs b39b2c66, 6 roots on v1.2.2'
  );
  assert.equal(plainPreview({ headline: 'x'.repeat(200) }).length, 80);
  assert.equal(plainPreview(null), '');
  assert.equal(plainPreview({ headline: 3 }), '');
});

test('search finds an older session by its name', () => {
  assert.deepEqual(
    nameHits(brain, 'iot FLEET').map((s) => s.id),
    ['ses_135']
  );
  assert.deepEqual(nameHits(brain, 's1').length > 0, true);
  // the newest 50 are searched in full already: never twice
  assert.ok(!nameHits(brain, 's1').some((s) => Number(s.id.slice(4)) < 50));
  assert.deepEqual(nameHits(brain, 'i'), []);
});

test('an older row carries the card fields the app reads, never the brief', () => {
  const card = {
    brief: 'x'.repeat(900),
    by: 'ses_main',
    status: 'done',
    headline: 'h',
    summary: 's',
    needs: '',
    engine: 'claude',
    model: 'opus',
    reported: 'msg_1',
    wakes: 1,
  };
  assert.deepEqual(listCard(card), {
    status: 'done',
    headline: 'h',
    summary: 's',
    needs: '',
    engine: 'claude',
    model: 'opus',
  });
  assert.equal(listCard(null), null);
  assert.deepEqual(listCard({ kind: 'root-main', root: 'hub' }), {
    kind: 'root-main',
    root: 'hub',
  });
});
