// 12-08 — a session on another root shows THAT root's roles, engines and models.
// Run: node --test lib/session-root.test.mjs   (node ≥ 23.6 strips the .ts types itself)
// The owner's screenshot: a session on loki (only Ollama qwen3.8-27b-uncensored) read home's
// "root 30% · Claude Code 84% · Antigravity", home's z.ai group of ten glm models and "the
// coordinator's default: root · glm-5.3-flash".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asListed,
  listKey,
  modelName,
  pickerProviders,
  remoteDefault,
  remoteRoster,
} from './session-root.ts';

// loki's GET /root/loki/settings once its brain offers only what its host can run (the Pi has no
// claude, agy, opencode or codex), its oMLX provider parked
const LOKI = {
  root: 'loki',
  home: false,
  reachable: true,
  models: ['qwen3.8-27b-uncensored'],
  roles: [
    {
      name: 'build',
      description: 'does one concrete task fully',
      harness: null,
      model: null,
      mode: 'primary',
      fallback: 'none',
      pinned: false,
    },
    {
      name: 'coordinator',
      description: "the user's entry point",
      harness: null,
      model: null,
      mode: 'primary',
      fallback: 'none',
      pinned: true,
    },
    { name: 'title', description: 'utility', mode: 'primary' },
  ],
  engines: [
    {
      name: 'root',
      label: 'root',
      word: null,
      model: 'qwen3.8-27b-uncensored',
      models: ['qwen3.8-27b-uncensored'],
      labels: {},
      more: false,
    },
  ],
};

test("loki's session: its roles, the root alone, its one model — nothing of home's", () => {
  const r = remoteRoster('loki', LOKI);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ['build', 'coordinator'],
    'utility prompts are no roles'
  );
  assert.deepEqual(r.agents[1], {
    name: 'coordinator',
    description: "the user's entry point",
    harness: null,
    model: null,
    fallback: 'none',
    pinned: true,
  });
  assert.deepEqual(
    r.engines.map((e) => [e.name, e.model]),
    [['root', 'qwen3.8-27b-uncensored']]
  );
  assert.deepEqual(r.providers, [
    {
      id: 'yggdrasil',
      name: 'loki',
      models: [{ id: 'qwen3.8-27b-uncensored', name: 'qwen3.8-27b-uncensored', variants: [] }],
    },
  ]);
  assert.equal(r.rootProviders.length, 1);
  assert.deepEqual(
    [
      r.rootProviders[0].id,
      r.rootProviders[0].name,
      r.rootProviders[0].models,
      r.rootProviders[0].reachable,
    ],
    ['yggdrasil', 'loki', ['qwen3.8-27b-uncensored'], true]
  );
  const all = JSON.stringify(r);
  for (const home of [
    'glm',
    'z.ai',
    'Claude Code',
    'Antigravity',
    'claude',
    'antigravity',
    'omlx',
  ]) {
    assert.ok(!all.includes(home), `nothing of home's: ${home}`);
  }
});

test("a root's coordinator default reads from its own engines (what the page's note shows)", () => {
  const r = remoteRoster('loki', LOKI);
  const role = r.agents.find((a) => a.name === 'coordinator');
  const e = role.harness || 'root';
  const model = role.model || r.engines.find((x) => x.name === e)?.model;
  assert.equal(`${e} · ${model}`, 'root · qwen3.8-27b-uncensored');
});

test('a root whose engines are not known (off, never polled): the root on its listed models', () => {
  const r = remoteRoster('thor', {
    root: 'thor',
    reachable: false,
    models: ['glm-5.3-flash', 'glm-5.3'],
    roles: [],
  });
  assert.deepEqual(r.engines, [
    {
      name: 'root',
      label: 'root',
      word: null,
      model: 'glm-5.3-flash',
      models: ['glm-5.3-flash', 'glm-5.3'],
      labels: {},
      more: false,
    },
  ]);
  assert.equal(r.rootProviders[0].reachable, false);
  assert.deepEqual(r.agents, []);
});

test('an older root that still lists every engine: shown as it says (its brain decides what it offers)', () => {
  const r = remoteRoster('lab', {
    models: [{ id: 'glm-5.3-flash' }],
    engines: [
      { name: 'root', model: 'glm-5.3-flash', models: ['glm-5.3-flash'] },
      {
        name: 'claude',
        label: 'Claude Code',
        word: 'claude',
        model: 'opus',
        models: ['opus'],
        more: false,
      },
    ],
  });
  assert.deepEqual(
    r.engines.map((e) => e.name),
    ['root', 'claude']
  );
  assert.deepEqual(
    r.providers[0].models.map((m) => m.id),
    ['glm-5.3-flash']
  );
});

