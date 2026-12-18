// /roots/<name>/… behind a v1 trunk: a root's display name addresses its page when it is no id
// (lib/roots.ts rootIdOfName, middleware.ts byRootName). 12-17: the Mac Studio root is id "thor-2",
// named "thor", and https://ap.veraldar.org/roots/thor/artifacts showed the retired raspi2 "thor"
// (empty, off). Run: node --test lib/root-by-name.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/'))
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'root-by-name-'));
const state = path.join(home, 'state');
mkdirSync(state, { recursive: true });
const dirOf = (roots) =>
  writeFileSync(
    path.join(state, 'trunk-state.json'),
    JSON.stringify({ version: 1, directory: { roots } })
  );
process.env.BIFROST_ROOTS_FILE = path.join(state, 'roots.json');
process.env.BIFROST_DEVICES_FILE = path.join(state, 'devices.json');
after(() => rmSync(home, { recursive: true, force: true }));

const { rootIdOfName } = await import('./roots.ts');

test("a name that no id has is that one root's id", () => {
  dirOf([
    { id: 'omarchy', name: 'omarchy' },
    { id: 'thor-2', name: 'thor' },
    { id: 'rt_mNHY_KilD2NGfq0F', name: 'sigyn' },
    { id: 'loki', name: 'Loki' },
  ]);
  assert.equal(rootIdOfName('thor'), 'thor-2');
  assert.equal(rootIdOfName('sigyn'), 'rt_mNHY_KilD2NGfq0F');
  assert.equal(rootIdOfName('Loki'), 'loki');
});

test('an id is never shadowed by a name; unknown and ambiguous names stay as typed', () => {
  dirOf([
    { id: 'thor', name: 'old' },
    { id: 'thor-2', name: 'thor' },
    { id: 'a', name: 'twin' },
    { id: 'b', name: 'twin' },
  ]);
  assert.equal(rootIdOfName('thor'), null, 'thor is an id here: it stays the root with that id');
  assert.equal(rootIdOfName('twin'), null, 'two roots named twin: no address');
  assert.equal(rootIdOfName('nobody'), null);
  assert.equal(rootIdOfName('thor-2'), null, 'an id needs no alias');
});

test('no trunk directory (v0 hub, empty list): nothing is aliased', () => {
  dirOf([]);
  assert.equal(rootIdOfName('thor'), null);
  rmSync(path.join(state, 'trunk-state.json'));
  assert.equal(rootIdOfName('thor'), null);
});
