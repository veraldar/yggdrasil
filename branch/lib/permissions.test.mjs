// permissions between roots + incognito, the app's side of the rule (lib/permissions.ts): what an
// answer is read as, when a save counts, and the words for a save that did not happen.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const P = await import(process.env.PERMS_SRC || './permissions.ts');

const row = (get, post, patch, del) => ({ get, post, patch, delete: del });
const OWN = {
  artifacts: row('all', 'yes', 'own', 'none'),
  sessions: row('all', 'own', 'own', 'own'),
};
const body = (over = {}) => ({
  root: 'loki',
  label: 'loki',
  home: false,
  state: 'ok',
  incognito: false,
  phone: { delete_artifacts: false },
  every: { preset: 'own', cells: OWN },
  roots: [
    {
      id: 'hub',
      label: 'hub',
      home: true,
      set: false,
      preset: 'open',
      cells: P.HOME_DEFAULT,
      changed: [],
    },
    { id: 'thor', label: 'thor', home: false, set: false, preset: 'own', cells: OWN, changed: [] },
  ],
  ...over,
});
const ok = (over) => P.readAnswer(200, body(over));

test('an answer is read whole or not at all', () => {
  assert.equal(ok().kind, 'ok');
  assert.equal(ok().off, null);
  const bad = [
    body({ state: 'fine' }),
    body({ incognito: 'no' }),
    body({
      every: { preset: 'own', cells: { ...OWN, sessions: row('all', 'yes', 'own', 'own') } },
    }),
    body({ every: { preset: 'own', cells: { artifacts: OWN.artifacts } } }),
    body({ roots: [{ id: 'hub' }] }),
    { error: 'no' },
    null,
  ];
  for (const b of bad) assert.equal(P.readAnswer(200, b).kind, 'error', JSON.stringify(b));
});

test('off, never read, and too old are three answers, none of them an error', () => {
  const last = P.readAnswer(200, { ...body(), offline: true, seen_ms: 5000 });
  assert.equal(last.kind, 'ok');
  assert.deepEqual(last.off, { seen: 5000 });
  // the brain's 503 for a root it never read
  assert.deepEqual(P.readAnswer(503, { offline: true, error: 'loki is off' }), {
    kind: 'off',
    seen: 0,
  });
  assert.deepEqual(P.readAnswer(200, { offline: true, seen_ms: 7 }), { kind: 'off', seen: 7 });
  assert.equal(P.readAnswer(200, { unsupported: true }).kind, 'unsupported');
  assert.equal(P.readAnswer(500, { error: 'boom' }).why, 'boom');
});

test('a save counts only when the answer holds what was asked', () => {
  const p = ok().p;
  assert.equal(P.holds(p, { incognito: true }), false);
  assert.equal(P.holds(ok({ incognito: true }).p, { incognito: true }), true);
  assert.equal(P.holds(p, { phone: { delete_artifacts: true } }), false);
  assert.equal(P.holds(p, { every: { preset: 'closed' } }), false);
  assert.equal(P.holds(p, { every: { cells: { artifacts: { delete: 'all' } } } }), false);
  assert.equal(P.holds(p, { every: { cells: { artifacts: { get: 'all' } } } }), true);
  // back to default: held once the row is no longer set apart
  assert.equal(P.holds(p, { roots: { thor: null } }), true);
  const set = ok({ roots: [{ ...body().roots[1], set: true }] }).p;
  assert.equal(P.holds(set, { roots: { thor: null } }), false);
  assert.equal(P.holds(p, { roots: { nobody: { preset: 'own' } } }), false);
});

test('the settings row says the rule in force in a few words', () => {
  assert.equal(P.ruleWord(null), '…');
  assert.equal(P.ruleWord(ok()), 'its own');
  assert.equal(P.ruleWord(ok({ incognito: true })), 'incognito');
  assert.equal(P.ruleWord(ok({ state: 'unreadable' })), 'unreadable · closed');
  assert.equal(P.ruleWord(ok({ every: { preset: null, cells: OWN } })), 'custom');
  assert.equal(P.ruleWord({ ...ok(), off: { seen: 1 } }), 'its own · off');
  assert.equal(P.ruleWord({ kind: 'unsupported' }), 'needs an update');
});

test('one by one: as above until set; home says what it has and that it deletes nothing', () => {
  const [hub, thor] = ok().p.roots;
  assert.equal(P.pairWord(thor), 'as above');
  assert.equal(P.pairWord({ ...thor, set: true, preset: null }), 'custom');
  assert.equal(P.pairWord(hub), 'open · deletes no artifacts');
  assert.equal(
    P.pairWord({ ...hub, set: true, preset: 'closed' }),
    'closed · deletes no artifacts'
  );
});

