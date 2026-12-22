// what this phone kept of a pack (addendum 14, R): a root tile is dressed from it on its first frame
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/'))
      return next(new URL(`../../${spec.slice(2)}.ts`, import.meta.url).href, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
};
const sha = 'b'.repeat(64);
const text = JSON.stringify({ id: 'duo', name: 'Duo', kind: 'drawn', slots: ['home'], ui: 'soft' });

test('a pack this device never saw is not kept (the tile waits for the fetch)', async () => {
  const { peekManifest } = await import('./manifest.ts');
  assert.equal(peekManifest(sha), null);
});

test('a fetched manifest is kept as text and read back with its set, synchronously', async () => {
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => text });
  const { manifestOf } = await import('./manifest.ts');
  assert.equal((await manifestOf(sha)).ui, 'soft');
  const kept = JSON.parse(store.get('oz-tile-cache'));
  assert.equal(kept.m[sha], text);
});

test('a later load (module memory gone, storage kept) paints the set before any fetch', async () => {
  // a fresh module instance = a reload of the page
  globalThis.fetch = async () => {
    throw new Error('no network on the first frame');
  };
  const { peekManifest } = await import('./manifest.ts?reload=1');
  assert.equal(peekManifest(sha)?.ui, 'soft');
  // mutant arm: with the kept packs erased the same call knows nothing (so the check above can differ)
  store.delete('oz-tile-cache');
  const again = await import('./manifest.ts?reload=2');
  assert.equal(again.peekManifest(sha), null);
});

test('themes are kept too, and the list stays small', async () => {
  const { keepThemeText, peekThemeText } = await import('./manifest.ts?reload=3');
  for (let i = 0; i < 60; i++) keepThemeText(`${sha}/t${i}`, '{}');
  assert.equal(peekThemeText(`${sha}/t59`), '{}');
  assert.equal(peekThemeText(`${sha}/t0`), null);
  assert.ok(JSON.parse(store.get('oz-tile-cache')).order.length <= 32);
});
