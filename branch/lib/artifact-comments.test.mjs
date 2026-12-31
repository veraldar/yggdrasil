// Comments on an artifact page: which pages opt in, what goes into the owner's message, and which
// loads of /api/artifact are sent on to the app's view.
// Run: node --test lib/artifact-comments.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-comments-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';

const PLAN =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="ygg-comments" content="main"></head>' +
  '<body><details data-comment="1"><summary>Your yes is a tap</summary></details></body></html>';
const PLAIN = PLAN.replace('<meta name="ygg-comments" content="main">', '');
writeFileSync(path.join(dir, 'plan.html'), PLAN);
writeFileSync(path.join(dir, 'plain.html'), PLAIN);
writeFileSync(path.join(dir, 'plan.live.html'), PLAN);
writeFileSync(path.join(dir, 'notes.md'), '# Notes\n\nwords');
writeFileSync(path.join(dir, 'log.txt'), 'words');
after(() => rmSync(dir, { recursive: true, force: true }));

const C = await import('./artifact-comments.ts');
const route = await import('../app/api/artifact/[name]/route.ts');
const get = async (name, headers = {}, q = '') => {
  const r = await route.GET(new Request(`https://hub.test/api/artifact/${name}${q}`, { headers }), {
    params: Promise.resolve({ name }),
  });
  return { r, text: await r.text() };
};
const bounced = (t) =>
  t.includes('http-equiv="refresh"') && t.includes('/artifacts/comments?name=');

test('a page opts in by its meta, in the head', () => {
  assert.equal(C.commentsTarget(PLAN), 'main');
  assert.equal(C.commentsTarget(PLAIN), null);
  // quoted in the body (a page about this feature) is not an opt-in
  assert.equal(
    C.commentsTarget(PLAIN.replace('<body>', '<body><meta name="ygg-comments" content="x">')),
    null
  );
  assert.equal(C.commentsTarget(PLAN.replace('content="main"', 'content="a b/../c"')), 'main');
});

test('a point id is a number, never words', () => {
  for (const ok of ['1', '12', 'A3']) assert.equal(C.pointId(ok), ok);
  for (const no of ['yes', 'go', 'ship it', '1234', '', undefined])
    assert.equal(C.pointId(no), null);
});

test('pending: only words not yet delivered, by session, in page order', () => {
  const points = [
    { id: '1', to: 'main' },
    { id: '2', to: 'voice-full-duplex-lead' },
    { id: '3', to: 'main' },
    { id: '4', to: 'main' },
    { id: '5', to: 'main' },
  ];
  const got = C.pendingBatches(points, {
    1: { t: ' yes ' },
    2: { t: 'later' },
    3: { t: 'no', sent: 'no' },
    4: { t: 'now no', sent: 'yes' },
    5: { t: '   ' },
  });
  assert.deepEqual(
    got.map((b) => [b.to, b.ids]),
    [
      ['main', ['1', '4']],
      ['voice-full-duplex-lead', ['2']],
    ]
  );
  assert.equal(
    C.commentsMessage('plan.html', got[0].items),
    'Comments on /api/artifact/plan.html\n\nPoint 1: yes\n\nPoint 4 (changed): now no'
  );
  assert.match(
    C.commentsMessage('plan.html', got[1].items, 'old-lead'),
    /meant for the session old-lead/
  );
});

test('a broken or foreign store record is dropped', () => {
  assert.deepEqual(C.parseStore('not json'), {});
  assert.deepEqual(C.parseStore(null), {});
  assert.deepEqual(C.parseStore('{"1":{"t":"a","sent":"a"},"yes":{"t":"b"},"2":{"t":5}}'), {
    1: { t: 'a', sent: 'a' },
  });
});

test('a top-level load of an opted-in page goes on to the app view', async () => {
  for (const headers of [
    { 'sec-fetch-dest': 'document', accept: 'text/html' },
    { 'x-bifrost-dest': 'document', accept: 'text/html' }, // the pinned channel
    { accept: 'text/html,*/*' }, // no dest at all
  ]) {
    const { r, text } = await get('plan.html', headers);
    assert.equal(r.status, 200);
    assert.ok(bounced(text), JSON.stringify(headers));
  }
});

