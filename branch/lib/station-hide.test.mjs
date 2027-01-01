// HIDE-STATION-USER-R1 — unit tests for the owner-voice machinery strip.
// Run: node --test lib/station-hide.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { hideNarration, isQuietReply, isRollup, stripStationLine, stripUserMachinery } from './station-hide.ts';

// the shape of the 23 Nov 13:30 leak: a session's final report injected as a plain user turn
const REPORT = [
  '# HIDE-STATION-R2 — verdict DONE (owner transcript clean)',
  '- Leak scope confirmed: hub served release 20261122-2146-111f06ee; strip commits lived on another branch.',
  '- Fix: ported the line-based strip into branch/lib/station-hide.ts, wired into messages GET.',
  '- Proven live: release 20261123-1329-81ebc091 deployed to hub-app + hub-app-tailnet ONLY.',
  '- New standing trap: run builds as systemd-run --user --unit=… bash -c \'build command\'.',
  '',
].join('\n');

test('a pure report turn (the 13:30 HIDE-STATION-R2 shape) renders as nothing', () => {
  assert.equal(stripUserMachinery(REPORT), '');
  // the existing station strip alone kept it: this is the leak
  assert.notEqual(stripStationLine(REPORT), '');
});

test('every report header form seen live is machinery', () => {
  for (const h of [
    '# PHONE-PAIR-R2 — fresh pair links',
    '# PAIR-PAGE-R1 — trunk pair flow diagnosis + proof',
    '# PHONE-PAIR-R3 — clickable, phone-reachable pair link',
    '# PAIR-MINT 2026-11-23T11:00Z',
    '## HIDE-STATION-R2: verdict DONE',
    '# SWAP-FIX-R12',
  ]) {
    assert.equal(stripUserMachinery(`${h}\n- one\n- two\n  continued\n`), '', h);
  }
});

test('pure brain blocks render as nothing', () => {
  const pure = [
    '[station turn] reports: "importer" (done): built, 18 tests pass',
    '[inbox] Reports from your sessions since the user last heard from you:\n- "a" (done, worth_knowing): x (id=ses_a)\n- "b" (failed, needs_you): y',
    '[inbox since your last turn]\n- "a" (done): x',
    '[context ≈ 43k tokens · rolls up at 200k]',
    '[context ≈ 43k tokens',
    '[clock 2026-11-19T10:00:00Z] [gap since last user turn 3m]',
    '[gap since last user turn 26h 4m]',
    [
      '[roots] where sessions can run (session_start root=<name>; default = this one):',
      '- omarchy (this root)',
      '- mac: unreachable right now',
      '[tree] your sessions now:',
      '- "P1 · integrator" [lead, idle, 3h ago] stage B done (id=ses_1)',
      '  - "sub" [build, done, 4h ago] built (id=ses_2)',
      'other sessions active in the last 2 days (the user\'s own):',
      '  - "x" [build, idle, 1d ago] y (id=ses_3)',
      'work other roots asked this machine for (theirs — never reuse it for this user):',
      '  - "z" [build, idle, 1d ago] w (id=ses_4)',
      '(3 closed session(s) hidden; sessions_find with archived=true)',
    ].join('\n'),
    '[tree] your sessions now:\n(none yet)\n',
    // the 12-02 view: the header says what the limit counts; a lead's overflow collapses to a count
    [
      '[tree] your sessions now — 24 open directly under you (limit 24; the limit counts only these, not the sub-sessions under them):',
      '- "New trunk build lead" [lead, working, 2m ago] v1 build (id=ses_1)',
      '  - "v1 · part 5" [build, working, 3m ago] x (id=ses_2)',
      '  (+19 more open sub-session(s) under it, not shown; none of them count toward your limit)',
      '- "P2" [build, done, 13d ago] stage B done (id=ses_3)',
      '(2 closed session(s) hidden; sessions_find with archived=true)',
    ].join('\n'),
    '[tree] your sessions now — 0 open directly under you (limit 24; the limit counts only these, not the sub-sessions under them):\n(none yet)\n',
  ];
  for (const t of pure) assert.equal(stripUserMachinery(t), '', t);
});

