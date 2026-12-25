// the UI set a pack names (addendum 14, ruling P) and the one walk (ruling Q)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { parseManifest, uiSetOf } = await import('./pack.ts');
const { walkOn } = await import('./choice.ts');

const base = { id: 'duo', name: 'Duo', kind: 'drawn', slots: ['presence'] };
const sha = 'a'.repeat(64);

test('ui: plain by default; soft and edge when named; a word this app does not have is plain', () => {
  assert.equal(parseManifest(JSON.stringify(base)).ui, 'plain');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'soft' })).ui, 'soft');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'edge' })).ui, 'edge');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'glass' })).ui, 'plain');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: { soft: true } })).ui, 'plain');
  assert.equal(uiSetOf(undefined), 'plain');
});

test('flow is retired: still accepted (1.x packs), and it changes nothing about the set', () => {
  const m = parseManifest(JSON.stringify({ ...base, slots: ['main'], flow: 'main', ui: 'edge' }));
  assert.equal(m.ui, 'edge');
  assert.ok(m);
});

test('the walk: on only when skins are on for the device AND a skin is chosen somewhere in the tree', () => {
  const none = { home: { name: 'a' }, roots: [{ id: 'b' }] };
  const lab = { home: { name: 'a' }, roots: [{ id: 'b', skin: { id: 'blob', sha256: sha } }] };
  const home = { home: { name: 'a', skin: { id: 'vanta', sha256: sha } }, roots: [] };
  assert.equal(
    walkOn(none, false),
    false,
    "no skin anywhere: today's app, a root tap opens the list"
  );
  assert.equal(
    walkOn(lab, false),
    true,
    "a skin on another root: every root walks, yggdrasil's too"
  );
  assert.equal(walkOn(home, false), true);
  assert.equal(walkOn(lab, true), false, "turned off on this device: today's app");
  assert.equal(walkOn(null, false), false);
  assert.equal(
    walkOn({ home: { name: 'a', skin: { id: 'yggdrasil', sha256: sha } }, roots: [] }, false),
    false,
    'the built-in is no choice'
  );
});
