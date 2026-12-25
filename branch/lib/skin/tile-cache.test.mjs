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

// ── the cache never outlives a refusal ──
const kept = async (n) => {
  store.clear();
  const sha2 = String(n).repeat(64).slice(0, 64);
  store.set(
    'oz-tile-cache',
    JSON.stringify({
      m: { [sha2]: text },
      t: { [`${sha2}/cream`]: '{"x":1}' },
      order: [`m:${sha2}`, `t:${sha2}/cream`],
    })
  );
  return sha2;
};
const answer = (status) => async () => ({
  ok: status === 200,
  status,
  text: async () => (status === 200 ? text : ''),
});

for (const status of [404, 409, 403]) {
  test(`a ${status} for the manifest drops the kept entry at once and the tile may not wear it any more`, async () => {
    const sha2 = await kept(String(status)[0]);
    globalThis.fetch = answer(status);
    const m = await import(`./manifest.ts?refuse=${status}`);
    assert.equal(
      m.peekManifest(sha2)?.ui,
      'soft',
      'before the host answers, the kept pack dresses the tile'
    );
    assert.equal(await m.manifestOf(sha2), null);
    assert.equal(m.wasRefused(sha2), true);
    assert.equal(m.peekManifest(sha2), null, 'after the refusal: nothing to wear');
    assert.equal(
      JSON.parse(store.get('oz-tile-cache')).m[sha2],
      undefined,
      'and nothing kept for the next load'
    );
    // the next page load starts without it
    const again = await import(`./manifest.ts?refuse-reload=${status}`);
    assert.equal(again.peekManifest(sha2), null);
  });
}

for (const [label, fetcher] of [
  ['a 503 (a restart)', answer(503)],
  [
    'no answer (a network error)',
    async () => {
      throw new Error('offline');
    },
  ],
]) {
  test(`mutant arm: ${label} is no verdict — the kept entry stays and still dresses`, async () => {
    const sha2 = await kept((label.length % 7) + 2);
    globalThis.fetch = fetcher;
    const m = await import(`./manifest.ts?transient=${label.length}`);
    assert.equal(await m.manifestOf(sha2), null);
    assert.equal(m.wasRefused(sha2), false);
    assert.equal(m.peekManifest(sha2)?.ui, 'soft');
    assert.ok(JSON.parse(store.get('oz-tile-cache')).m[sha2]);
  });
}

test('a fetch that verifies the pack lifts an earlier refusal', async () => {
  const sha2 = await kept(7);
  const m = await import('./manifest.ts?lift=1');
  globalThis.fetch = answer(404);
  await m.manifestOf(sha2);
  assert.equal(m.wasRefused(sha2), true);
  globalThis.fetch = answer(200);
  assert.equal((await m.manifestOf(sha2))?.ui, 'soft');
  assert.equal(m.wasRefused(sha2), false);
  assert.equal(m.peekManifest(sha2)?.ui, 'soft');
});

test('a kept manifest is not a verified one: manifestOf still asks the host', async () => {
  const sha2 = await kept(8);
  let asked = 0;
  globalThis.fetch = async () => {
    asked++;
    return { ok: true, status: 200, text: async () => text };
  };
  const m = await import('./manifest.ts?asks=1');
  assert.equal(m.peekManifest(sha2)?.ui, 'soft');
  await m.manifestOf(sha2);
  assert.equal(asked, 1);
});