test('frames, fetches, ?plain=1, other pages and sealed pages are served as before', async () => {
  const doc = { 'sec-fetch-dest': 'document', accept: 'text/html' };
  for (const [name, headers, q] of [
    ['plan.html', { 'sec-fetch-dest': 'iframe', accept: 'text/html' }],
    ['plan.html', { 'x-bifrost-dest': 'iframe', accept: 'text/html' }],
    ['plan.html', { accept: '*/*' }],
    ['plan.html', doc, '?plain=1'],
    ['plain.html', doc],
    ['plan.live.html', { 'sec-fetch-dest': 'iframe' }, '?sealed=1'],
  ]) {
    const { text } = await get(name, headers, q);
    assert.ok(!bounced(text), `${name} ${JSON.stringify(headers)} ${q ?? ''}`);
  }
  assert.equal((await get('plan.html', doc, '?plain=1')).text, PLAN);
});

test('two copies of the words: the later change wins, nothing is taken away', () => {
  const phone = { 1: { t: 'new', at: 20 }, 2: { t: 'old', at: 5 }, 3: { t: 'no date' } };
  const box = {
    1: { t: 'older', at: 10 },
    2: { t: 'newer', sent: 'newer', at: 9 },
    3: { t: 'seeded' },
    4: { t: 'only on the box', at: 1 },
  };
  const got = C.mergeStores(phone, box);
  assert.deepEqual(
    Object.fromEntries(Object.entries(got).map(([id, v]) => [id, v.t])),
    // 3: a tie (both from before the dates) keeps what this phone shows
    { 1: 'new', 2: 'newer', 3: 'no date', 4: 'only on the box' }
  );
  // a phone with an emptied cache takes the box's copy whole
  assert.deepEqual(C.mergeStores({}, box), box);
  assert.ok(C.storeWithin(box, got) === false && C.storeWithin(got, got));
  // an emptied box is a change like any other: the old words do not come back
  assert.equal(C.mergeStores({ 1: { t: '', at: 30 } }, box)[1].t, '');
});