test('mixed turn: machinery lines go, the owner\'s words stay', () => {
  // the brain's wire shape: awareness line, clock header, inbox block, then the owner's text
  assert.equal(
    stripUserMachinery(
      '[context ≈ 43k tokens · rolls up at 200k]\n' +
        '[clock 2026-11-19T11:00:00Z] [gap since last user turn 5h 2m] [rules: <1h continuous flow; 1-24h brief re-anchor] [meanwhile]\n' +
        '[clock] lane x landed\n' +
        '[inbox since your last turn]\n- "a" (done): x\n' +
        'next ask'
    ),
    'next ask'
  );
  // the header as a same-line prefix: only its tokens go
  assert.equal(stripUserMachinery('[clock 2026-11-19T10:00:00Z] hello'), 'hello');
  // 12-18: the header is local time with its zone, UTC after it
  assert.equal(stripUserMachinery('[clock 2026-12-15 22:40 CET (21:40Z)] hello'), 'hello');
  assert.equal(
    stripUserMachinery('[clock 2026-12-15 22:40 CET (21:40Z)] [gap since last user turn 5m]\nnext ask'),
    'next ask'
  );
  assert.equal(
    stripUserMachinery('[clock 2026-11-19T11:00:00Z] [inbox since your last turn]\n- x\nnext ask'),
    'next ask'
  );
  // owner words before a report, and after it (a blank line or a prose line ends the block)
  assert.equal(stripUserMachinery(`can you check this?\n${REPORT}`), 'can you check this?');
  assert.equal(stripUserMachinery(`${REPORT}\nwhat does this mean?`), 'what does this mean?');
  assert.equal(
    stripUserMachinery('# PAIR-MINT 2026-11-23T11:00Z\n- link\nok worked!\n- my own note'),
    'ok worked!\n- my own note'
  );
  // a station one-liner in front of the owner's question
  assert.equal(
    stripUserMachinery('[station turn] reports: "importer" (done): built\nand the tests?'),
    'and the tests?'
  );
});

test('owner sentences without a marker at a line start are always kept, unchanged', () => {
  for (const t of [
    'was end to end badge puseh on ap.veraldar.org?',
    'was Trunk observability lead improved from review?',
    'ok worked!',
    'yes',
    'go',
    'in our agent tyoe who is reponsable to define goals, plan, specs, dev team?',
    '- buy milk\n- call mom',
    '# notes for later',
    '# Plan-R2 — later',
    '# TODO',
    'HIDE-STATION-R2 — did that land?',
    'the [tree] view is wrong',
    'what does [inbox] mean',
    'clock is off: [clock 2026-11-23T10:00:00Z]',
    '> [inbox] Reports from your sessions: quoted by me',
    '> # HIDE-STATION-R2 — verdict DONE',
    'tree',
    'inbox?',
    'other sessions are slow',
    '"Windows page blocked at W-MODEL, no way to give the PC a model" wha model the text to speach ?',
    '',
  ]) {
    assert.equal(stripUserMachinery(t), t.trim(), t);
  }
});

// SESSION-VISIBILITY 11-30 15:25:46: the owner typed "go"; MAIN's whole answer was the one line
// "→ Ship 2 fixes tonight (lead): your **go** is passed — …". The narration filter (made for
// opencode's mid-run lane acks, where a "Done" message follows) hid it — on the root brain one
// message IS the turn's answer, so the owner saw no reply at all and said "go" again a minute later.
test('a "→ …" reply that answers the owner\'s own turn is shown', () => {
  const reply = '→ Ship 2 fixes tonight (lead): your **go** is passed — gate, publish, deploy, then verified proof that ljoolq runs v1.1.0. ~75 min.';
  assert.equal(hideNarration(reply, true), false);
});