test('garbage in: no throw, empty roster', () => {
  const r = remoteRoster('x', { roles: 'no', engines: [null, 3, {}], models: null });
  assert.deepEqual(r.agents, []);
  assert.deepEqual(
    r.engines.map((e) => e.name),
    ['root']
  );
  assert.deepEqual(r.providers, []);
  assert.deepEqual(r.rootProviders, []);
});

test("a remote session's default model is what its root says runs it — never home's", () => {
  // home's /session row for [MAIN] loki after the fix: runs = the card's served pair
  assert.deepEqual(
    remoteDefault({
      runs: { role: 'coordinator', engine: 'root', model: 'qwen3.8-27b-uncensored' },
    }),
    {
      providerID: 'yggdrasil',
      modelID: 'qwen3.8-27b-uncensored',
    }
  );
  assert.deepEqual(remoteDefault({ runs: { engine: 'claude', model: 'opus' } }), {
    providerID: 'claude',
    modelID: 'opus',
  });
  // a root that has not said: unknown, not home's glm-5.3-flash
  assert.equal(remoteDefault({ runs: { engine: 'root', model: null } }), null);
  assert.equal(remoteDefault({}), null);
});

test('a model has one name: provider/model, never a second prefix (12-26 omarchy-lab)', () => {
  // the env provider's own model gets its prefix
  assert.equal(modelName('yggdrasil', 'glm-5.3-flash'), 'yggdrasil/glm-5.3-flash');
  // another root's list names its other providers' models already routed
  assert.equal(modelName('yggdrasil', 'omlx/qwen4-35b'), 'omlx/qwen4-35b');
  // a session on a provider's model keeps the routed id beside the provider
  assert.equal(modelName('omlx', 'omlx/qwen4-35b'), 'omlx/qwen4-35b');
  assert.equal(modelName('omlx', 'qwen4-35b'), 'omlx/qwen4-35b');
  // a harness's own ids may hold a slash: they keep the harness in front
  assert.equal(modelName('opencode', 'openai/gpt-5'), 'opencode/openai/gpt-5');
});

test("a root's model group wears its name, not its id (12-26 sigyn read rt_mNHY…)", () => {
  const r = remoteRoster('rt_mNHY', { ...LOKI, root: 'rt_mNHY', label: 'sigyn' });
  assert.equal(r.providers[0].name, 'sigyn');
  assert.equal(r.rootProviders[0].name, 'sigyn');
  // an older root's answer has no label: the id, as before
  assert.equal(remoteRoster('loki', LOKI).rootProviders[0].name, 'loki');
});

test('a picker shows each model once (12-26: qwen4 as itself and as omlx/qwen4)', () => {
  const p = (id, name, models, more = {}) => ({ id, name, models, ...more });
  const env = p('yggdrasil', 'upstream', ['qwen4'], { env: true, twins: [] });
  const draw = (all) => pickerProviders(all).map((x) => [x.name, x.models]);
  // the provider repeats the upstream: one group, by the provider's name
  assert.deepEqual(draw([env, p('omlx', 'Mac oMLX', ['qwen4'], { twins: ['qwen4'] })]), [
    ['Mac oMLX', ['qwen4']],
  ]);
  // it has one model more: that one stays in its own group
  assert.deepEqual(draw([env, p('omlx', 'Mac oMLX', ['qwen4', 'x'], { twins: ['qwen4'] })]), [
    ['upstream', ['qwen4']],
    ['Mac oMLX', ['x']],
  ]);
  // another key or address (no twins), or an older brain that says nothing: untouched
  const other = p('omlx', 'Mac oMLX', ['qwen4']);
  assert.deepEqual(draw([env, other]), [
    ['upstream', ['qwen4']],
    ['Mac oMLX', ['qwen4']],
  ]);
});

test('a saved omlx/qwen4 is the listed qwen4', () => {
  assert.equal(asListed(listKey('omlx', 'omlx/qwen4'), ['qwen4']), 'qwen4');
  assert.equal(asListed(listKey('yggdrasil', 'qwen4'), ['qwen4', 'omlx/qwen4']), 'qwen4');
  assert.equal(asListed('omlx/qwen4', ['qwen4', 'omlx/qwen4']), 'omlx/qwen4');
  assert.equal(asListed('omlx/gone', ['qwen4']), null);
});
