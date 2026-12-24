// The built-in yggdrasil skin and the contract copy (ygg-skin addendum 7, ruling 4): the copied
// bytes are the lock's, everything generated is what the copied pack says, and today's colours are
// still today's. scripts/skin-pin.sh is the one writer; this test is its check.
// Run: node --test lib/skin/skin-pin.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const pin = join(root, 'scripts/skin-pin.mjs');
const read = (f, base = root) => readFileSync(join(base, f), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const run = (cmd, base = root) => spawnSync('node', [pin, cmd, '--root', base], { encoding: 'utf8' });

const TOKENS = ['branch/styles/tokens.css', 'frontend/trunk/tokens.css', 'branch/public/t/s/tokens.css'];
const GENERATED = [...TOKENS, 'branch/lib/world-seed.ts', 'branch/app/layout.tsx', 'branch/lib/skin/builtin.gen.ts', 'root/src/skin_builtin.rs'];
const COPIED = ['skins', 'branch/lib/skin/contract'];

/** the files `check` looks at, in a scratch tree */
function scratch() {
  const d = mkdtempSync(join(process.env.XDG_CACHE_HOME || join(process.env.HOME || tmpdir(), '.cache'), 'skin-pin-test-'));
  for (const f of [...GENERATED, ...COPIED]) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    cpSync(join(root, f), join(d, f), { recursive: true });
  }
  return d;
}

test('the copies are the lock\'s and the generated files are the pack\'s', () => {
  const r = run('check');
  assert.equal(r.status, 0, r.stderr);
});

test('the lock names a commit of each upstream repo and a hash of what was copied', () => {
  const lock = JSON.parse(read('skins/skins.lock.json'));
  for (const [what, l] of [['contract', lock.contract], ['yggdrasil', lock.builtin.yggdrasil]]) {
    assert.match(l.repo, /^dweeb-xyz\/(ygg-skin|skin-yggdrasil)$/, what);
    assert.match(l.commit, /^[0-9a-f]{40}$/, what);
    assert.match(l.version, /^\d+\.\d+\.\d+/, what);
    assert.match(l.sha256, /^[0-9a-f]{64}$/, what);
  }
  assert.deepEqual(Object.keys(lock.builtin), ['yggdrasil'], 'only yggdrasil is ever copied into this public repo');
});

test('only yggdrasil is in the app repo', () => {
  assert.deepEqual(readdirSync(join(root, 'skins')).sort(), ['skins.lock.json', 'yggdrasil']);
  assert.deepEqual(readdirSync(join(root, 'skins/yggdrasil')).sort(), ['PACK.sha256', 'pack']);
});

test('the three tokens.css are one file', () => {
  const [a, b, c] = TOKENS.map((f) => read(f));
  assert.equal(a, b);
  assert.equal(a, c);
});

// Today's colours (before the pin): the body of tokens.css — one block per world, ten colours each —
// hashed. A re-pin that retunes a world changes it: update this on purpose, in the review of that pin.
const TODAY_BODY = 'd3cd50c87fddf90c170aef30bc52a24e8658402f475060688ee833b4f135e9fa';

test('today\'s colours are today\'s colours', () => {
  const css = read('branch/styles/tokens.css');
  const body = css.slice(css.indexOf(':root'));
  assert.equal(sha(body), TODAY_BODY);
  assert.equal((body.match(/\[data-theme="/g) || []).length, 8);
  assert.equal((body.match(/--oz-/g) || []).length, 80);
});

test('generating again changes nothing', () => {
  const d = scratch();
  try {
    const before = GENERATED.map((f) => read(f, d));
    const g = run('gen', d);
    assert.equal(g.status, 0, g.stderr);
    assert.deepEqual(GENERATED.map((f) => read(f, d)), before);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('check refuses a hand edit anywhere: a copied byte, a generated file', () => {
  const edits = [
    ['skins/yggdrasil/pack/themes/aether.json', (s) => s.replace('#07080e', '#07080f'), /PACK\.sha256|lock/],
    ['skins/yggdrasil/pack/skin.json', (s) => s.replace('1.0.0', '1.0.1'), /PACK\.sha256|lock/],
    ['branch/lib/skin/contract/ygg-skin-1.md', (s) => s + '\nedited\n', /contract/],
    ['branch/styles/tokens.css', (s) => s.replace('#07080e', '#07080f'), /tokens\.css/],
    ['frontend/trunk/tokens.css', (s) => s + '\n', /tokens\.css/],
    ['branch/lib/world-seed.ts', (s) => s.replace("'terminus'", "'terminal'"), /world-seed/],
    ['branch/app/layout.tsx', (s) => s.replace("'utopia',", "'utopia', 'neon',"), /layout/],
    ['branch/lib/skin/builtin.gen.ts', (s) => s.replace('aether', 'ether'), /builtin\.gen/],
    ['root/src/skin_builtin.rs', (s) => s.replace('light and airy', 'heavy'), /skin_builtin/],
    ['skins/skins.lock.json', (s) => s.replace(/"sha256": "[0-9a-f]{4}/, '"sha256": "0000'), /lock|contract|skins\/yggdrasil/],
  ];
  for (const [file, edit, want] of edits) {
    const d = scratch();
    try {
      const was = read(file, d);
      const now = edit(was);
      assert.notEqual(now, was, `${file}: the edit changed nothing`);
      writeFileSync(join(d, file), now);
      const r = run('check', d);
      assert.equal(r.status, 1, `${file} passed check`);
      assert.match(r.stderr, want, file);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

test('the app lists the worlds the pack lists', async () => {
  const { WORLD_IDS } = await import('../world-seed.ts');
  const pack = JSON.parse(read('skins/yggdrasil/pack/skin.json'));
  assert.deepEqual([...WORLD_IDS], pack.themes);
  const { BUILTIN_THEMES, BUILTIN_PACK_ID, BUILTIN_DEFAULT_THEME } = await import('./builtin.gen.ts');
  assert.deepEqual(BUILTIN_THEMES.map((t) => t.id), pack.themes);
  assert.equal(BUILTIN_DEFAULT_THEME, pack.default);
  assert.equal(BUILTIN_PACK_ID, JSON.parse(read('skins/skins.lock.json')).builtin.yggdrasil.sha256);
});