test('a pure lane ack on a turn the owner did not write stays hidden', () => {
  assert.equal(hideNarration('→ Labs lead: on its way', false), true);
  assert.equal(hideNarration('→ Labs lead: on its way'), true);
  assert.equal(hideNarration('Done — → Labs lead has it', false), false);
});

// QUIET-LEAK 12-08 14:00/14:01: MAIN answered two forwarded session reports (meta.from, no
// meta.auto) with "(quiet)"; the brain only flagged an AUTO turn's quiet reply internal, so the
// phone showed two "(quiet)" bubbles. The messages GET drops a whole-quiet reply whatever its flags.
test('a whole "(quiet)" reply is recognised, as the brain\'s is_quiet does', () => {
  for (const t of ['(quiet)', ' (quiet). ', '**(Quiet)**', '(QUIET)', '(quiet)\n', '...(quiet)...']) {
    assert.equal(isQuietReply(t), true, JSON.stringify(t));
  }
});

// R0101-35 (12-31 #11233, #11571, #11211): stored before the brain read them as the marker
test('the bare word and a marker begun twice are quiet too; a sentence with the word is not', () => {
  for (const t of ['Quiet', 'Quiet.', ' quiet', '(q quiet)', '(qu quiet)', '**(Q quiet)**']) assert.equal(isQuietReply(t), true, JSON.stringify(t));
  for (const t of ['Quiet night, all green', 'All quiet.', '(very quiet)', '(so quiet)', 'Quiet?']) assert.equal(isQuietReply(t), false, JSON.stringify(t));
});

// one table for the brain's rule and this one (root/src/status_truth_0101_tests.rs reads it too)
test('R0101-35: the quiet forms are the same as the brain\'s', () => {
  const forms = JSON.parse(readFileSync(new URL('./quiet-forms.json', import.meta.url), 'utf8'));
  for (const t of forms.quiet) assert.equal(isQuietReply(t), true, JSON.stringify(t));
  for (const t of forms.shown) assert.equal(isQuietReply(t), false, JSON.stringify(t));
});

// owner 12-27: MAIN's roll-up stood in the chat as a reply ("[This roll-up covers the conversation up to …]")
test('a roll-up is known by the brain\'s marks; a reply that talks about one is a reply', () => {
  assert.equal(isRollup({ role: 'assistant', summary: true, mode: 'compaction' }), true);
  assert.equal(isRollup({ role: 'assistant', summary: true }), true);
  for (const i of [undefined, {}, { role: 'assistant' }, { role: 'assistant', summary: false }, { role: 'user', summary: true }, { role: 'assistant', mode: 'build' }])
    assert.equal(isRollup(i), false, JSON.stringify(i));
});

test('a real answer that mentions (quiet) stays shown', () => {
  for (const t of ['(quiet) but done', 'Saved. (quiet)',  '', '** (quiet) **', 'All 18 tests pass.']) {
    assert.equal(isQuietReply(t), false, JSON.stringify(t));
  }
});

// eval 12-18 B6: glm-5.3-flash answered a "(quiet)" wake with "(qiuet)" (#7692) and the bubble
// showed. A whole reply that is one parenthesised word within one edit or swap of "quiet" is quiet
// — the same rule as the brain's `near_quiet` (root/src/main.rs).
test('a mistyped quiet marker is quiet', () => {
  for (const t of ['(qiuet)', '(quite)', '(queit)', '(quiet )'.replace(' ', ''), '(quet)', '(quiett)', '(quiat)', ' (Qiuet). ', '**(qiuet)**', '(quit)', '(uiet)']) {
    assert.equal(isQuietReply(t), true, JSON.stringify(t));
  }
});

test('a real reply near the quiet marker stays shown', () => {
  for (const t of ['(quiz)', '(quote)', '(suite)', '(qiuet) but done', 'Saved. (qiuet)', '(qiueet)', '(quiet) (quiet)', '(yes)', '(quietly)', '( qiuet )', '(qu1et)', '(q)', '()']) {
    assert.equal(isQuietReply(t), false, JSON.stringify(t));
  }
});
