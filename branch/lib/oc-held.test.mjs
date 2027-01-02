// R0102-22: a message the app holds back while a run is live keeps the time it was written. The app counts how
// long it held it (one clock, both ends) and says so to the brain; nothing of the phone's clock is in it.
// Run: node --test lib/oc-held.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';

process.chdir(mkdtempSync(path.join(tmpdir(), 'oc-held-'))); // the queue and the live list are files in the cwd
const posts = [];
const ends = [];
globalThis.__ocFetch = (_url, init) => {
  if (!init) return Promise.resolve([]); // (the transcript, for a run that is looked up again)
  posts.push({ at: Date.now(), ...JSON.parse(init.body) });
  return new Promise((done) => ends.push(done));
};
const STUBS = {
  './oc': 'export const ocFetch = (...a) => globalThis.__ocFetch(...a);',
  './oc-cache': 'export const bustCache = () => {};',
  './run-events': 'export const emitRunError = () => {};',
  './push': 'export const pushRunDone = async () => {};',
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUBS[spec])}`, shortCircuit: true };
    if (/^\.\/[\w-]+$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});
const { forward } = await import('./oc-forward.ts');
const { enqueue, queuedItems } = await import('./oc-queue.ts');
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

test('a held message says how long it was held, and the order stays', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1, 15, 40) });
  const sid = 'ses_held';
  // (no text: a run with one is looked up in the transcript when it ends)
  forward(sid, 'main', { refs: [], images: ['data:image/png;base64,AA'], key: 'key-one-1' });
  await settle();
  mock.timers.tick(10_000);
  enqueue(sid, { text: '', images: ['data:image/png;base64,BB'], files: [], key: 'key-two-2' });
  const shown = queuedItems(sid)[0].at; // the time the chat shows while it waits
  mock.timers.tick(90_000);
  enqueue(sid, { text: '', images: ['data:image/png;base64,CC'], files: [], key: 'key-three-3' });
  mock.timers.tick(30_000);
  ends.shift()({});
  await settle();
  mock.timers.tick(5_000);
  ends.shift()({});
  await settle();
  ends.shift()({});
  await settle();
  assert.deepEqual(posts.map((p) => p.meta.key), ['key-one-1', 'key-two-2', 'key-three-3']);
  assert.equal(posts[0].meta.held_ms, undefined, 'sent at once: nothing to say');
  assert.equal(posts[1].meta.held_ms, 120_000);
  assert.equal(posts[2].meta.held_ms, 35_000);
  assert.equal(posts[1].at - posts[1].meta.held_ms, shown, 'the same time as while it waited');
  mock.timers.reset();
});
