// Settings v2 pure halves: harness rows, my defaults, the provider form.
// Run: node --test lib/settings-v2.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  absentLine, harnessState, harnessesFromEngines, normalizeHarnesses, roleWarning, sharesSignIn,
  defaultModelChoices, normalizeHarnessRow, rolesWithOwnModel,
} from './harnesses.ts';
import {
  appliedLine, chainKey, fieldState, makeDefaultBody, missingRoles, normalizeDefaults, resetBody, roleState,
} from './role-defaults.ts';
import { PRESETS, apiOf, brainType, formError, providerBody, providerLine, savedLine } from './provider-form.ts';

const rows = normalizeHarnesses([
  { name: 'codex', installed: false },
  { name: 'claude', installed: true, signed_in: true, account: 'Claude account', may_use: true, host: 'h1', roles: ['lead', 'build'] },
  { name: 'root', providers: 2, default_model: 'glm-5.3-flash' },
  { name: 'antigravity', installed: true, signed_in: false, sign_in_hint: 'agy login', may_use: true },
  { name: 'opencode', installed: true, signed_in: null, may_use: false },
  { name: 'copilot', installed: true, signed_in: true, account: 'GitHub account', may_use: true },
]);

test('harness rows come in the storyboard order, root first and always on', () => {
  assert.deepEqual(rows.map((r) => r.name), ['root', 'claude', 'antigravity', 'copilot', 'codex', 'opencode']);
  assert.equal(rows[0].may_use, true);
  assert.equal(rows[0].installed, true);
  assert.equal(rows[0].providers, 2);
  assert.equal(rows[0].default_model, 'glm-5.3-flash');
});

test('harness state: signed in / not signed in with the hint / not here / unknown', () => {
  const by = Object.fromEntries(rows.map((r) => [r.name, harnessState(r)]));
  assert.deepEqual(by.claude, { kind: 'ok', text: 'signed in · Claude account' });
  assert.deepEqual(by.antigravity, { kind: 'out', text: 'not signed in · agy login' });
  assert.deepEqual(by.codex, { kind: 'absent', text: 'not here' });
  assert.equal(by.opencode.kind, 'unknown');
});

test('a role that will not start says why, in the root\'s words', () => {
  assert.equal(roleWarning('claude', rows, 'hub'), null);
  assert.equal(roleWarning('root', rows, 'hub'), null);
  assert.equal(roleWarning(null, rows, 'hub'), null);
  assert.equal(roleWarning('codex', rows, 'hub'), 'will not start: Codex is not on this host');
  assert.equal(roleWarning('antigravity', rows, 'hub'), 'will not start: Antigravity is not signed in on this host');
  assert.match(roleWarning('opencode', rows, 'hub'), /may use is off/);
  // rows unknown (an old brain, a failed read) never invents a warning
  assert.equal(roleWarning('codex', null, 'hub'), null);
});

test('absent programs collapse into one line', () => {
  assert.equal(absentLine(rows), 'Codex — not installed for this account');
});

test('an old root: rows from its settings engines, sign-in not knowable', () => {
  const r = harnessesFromEngines(
    [{ name: 'root', model: 'glm' }, { name: 'claude', model: null, models: ['opus'] }],
    [{ name: 'lead', harness: 'claude' }, { name: 'main', harness: null }]
  );
  assert.deepEqual(r.map((x) => x.name), ['root', 'claude']);
  assert.equal(r[1].signed_in, null);
  assert.deepEqual(r[1].roles, ['lead']);
  assert.deepEqual(r[0].roles, ['main']);
});

test('shares this sign-in: same host, same program, installed there', () => {
  const claude = rows.find((r) => r.name === 'claude');
  const lab = normalizeHarnesses([{ name: 'claude', installed: true, host: 'h1' }]);
  const thor = normalizeHarnesses([{ name: 'claude', installed: true, host: 'h2' }]);
  const gone = normalizeHarnesses([{ name: 'claude', installed: false, host: 'h1' }]);
  assert.deepEqual(
    sharesSignIn(claude, [{ root: 'omarchy-lab', rows: lab }, { root: 'thor-2', rows: thor }, { root: 'x', rows: gone }]),
    ['omarchy-lab']
  );
  assert.deepEqual(sharesSignIn(rows[0], [{ root: 'a', rows: lab }]), []);
});

