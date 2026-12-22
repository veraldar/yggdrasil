// A draft's pictures are kept with its text (R1221-12: a restored draft with [image N] came back
// without the picture). Run: node --test lib/draft-files.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './file-ref') return next(new URL('./file-ref.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const { draftFilesKey, encodeDraftFiles, decodeDraftFiles, saveDraftFiles, loadDraftFiles } =
  await import('./draft-files.ts');

const H = (c) => c.repeat(64);
const ref = (c, mime = 'image/jpeg') => ({ hash: H(c), name: `${c}.jpg`, mime, size: 10 });
const mem = () => {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
};

test('round trip: the REFs come back in chip order', () => {
  const s = mem();
  saveDraftFiles(s, 'worker', [{ ref: ref('a') }, { ref: ref('b', 'text/plain') }]);
  assert.deepEqual(loadDraftFiles(s, 'worker'), [ref('a'), ref('b', 'text/plain')]);
});

test('per session: another slug has none', () => {
  const s = mem();
  saveDraftFiles(s, 'worker', [{ ref: ref('a') }]);
  assert.deepEqual(loadDraftFiles(s, 'other'), []);
});

test('a chip still uploading (no REF) is not stored; none left = key removed', () => {
  const s = mem();
  saveDraftFiles(s, 'w', [{ ref: ref('a') }, {}]);
  assert.deepEqual(loadDraftFiles(s, 'w'), [ref('a')]);
  saveDraftFiles(s, 'w', [{}]);
  assert.equal(s.m.has(draftFilesKey('w')), false);
  saveDraftFiles(s, 'w', []);
  assert.equal(s.m.has(draftFilesKey('w')), false);
});

test('only REF fields are stored (no blob, no object URL)', () => {
  const v = JSON.parse(encodeDraftFiles([{ ref: ref('a'), preview: 'blob:x', blob: {} }]));
  assert.deepEqual(v, [ref('a')]);
});

test('unreadable or forged storage = nothing, never a throw', () => {
  for (const raw of [null, '', '{', '"x"', '[{"hash":"nothex","size":1}]', '[1]', '{}']) {
    assert.deepEqual(decodeDraftFiles(raw), [], String(raw));
  }
});

test('no slug: nothing read or written', () => {
  const s = mem();
  saveDraftFiles(s, '', [{ ref: ref('a') }]);
  assert.equal(s.m.size, 0);
  assert.deepEqual(loadDraftFiles(s, ''), []);
});
