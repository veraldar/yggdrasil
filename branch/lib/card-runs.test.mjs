// 12-01 — a session's card says what EFFECTIVELY runs it, never a stand-in.
// Run: node --test lib/card-runs.test.mjs   (node ≥ 23.6 strips the .ts types itself)
// The owner's screenshot: `[MAIN] omarchy-lab` read "build · gemini-4-neon-high · working" — the
// proxy's stand-in stamp — while that MAIN ran root · glm-5.3-flash and Antigravity was out on
// quota for days. The brain now answers `runs` on every /tree and /session row; the card line and
// the list read it, and a session held for a quota reset says so instead of "working".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARD_ST, SWITCH_SHOWN_MS, cardLine, modelName, modelTag, rowState } from './card.ts';

const NOW = Date.parse('2026-12-01T06:39:59Z');

// the live record behind the screenshot (/tree row of ses_57ac8c96)
const LAB_MAIN = {
  id: 'ses_57ac8c96',
  title: '[MAIN] omarchy-lab',
  agent: 'build',
  engine: 'antigravity',
  model: { id: 'gemini-4-neon-high', providerID: 'antigravity' },
  card: { kind: 'root-main', status: 'working', engine: 'root', model: 'glm-5.3-flash' },
};

test('the lab MAIN proxy: the brain says coordinator · glm-5.3-flash — never the stand-in stamp', () => {
  const row = {
    ...LAB_MAIN,
    runs: { role: 'coordinator', engine: 'root', model: 'glm-5.3-flash' },
  };
  const l = cardLine(row, NOW);
  assert.deepEqual(
    [l.role, l.model, l.status, l.engine],
    ['coordinator', 'glm-5.3-flash', 'working', 'root']
  );
  assert.equal(l.held, null);
});

test('an older brain (no runs): a proxy of another MAIN never shows the stamp of this root', () => {
  const l = cardLine(LAB_MAIN, NOW);
  assert.equal(l.role, 'coordinator');
  assert.equal(l.model, 'glm-5.3-flash', 'the card names what its root reported');
  assert.ok(!JSON.stringify(l).includes('gemini'), JSON.stringify(l));
  assert.ok(!JSON.stringify(l).includes('build'), JSON.stringify(l));
});

test('after a fallback: the pair that served, never the home model beside another engine', () => {
  const fix = {
    agent: 'fix',
    engine: 'claude',
    model: { id: 'claude-opus-5-5' },
    card: { status: 'working', engine: 'antigravity', model: 'gemini-4-neon-high' },
  };
  const old = cardLine(fix, NOW); // an older brain: the card's pair
  assert.deepEqual([old.model, old.engine], ['gemini-4-neon-high', 'antigravity']);
  const l = cardLine(
    { ...fix, runs: { role: 'fix', engine: 'antigravity', model: 'gemini-4-neon-high' } },
    NOW
  );
  assert.deepEqual([l.role, l.model, l.engine], ['fix', 'gemini-4-neon-high', 'antigravity']);
});

test('held for a quota reset: "held", with its time — not "working"', () => {
  const until = NOW + 3 * 3600_000;
  const row = {
    agent: 'lead',
    card: { status: 'working' },
    runs: { role: 'lead', engine: 'claude', model: 'claude-opus-5-5', held_until: until },
  };
  const l = cardLine(row, NOW);
  assert.equal(l.status, 'held');
  assert.equal(l.held, until);
  const s = rowState(row, NOW);
  assert.equal(s.working, false, 'a held session is not working');
  assert.equal(s.key, 'held');
  // a reset already past is no hold
  const past = cardLine({ ...row, runs: { ...row.runs, held_until: NOW - 1 } }, NOW);
  assert.equal(past.status, 'working');
  assert.equal(rowState({ ...row, runs: { ...row.runs, held_until: NOW - 1 } }, NOW).working, true);
});

test('a plain session: its own role and model, its card status', () => {
  const l = cardLine(
    { agent: 'build', engine: 'claude', model: { id: 'sonnet' }, card: { status: 'done' } },
    NOW
  );
  assert.deepEqual([l.role, l.model, l.status, l.engine], ['build', 'sonnet', 'done', 'claude']);
  assert.equal(rowState({ card: { status: 'done' } }, NOW).working, false);
  assert.equal(
    rowState({ pending: true, card: { status: 'done' } }, NOW).working,
    true,
    'a run in flight works'
  );
});

test('the model tag: the exact model, and the switch for a day', () => {
  assert.deepEqual(
    ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-opus-5', 'opus-think-high', 'claude-opus-5-5-high', 'omlx/qwen4-35b-uncensored', 'gemini-4-neon-high', 'default', null].map(modelName),
    ['opus-5.6', 'sonnet-5.5', 'opus-5', 'opus', 'opus-5.5', 'qwen4-35b-uncensored', 'gemini-4-neon-high', '', '']
  );
  const runs = { engine: 'claude', model: 'opus-think-high', exact: 'claude-opus-5-6', was: 'claude-opus-5-5', since: NOW };
  assert.deepEqual(modelTag({ runs }, NOW + 1000), { name: 'opus-5.6', was: 'opus-5.5' });
  assert.deepEqual(modelTag({ runs }, NOW + SWITCH_SHOWN_MS), { name: 'opus-5.6', was: '' });
  // no exact id (another engine, an older brain): the model that served; nothing known: no tag
  assert.deepEqual(modelTag({ runs: { engine: 'antigravity', model: 'gemini-4-neon-high' } }, NOW), { name: 'gemini-4-neon-high', was: '' });
  assert.deepEqual(modelTag({ model: { id: 'claude-sonnet-5-6' } }, NOW), { name: 'sonnet-5.6', was: '' });
  assert.equal(modelTag({ runs: { engine: null, model: null }, model: { id: 'stand-in' } }, NOW), null);
});

// R1227-25: the link to its root dropped. The brain says `unknown`; a status the app has no word for shows nothing
test('a session whose link dropped reads unknown: not failed, not working', () => {
  const s = rowState({ card: { status: 'unknown' } }, NOW);
  assert.deepEqual([s.working, s.key], [false, 'unknown']);
  assert.equal(CARD_ST[s.key]?.w, 'unknown');
  assert.notEqual(CARD_ST[s.key]?.c, CARD_ST.failed.c);
});
