// Aliases + #chain= parser. Run: node --test lib/skin3d/chain.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './_hooks.mjs';

const { readToken, stateOf, emoOf } = await import('./aliases.ts');
const { parseChain, formatChain, chainHash } = await import('./chain.ts');

test("the owner's words map onto the tags and states (plan §5)", () => {
  const cases = {
    confused: 'curious',
    angry: 'frustrated',
    neutral: 'calm',
    pride: 'proud',
    smug: 'determined',
    serious: 'focused',
    Happy: 'happy',
  };
  for (const [w, e] of Object.entries(cases)) assert.equal(emoOf(w), e, w);
  const states = {
    working: 'work',
    delegating: 'deleg',
    'file in': 'in',
    'File-Out': 'out',
    file_in: 'in',
    error: 'err',
    finished: 'done',
    idle: 'idle',
  };
  for (const [w, s] of Object.entries(states)) assert.equal(stateOf(w), s, w);
  assert.equal(readToken('banana'), null);
  assert.equal(stateOf('happy'), null);
  assert.equal(emoOf('work'), null);
});

test("the owner's example chain", () => {
  const { chain, errors } = parseChain('#chain=happy/work,confused/idle,angry/idle');
  assert.deepEqual(errors, []);
  assert.deepEqual(
    chain.steps.map((s) => [s.emo, s.state, s.holdMs]),
    [
      ['happy', 'work', 1500],
      ['curious', 'idle', 1500],
      ['frustrated', 'idle', 1500],
    ]
  );
  assert.equal(chain.loop, false);
});

test('order inside a step does not matter; a missing state keeps the last; a missing emotion is calm', () => {
  const { chain } = parseChain('work/happy,proud,done');
  assert.deepEqual(
    chain.steps.map((s) => [s.emo, s.state]),
    [
      ['happy', 'work'],
      ['proud', 'work'],
      ['calm', 'done'],
    ]
  );
  assert.equal(parseChain('curious').chain.steps[0].state, 'idle', 'the first step starts at idle');
});

test('holds, loop, url encoding, errors', () => {
  const { chain, errors } = parseChain(
    'chain=' + encodeURIComponent('happy/working@2s,file out@750ms,angry@3') + '&loop=1'
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    chain.steps.map((s) => s.holdMs),
    [2000, 750, 3000]
  );
  assert.equal(chain.steps[1].state, 'out');
  assert.equal(chain.loop, true);
  const bad = parseChain('happy/banana,@x,sad/work/idle@zz');
  assert.ok(bad.errors.some((e) => e.includes('banana')));
  assert.ok(bad.errors.some((e) => e.includes('hold must look like')));
  assert.ok(bad.errors.some((e) => e.includes('two states')));
  assert.equal(parseChain('').chain.steps.length, 0);
  assert.equal(parseChain('x,'.repeat(100)).chain.steps.length, 0);
  assert.ok(parseChain('happy,'.repeat(70)).errors.some((e) => e.includes('more than 64')));
  assert.equal(parseChain('happy@999999s').chain.steps[0].holdMs, 60000, 'holds are capped');
});

test('format is canonical and round-trips', () => {
  for (const src of [
    '#chain=happy/work,confused/idle,angry/idle',
    'chain=proud/done@2.5s,calm/in&loop=1',
    'working/smug,file out,neutral@0.25s',
  ]) {
    const a = parseChain(src).chain;
    const text = formatChain(a);
    assert.deepEqual(parseChain(text).chain, a, text);
    assert.deepEqual(parseChain(chainHash(a)).chain, a);
  }
  assert.equal(
    formatChain(parseChain('happy/work,confused/idle,angry/idle').chain),
    'chain=happy/work,curious/idle,frustrated/idle'
  );
});

test('drawn faces beyond the tags are called by name (greed, envy-glare), round-trip, one per step', () => {
  assert.deepEqual(readToken('greed'), { kind: 'face', face: 'greed' });
  assert.deepEqual(readToken('Envy-Glare'), { kind: 'face', face: 'envy_glare' });
  assert.equal(
    readToken('angry').kind,
    'emo',
    'a tag word stays a tag (its face comes through the table)'
  );
  const { chain, errors } = parseChain('greed/work,happy/sloth/idle@2s,surprised');
  assert.deepEqual(errors, []);
  assert.deepEqual(chain.steps, [
    { state: 'work', emo: 'calm', holdMs: 1500, face: 'greed' },
    { state: 'idle', emo: 'happy', holdMs: 2000, face: 'sloth' },
    { state: 'idle', emo: 'calm', holdMs: 1500, face: 'surprised' },
  ]);
  assert.equal(formatChain(chain), 'chain=greed/work,happy/sloth/idle@2s,surprised/idle');
  assert.deepEqual(parseChain(formatChain(chain)).chain, chain);
  assert.match(parseChain('greed/wrath/work').errors.join(), /two faces/);
});
