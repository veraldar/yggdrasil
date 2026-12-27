// No machine mark reaches the owner in brackets, and nothing that is not a mark is touched.
// Run: node --test lib/plain-marks.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { plainLine, plainMarks, withoutResent } from './plain-marks.ts';

// lib/route-tags.ts names its import without the extension, as Next wants it
registerHooks({ resolve: (spec, ctx, next) => next(spec === './slug' ? './slug.ts' : spec, ctx) });

const each = (by, cases) => {
  for (const [from, to] of cases) assert.equal(plainMarks(from, by), to);
};

test("the brain's mark in front of the owner's own message (12-26 21:31)", () => {
  each('owner', [
    ['[sent again after a brain restart] why is it slow', 'Sent again after a brain restart: why is it slow'],
    ['[sent again: the run on it was cut before it answered] why', 'Sent again, the run on it was cut before it answered: why'],
    [
      '[sent again after the quota reset — written 12-14 08:10 (3 h ago), not a new message] cut it',
      'Sent again after the quota reset — written 12-14 08:10 (3 h ago), not a new message: cut it',
    ],
    ['[bifrost · standing preferences from the door]\nlanguage: English', 'Bifrost · standing preferences from the door\nlanguage: English'],
  ]);
});

test("the owner's own brackets are his words", () => {
  for (const t of ['so [trunk, name, artifact] in the bar', 'the [tree] mark and [inbox]', '[x] done', '[note] keep it', 'see [this](http://a.b)'])
    assert.equal(plainMarks(t, 'owner'), t);
});

test('a reply: trunk alerts, one a line, and marks named in a sentence', () => {
  each('agent', [
    [
      '[trunk alert] the channel went down at 19:08\n[trunk alert] the trunk answers again',
      'Trunk alert: the channel went down at 19:08\nTrunk alert: the trunk answers again',
    ],
    ["I've told [MAIN]. The [tree] and [inbox] say so; see [image 2].", "I've told MAIN. The tree and inbox say so; see image 2."],
    ['a "[MAIN] thor" session', 'a "MAIN thor" session'],
    ['- [inbox] two reports', '- Inbox: two reports'],
  ]);
});

test('the clock line, the inbox, the tree view, a folded turn', () => {
  each('machine', [
    [
      '[clock 2026-12-27 16:40 CET] [gap since last user turn 2m] [context ≈ 43k tokens · rolls up at 200k]\nhello',
      'Clock 2026-12-27 16:40 CET · gap since last user turn 2m · context ≈ 43k tokens · rolls up at 200k\nhello',
    ],
    ['[inbox] Your sub-sessions reported:\n- "a" (done)', 'Inbox: Your sub-sessions reported:\n- "a" (done)'],
    ['[inbox since your last turn]\n- x', 'Inbox since your last turn\n- x'],
    ['[tree] your sessions now — 2 open', 'Tree: your sessions now — 2 open'],
    ['[station turn] [inbox] board verified => live', 'Station turn · inbox: board verified => live'],
    ['[from session “[MAIN]”]\ngo on', 'From session “[MAIN]”\ngo on'.replace('[MAIN]', 'MAIN')],
    ['done.\n\n[brain note] Your QUESTION is open', 'done.\n\nBrain note: Your QUESTION is open'],
    ["x\n\n[attached by the brain: the user's file(s), unedited — 3 file(s)]", "x\n\nAttached by the brain: the user's file(s), unedited — 3 file(s)"],
  ]);
});

test("a script's own tag in front of its message", () => {
  each('machine', [
    ['[release-1226 ship2] rc=0', 'release-1226 ship2: rc=0'],
    ['[release-1226 hour check] [trunk] ✓ no worse', 'release-1226 hour check · trunk: ✓ no worse'],
  ]);
});

test('not marks: links, code, checkboxes, references, paths, moods', () => {
  for (const by of ['agent', 'machine'])
    for (const t of [
      'open [MAIN](/session/main) or [tree](http://a.b)',
      'the `[tree]` line and\n```\n[inbox] raw\n[trunk alert] x\n```\nend',
      '```\n[inbox] still streaming',
      'see `x` [1] and\n[ ] one\n[x] two',
      'app/session/[slug]/page.tsx:12 and a[tree]',
    ])
      assert.equal(plainMarks(t, by), t, `${by}: ${t}`);
  assert.equal(plainMarks('[calm] Hello', 'agent'), '[calm] Hello');
  assert.equal(plainMarks('see `x` [inbox] here', 'agent'), 'see `x` inbox here');
  // it places a picture in a session's message: paste-marker reads it first
  assert.equal(plainMarks('[image 1] the tile is empty', 'machine'), '[image 1] the tile is empty');
});

test('where no picture can stand the image mark is words', () => {
  assert.equal(plainLine('[image 1] too round, see [image]', 'owner'), 'image 1 too round, see image');
});

test('a recalled message comes back without the mark in front', () => {
  assert.equal(withoutResent('[sent again after a brain restart] why'), 'why');
  assert.equal(withoutResent('why [sent again]'), 'why [sent again]');
});

test("a route tag to another root's MAIN keeps its link once its brackets are gone", async () => {
  const { linkRouteTags } = await import('./route-tags.ts');
  const to = [{ id: 'ses_t', title: '[MAIN] thor' }];
  assert.equal(
    linkRouteTags(plainMarks('→ [MAIN] thor: on its way', 'agent'), to),
    '→ [MAIN thor](/session/main-thor?id=ses_t): on its way'
  );
});