const copy = await import('../app/api/artifact-comments/route.ts');
const URL_OF = (name) => `https://hub.test/api/artifact-comments?name=${encodeURIComponent(name)}`;
const load = async (name) => {
  const r = await copy.GET(new Request(URL_OF(name)));
  return { status: r.status, body: await r.json() };
};
const put = async (name, body, headers = { 'content-type': 'application/json' }) => {
  const r = await copy.PUT(
    new Request(URL_OF(name), {
      method: 'PUT',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
  return { status: r.status, body: await r.json() };
};

test('the box keeps a copy: a fresh phone reads back what was written', async () => {
  assert.deepEqual((await load('plan.html')).body, { store: {}, maker: null });
  assert.equal((await put('plan.html', { store: { 1: { t: 'one', at: 10 } } })).status, 200);
  // a second writer that never saw point 1: it stays
  await put('plan.html', { store: { 2: { t: 'two', at: 11 } } });
  // a stale phone does not put older words back
  await put('plan.html', { store: { 1: { t: 'stale', at: 2 } } });
  const got = await load('plan.html');
  assert.deepEqual(got.body.store, { 1: { t: 'one', at: 10 }, 2: { t: 'two', at: 11 } });
  const file = path.join(dir, 'comments', 'plan.html.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), got.body.store);
  // the gallery and the artifact route do not show the file
  const L = await import('./artifacts.ts');
  assert.ok(!(await L.listArtifacts()).some((e) => e.name.includes('.json')));
  assert.equal(await L.resolveArtifact('plan.html.json'), null);
});

test('saves at the same time keep every point', async () => {
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      put('plan.live.html', { store: { [i + 1]: { t: `p${i + 1}`, at: 1 } } })
    )
  );
  assert.equal(Object.keys((await load('plan.live.html')).body.store).length, 12);
});

test('only a page that is here gets a file, and only the app writes it', async () => {
  const body = { store: { 1: { t: 'x' } } };
  for (const name of [
    'gone.html',
    'log.txt',
    'door-tree.html',
    '../x.html',
    'plan.html.json',
    '',
  ]) {
    assert.equal((await put(name, body)).status, 404, name);
    assert.equal((await load(name)).status, 404, name);
  }
  // another site can send a plain form or text post without asking: refused
  assert.equal((await put('plan.html', body, { 'content-type': 'text/plain' })).status, 415);
  assert.equal(
    (
      await put('plan.html', body, {
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site',
      })
    ).status,
    403
  );
  assert.equal((await put('plan.html', 'not json')).status, 400);
  assert.equal((await put('plan.html', 'x'.repeat(1_000_001))).status, 413);
  // words are not ids: a record under any other key is dropped
  const got = await put('plan.html', { store: { yes: { t: 'go' } } });
  assert.ok(!('yes' in got.body.store));
});

test("another root's page keeps no copy here", async () => {
  const r = await copy.GET(new Request(`${URL_OF('plain.html')}&root=lab&session=ses_1`));
  assert.deepEqual(await r.json(), { store: {}, maker: null });
});

// ── a comment field on every page ──
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html' };
const keyed = (t) => t.includes('id="ygg-comment-key"');

test('a page opened on its own is itself plus the comment key', async () => {
  const { r, text } = await get('plain.html', DOC);
  assert.ok(text.startsWith(PLAIN), 'not one byte of the page is changed');
  assert.equal(text.match(/id="ygg-comment-key"/g).length, 1);
  assert.ok(text.includes('href="/artifacts/comments?name=plain.html"'));
  assert.equal(r.headers.get('content-security-policy'), 'sandbox allow-same-origin');
  for (const name of ['notes.md', 'plan.live.html'])
    assert.ok(keyed((await get(name, DOC)).text), name);
  // the pinned channel says it is a document under its own name
  assert.ok(keyed((await get('plain.html', { 'x-bifrost-dest': 'document' })).text));
});

test('frames, fetches, ?plain=1 and other files carry no key', async () => {
  for (const [name, headers, q] of [
    ['plain.html', { 'sec-fetch-dest': 'iframe', accept: 'text/html' }],
    ['plain.html', { accept: '*/*' }],
    ['plain.html', { accept: 'text/html,*/*' }], // does not say what it is
    ['plain.html', DOC, '?plain=1'],
    ['notes.md', { 'sec-fetch-dest': 'empty', accept: '*/*' }],
    ['plan.live.html', { 'sec-fetch-dest': 'iframe' }, '?sealed=1'],
    ['log.txt', DOC],
    ['door-tree.html', DOC],
  ]) {
    assert.ok(
      !keyed((await get(name, headers, q)).text),
      `${name} ${JSON.stringify(headers)} ${q ?? ''}`
    );
  }
  assert.equal((await get('plain.html', DOC, '?plain=1')).text, PLAIN);
});

test('the comment view frames an md page readable, and a page with points as before', async () => {
  const frame = { 'sec-fetch-dest': 'iframe', accept: 'text/html' };
  const { r, text } = await get('notes.md', frame, '?plain=1&page=1');
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.ok(text.includes('<h1') && !keyed(text));
  assert.ok(C.marksPoints(PLAN) && !C.marksPoints(PLAIN));
  // it opts in and marks nothing: the field for the whole page
  assert.ok(!C.marksPoints(PLAN.replace(' data-comment="1"', '')));
});

test('the comment on a whole page is his words under its address, root and all', () => {
  const items = [{ id: C.WHOLE, text: 'make it blue', changed: true }];
  assert.equal(
    C.commentsMessage(C.addressOf('a.html', {}), items),
    'Comments on /api/artifact/a.html\n\nmake it blue'
  );
  const at = C.whereOf(new URLSearchParams('root=lab&session=ses_1'));
  assert.equal(C.addressOf('a.html', at), 'a.html?root=lab&session=ses_1');
  assert.equal(
    C.commentsHref('a.html', at),
    '/artifacts/comments?name=a.html&root=lab&session=ses_1'
  );
  assert.deepEqual(C.whereOf(new URLSearchParams('root=../x&session=ses_1')), {});
  // a page cannot mark a point with the whole page's box; its words are kept all the same
  assert.equal(C.pointId(C.WHOLE), null);
  assert.deepEqual(C.parseStore('{"page":{"t":"a"},"pages":{"t":"b"}}'), { page: { t: 'a' } });
  for (const no of ['a.png', '../a.html', 'a..html', '.x.html', 'a.html/b'])
    assert.ok(!C.isPage(no), no);
});