test('artifacts post is none or yes, every other cell none, own or all', () => {
  assert.deepEqual(P.choices('artifacts', 'post'), ['none', 'yes']);
  assert.deepEqual(P.choices('sessions', 'post'), ['none', 'own', 'all']);
  assert.deepEqual(P.choices('artifacts', 'delete'), ['none', 'own', 'all']);
});

test('what others may do with a file', () => {
  assert.equal(P.othersMay(ok().p), 'Other roots: look.');
  assert.equal(P.othersMay(ok({ incognito: true }).p), 'Other roots: nothing. It is incognito.');
  const apart = ok({ roots: [{ ...body().roots[0], set: true }] }).p;
  assert.equal(P.othersMay(apart), 'Other roots: look. Some are set apart.');
});

test('a failed save says what is true now, or that it cannot tell', () => {
  const on = { incognito: true };
  assert.equal(
    P.saveFailed('loki', on, '', null),
    'loki did not answer — cannot tell if it is incognito.'
  );
  assert.equal(
    P.saveFailed('loki', on, '', { kind: 'error', why: 'x' }),
    'loki did not answer — cannot tell if it is incognito.'
  );
  assert.equal(
    P.saveFailed('loki', on, 'disk full', ok()),
    'Not saved: loki is NOT incognito, other roots can still see it. disk full'
  );
  assert.equal(
    P.saveFailed('loki', { incognito: false }, '', ok({ incognito: true })),
    'Not saved: loki is still incognito.'
  );
  assert.equal(
    P.saveFailed('loki', on, '', { kind: 'off', seen: 0 }),
    'loki is off — nothing was saved.'
  );
  assert.equal(
    P.saveFailed('loki', { every: { preset: 'closed' } }, 'no', ok()),
    'loki did not save it. no'
  );
});

test('a lost answer is never "nothing was saved"; only the root being off says that', () => {
  const o = P.writeOutcome;
  assert.equal(o(200, {}), 'done');
  assert.equal(o(503, { offline: true }), 'off');
  assert.equal(o(502, { unknown: true }), 'unknown');
  assert.equal(o(503, { offline: true, unknown: true }), 'unknown');
  assert.equal(o(502, { error: 'the brain did not answer' }), 'unknown');
  assert.equal(o(504, null), 'unknown');
  assert.equal(o(null, null), 'unknown');
  assert.equal(o(503, { draining: true }), 'refused');
  for (const status of [400, 403, 409, 500]) assert.equal(o(status, {}), 'refused');

  const off = { kind: 'off', seen: 0 };
  const lost = (change, now) => P.saveFailed('loki', change, '', now, 'unknown');
  const cannot = 'loki did not answer — cannot tell if it was saved.';
  for (const now of [off, null, { kind: 'error', why: 'x' }, { ...ok(), off: { seen: 1 } }]) {
    assert.equal(lost({ incognito: false }, now), cannot);
    assert.equal(lost({ every: { preset: 'closed' } }, now), cannot);
  }
  assert.equal(
    lost({ incognito: true }, ok()),
    `${cannot} Read just now: it is NOT incognito, other roots can still see it.`
  );
  assert.equal(
    lost({ incognito: false }, ok({ incognito: true })),
    `${cannot} Read just now: it is incognito.`
  );
  assert.equal(
    P.saveFailed('loki', { incognito: true }, '', off, 'off'),
    'loki is off — nothing was saved.'
  );
});

test('the line under a cell is plain English for every verb and value', () => {
  const say = (kind, value, verb) => P.cellMeans(kind, value, verb, 'thor', 'loki');
  assert.equal(say('sessions', 'none', 'get'), 'none: thor cannot look at any of loki’s sessions.');
  assert.equal(say('artifacts', 'own', 'get'), 'own: thor can look only at what it made on loki.');
  assert.equal(say('artifacts', 'all', 'get'), 'all: thor can look at any of loki’s files.');
  assert.equal(say('artifacts', 'none', 'post'), 'none: thor cannot add files to loki.');
  assert.equal(
    say('sessions', 'none', 'post'),
    'none: thor cannot start work on loki, or write to any session there.'
  );
  assert.equal(say('artifacts', 'none', 'patch'), 'none: thor cannot change any of loki’s files.');
  assert.equal(say('sessions', 'own', 'delete'), 'own: thor can delete only what it made on loki.');
});