const DEF = {
  harness: 'claude', model: 'sonnet-think-high', variant: null, prompt: 'be brief',
  fallback: ['agy/gemini-4-neon-medium'],
};

test('default vs set here, field by field', () => {
  const same = { harness: 'claude', model: 'sonnet-think-high', variant: null, prompt: 'be brief ', fallback: ['antigravity/gemini-4-neon-medium'] };
  assert.equal(roleState(same, DEF), 'default'); // alias agy = antigravity, trailing space in a prompt
  assert.equal(fieldState('model', { ...same, model: 'opus' }, DEF), 'set here');
  assert.equal(roleState({ ...same, model: 'opus' }, DEF), 'set here');
  assert.equal(fieldState('harness', { harness: null }, { harness: 'root' }), 'default');
  assert.equal(fieldState('fallback', { fallback: 'none' }, DEF), 'set here');
  assert.equal(fieldState('fallback', { fallback: [] }, { fallback: [] }), 'default');
  // a list row carries only harness/model/fallback: the others are not compared
  assert.equal(roleState({ harness: 'claude', model: 'sonnet-think-high' }, { ...DEF, fallback: undefined }), 'default');
  // no default known → no tag
  assert.equal(roleState(same, null), null);
});

test('fallback chains compare by step, not by spelling', () => {
  assert.equal(chainKey(['agy/x', 'claude-code/opus']), chainKey(['antigravity/x', 'claude/opus']));
  assert.equal(chainKey('none'), 'none');
  assert.equal(chainKey(null), '');
  assert.equal(chainKey([{ engine: 'codex', model: null }]), 'codex');
});

test('defaults answer, reset body, make-default body', () => {
  const d = normalizeDefaults({ roles: { build: DEF, junk: 5 }, seeded_from: 'omarchy' });
  assert.deepEqual(Object.keys(d.roles), ['build']);
  assert.equal(d.seeded_from, 'omarchy');
  assert.equal(normalizeDefaults({ nope: 1 }), null);
  assert.deepEqual(resetBody(DEF, ['model']), { model: 'sonnet-think-high' });
  assert.deepEqual(resetBody({ harness: null }, ['harness', 'fallback', 'prompt']), { harness: 'root', fallback: [], prompt: '' });
  const m = makeDefaultBody({ harness: 'claude', model: 'opus', variant: null, fallback: [], fallbackNone: true, prompt: 'p' });
  assert.equal(m.apply, true);
  assert.equal(m.fallback, 'none');
  assert.deepEqual(makeDefaultBody({ harness: 'root', model: null, variant: null, fallback: ['claude'], fallbackNone: true, prompt: '' }).fallback, ['claude']);
});

test('which roots took the new default', () => {
  assert.equal(
    appliedLine({ omarchy: 'ok', 'omarchy-lab': 'ok', 'thor-2': 'set here', net: 'root net: 404 Not Found' }),
    'now the default on omarchy · omarchy-lab · thor-2 keeps its own (set here) · not reached: net (root net: 404 Not Found)'
  );
  assert.match(appliedLine({ a: 'set here', b: 'set here' }), /a · b keep their own/);
  // the root it was pressed on already holds the value
  assert.equal(
    appliedLine({ omarchy: 'set here', hub: 'ok', lab: 'set here' }, 'omarchy'),
    'now the default on omarchy · hub · lab keeps its own (set here)'
  );
  assert.equal(appliedLine({}), 'saved in my defaults');
});

test('roles in my defaults that this root lacks', () => {
  assert.deepEqual(missingRoles({ build: {}, oracle: {} }, [{ name: 'build' }]), ['oracle']);
  assert.deepEqual(missingRoles(null, []), []);
});

