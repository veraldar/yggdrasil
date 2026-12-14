// "fix this" survives a reload (owner 11-29 10:01: the page reloaded 3 s after the tap, the
// stamp and the brief never left, an empty "fix main 10:01:33" stayed). The report is built
// with NO request, is in localStorage before the first one, a fresh page (a new module
// instance: what a reload is) sends it, and it is cleared only once the box answered 2xx.
// Run: node --test lib/fixit-client.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./fixit-client.ts') || spec.startsWith('./wire.ts') || spec === './wire')
      return next(new URL(spec === './wire' ? './wire.ts' : spec, import.meta.url).href, ctx);
    if (spec === './file-ref') return next(new URL('./file-ref.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const box = () => JSON.parse(store.get('oz-outbox') || '[]');

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const REF = { hash: 'b'.repeat(64), name: 'photo.jpg', mime: 'image/jpeg', size: 4242 };
const CTX = {
  error: 'could not send photo.jpg',
  detail: { text: 'what is in this picture?', refs: [REF] },
  slug: 'main',
  parentId: 'ses_parent_main',
  page: '/session/main?id=ses_parent_main',
  ua: 'test',
  diag: 'net-fail: ERR 4022ms POST /api/file/upload TypeError: Failed to fetch',
  now: new Date('2026-11-29T09:01:33Z'),
};

const { fixJob, sendFix } = await import('./fixit-client.ts');

test('the report is built with no request at all, and carries the turn, the picture and the parent', () => {
  globalThis.fetch = () => {
    throw new Error('fixJob must not touch the network');
  };
  const job = fixJob(CTX);
  assert.equal(job.url, '/api/session');
  assert.equal(job.body.agent, 'fix');
  assert.equal(job.body.key, job.key);
  assert.match(job.body.name, /^fix main \d/);
  const t = job.body.brief.text;
  assert.match(t, /error: could not send photo\.jpg/);
  assert.match(t, /the message that failed to send: "what is in this picture\?"/);
  assert.match(t, new RegExp(`hash ${REF.hash}`));
  assert.match(t, /session id ses_parent_main/);
  assert.deepEqual(job.body.brief.refs, [REF]);
});

test('the brief is current: tree-next paths, brain :4101, no parent verdict, ends with UNSHIPPED', () => {
  for (const ctx of [CTX, { ...CTX, slug: 'main-lab', parentId: 'ses_main_lab' }, { ...CTX, slug: undefined, parentId: undefined }]) {
    const t = fixJob(ctx).body.brief.text;
    assert.doesNotMatch(t, /~\/Work\/bifrost/, 'dead path');
    assert.doesNotMatch(t, /4096/, 'dead port');
    assert.doesNotMatch(t, /APPROVE|REJECT/, 'no parent verdict');
    assert.doesNotMatch(t, /uncommitted/, 'a fix is not left uncommitted');
    assert.match(t, /~\/Work\/tree-next/);
    assert.match(t, /git -C ~\/Work\/tree-next worktree add/);
    assert.match(t, /root\/src/);
    assert.match(t, /:4101/);
    assert.match(t, /UNSHIPPED: <branch>@<sha>/);
    assert.ok(
      t.trimEnd().split('\n').slice(-3).join('\n').includes('UNSHIPPED'),
      'UNSHIPPED is in the ending lines'
    );
  }
  // the parent is named for context only (the root's own fix is never handed to the fixer)
  const t = fixJob({ ...CTX, slug: 'main-lab', parentId: 'ses_main_lab' }).body.brief.text;
  assert.match(t, /session id ses_main_lab/);
  assert.doesNotMatch(t, /rules on your fix/);
});

test('in the outbox BEFORE the first request; a reload (a fresh page) delivers it, same key; cleared on 2xx', async () => {
  store.clear();
  // a tap made just now (CTX.now is 11-29: a replay drops what is a day old — the next test)
  const job = fixJob({ ...CTX, now: new Date() });
  let atFirstFetch = null;
  // page 1: the channel is down, the page dies 1.5 s after the tap
  globalThis.fetch = async () => {
    atFirstFetch ??= box().map((j) => j.key);
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(sendFix(job, { untilMs: 1_500 }));
  assert.deepEqual(atFirstFetch, [job.key], 'persisted before any request went');
  assert.deepEqual(
    box().map((j) => j.key),
    [job.key],
    'still queued after the page gave up'
  );

  // page 2: a NEW module instance (what a reload is); the channel is back
  const fresh = await import('./wire.ts?boot=2');
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return json({ id: 'ses_fix', title: 'fix main 10:01:33', briefed: true });
  };
  assert.equal(await fresh.outboxReplay(), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/api/session');
  assert.equal(sent[0].body.key, job.key, 'the same report, so the box makes one session');
  assert.deepEqual(sent[0].body.brief.refs, [REF]);
  assert.match(sent[0].body.brief.text, /what is in this picture\?/);
  assert.deepEqual(box(), [], 'cleared once delivered');
});

test('a report a day old is dropped on boot, never sent', async () => {
  store.clear();
  const job = fixJob({ ...CTX, now: new Date(Date.now() - 25 * 3600_000) });
  store.set('oz-outbox', JSON.stringify([job])); // what an earlier page queued yesterday
  const fresh = await import('./wire.ts?boot=day');
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return json({ id: 'ses_x' });
  };
  assert.equal(await fresh.outboxReplay(), 0);
  assert.equal(calls, 0, 'nothing sent');
  assert.deepEqual(box(), [], 'and it is gone');
});

test('never cleared without a 2xx: the pin reconnecting or a failing box keep it; a refusal ends it', async () => {
  store.clear();
  const job = fixJob(CTX);
  globalThis.fetch = async () =>
    json({ error: 'pin-reconnecting' }, 503, { 'x-bifrost-via': 'reconnecting' });
  const r1 = await sendFix(job, { untilMs: 1_200 });
  assert.equal(r1.status, 503);
  assert.deepEqual(
    box().map((j) => j.key),
    [job.key]
  );
  globalThis.fetch = async () => json({ error: 'brain 500' }, 500);
  const r2 = await sendFix(job, { untilMs: 5_000, brainTries: 2 });
  assert.equal(r2.status, 500);
  assert.deepEqual(
    box().map((j) => j.key),
    [job.key],
    'a failing box is not a delivery'
  );
  globalThis.fetch = async () => json({ error: 'an empty report' }, 400);
  const r3 = await sendFix(job);
  assert.equal(r3.status, 400);
  assert.deepEqual(box(), [], 'the box said no in its own words: final');
});