test('provider form: presets fill type + url, API types map onto the brain types', () => {
  assert.deepEqual(PRESETS.map((p) => p.id), ['zai', 'openrouter', 'openai', 'anthropic', 'other']);
  const or = PRESETS.find((p) => p.id === 'openrouter');
  assert.equal(brainType('openai', { api: or.api, type: or.type }), 'openrouter');
  assert.equal(brainType('anthropic', { api: or.api, type: or.type }), 'zai'); // the user flipped the API type
  assert.equal(brainType('openai', null), 'openai-compatible');
  assert.equal(apiOf({ dialect: 'anthropic', type: 'zai' }), 'anthropic');
  assert.equal(apiOf({ dialect: 'openai', type: 'ollama' }), 'openai');
  // an edited local provider keeps its type while the API type stays
  assert.equal(providerBody({ name: 'mac', api: 'openai', url: 'http://192.168.50.1:11434/', key: '' }, { api: 'openai', type: 'ollama' }, true).type, 'ollama');
});

test('provider body: key only when typed; models auto only on a new one', () => {
  const v = { name: ' z.ai ', api: 'anthropic', url: 'https://api.z.ai/api/anthropic/', key: '  sk-1 ' };
  assert.deepEqual(providerBody(v), { name: 'z.ai', type: 'zai', baseURL: 'https://api.z.ai/api/anthropic', apiKey: 'sk-1', models: 'auto' });
  const e = providerBody({ ...v, key: '' }, null, true);
  assert.equal('apiKey' in e, false);
  assert.equal('models' in e, false);
});

test('provider form errors and lines', () => {
  assert.match(formError({ name: 'a b', api: 'openai', url: 'https://x.y', key: '' }, false), /name/);
  assert.match(formError({ name: 'ab', api: 'openai', url: 'x.y', key: '' }, false), /base url/);
  assert.equal(formError({ name: 'ab', api: 'openai', url: 'http://h:1/v1', key: '' }, false), '');
  assert.equal(savedLine('omarchy', { reachable: true, latencyMs: 42 }), 'saved on omarchy · reachable ✓ (42ms)');
  assert.equal(savedLine('hub', undefined), 'saved on hub');
  assert.match(savedLine('hub', { reachable: false, latencyMs: null }), /not reachable/);
  assert.equal(
    providerLine('omarchy', { dialect: 'anthropic', type: 'zai', baseURL: 'https://api.z.ai/api/anthropic', keySource: 'env:ZAI_API_KEY' }),
    'anthropic API · api.z.ai/api/anthropic · key on omarchy'
  );
});

test('harness page: the models offered as the default, and the roles it does not move', () => {
  const list = ['claude-opus-5-6', 'claude-sonnet-5-6', 'opus', 'opus-think-high', 'claude-opus-5-6-think-max'];
  assert.deepEqual(defaultModelChoices('claude', list, 'opus'), ['claude-opus-5-6', 'claude-sonnet-5-6', 'opus']);
  // a default with a think level (set elsewhere) stays visible; nothing set adds nothing
  assert.deepEqual(defaultModelChoices('claude', list, 'opus-think-high')[0], 'opus-think-high');
  assert.deepEqual(defaultModelChoices('claude', list, null), ['claude-opus-5-6', 'claude-sonnet-5-6', 'opus']);
  assert.deepEqual(defaultModelChoices('claude', [], 'opus'), [], 'no list: free text');
  assert.deepEqual(defaultModelChoices('opencode', ['default'], null), []);
  assert.deepEqual(
    rolesWithOwnModel('claude', [
      { name: 'lead', harness: 'claude', model: 'opus-think-high' },
      { name: 'fix', harness: 'claude', model: null },
      { name: 'junior', harness: null, model: 'glm' },
    ]),
    ['lead opus-think-high']
  );
  assert.equal(normalizeHarnessRow({ name: 'claude', default_model: 'opus', runs: 'claude-opus-5-6' }).runs, 'claude-opus-5-6');
  assert.equal(normalizeHarnessRow({ name: 'claude' }).runs, null);
});
