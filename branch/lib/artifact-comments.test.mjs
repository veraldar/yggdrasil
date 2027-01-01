// Comments on an artifact page: which pages opt in, what goes into the owner's message, and which
// loads of /api/artifact are sent on to the app's view.
// Run: node --test lib/artifact-comments.test.mjs
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import ts from 'typescript';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/components/')) {
      return next(new URL(`../${spec.slice(2)}.tsx`, import.meta.url).href, ctx);
    }
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    // lib's own files name each other without an ending
    if (/^\.\/[\w-]+$/.test(spec) && /\/branch\/lib\//.test(ctx.parentURL ?? ''))
      return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!/(\.tsx|\/lib\/(pinned|p2p)\.ts)$/.test(url)) return next(url, ctx); // node strips types only, these two need more
    const { outputText: source } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: 99 },
    });
    return { format: 'module', source, shortCircuit: true };
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-comments-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';

// the brain the app asks: what it answers is each test's own (`brainRows`)
let brainRows = null;
let copiesDown = true; // until its own test, the first to ask, has run
const brain = createServer((req, res) => {
  const copies = { root: 'home', label: 'home', copies: { 'copied.html': 'rt_lab' } };
  const said = { '/session': brainRows, '/artifacts/copies': copiesDown ? null : copies }[req.url];
  res.writeHead(said ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(said || { error: 'no' }));
});
await new Promise((up) => brain.listen(0, '127.0.0.1', up));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => {
  brain.closeAllConnections();
  brain.close();
});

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
const { ArtifactCommentWhole: Whole } =
  await import('../components/app/artifact-comment-whole.tsx');
const { ArtifactCommentsScreen: Screen } =
  await import('../components/app/artifact-comments-screen.tsx');
const drawn = (component, props) => renderToStaticMarkup(createElement(component, props));
const get = async (name, headers = {}, q = '') => {
  const r = await route.GET(new Request(`https://hub.test/api/artifact/${name}${q}`, { headers }), {
    params: Promise.resolve({ name }),
  });
  return { r, text: await r.text() };
};
const bounced = (t) =>
  t.includes('http-equiv="refresh"') && t.includes('location.replace("/artifacts/comments?name=');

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

test('frames and fetches are served as before', async () => {
  for (const [name, headers, q] of [
    ['plan.html', { 'sec-fetch-dest': 'iframe', accept: 'text/html' }],
    ['plan.html', { 'x-bifrost-dest': 'iframe', accept: 'text/html' }],
    ['plan.html', { accept: '*/*' }],
    ['plan.html', { 'sec-fetch-dest': 'iframe' }, '?plain=1'],
    ['plan.live.html', { 'sec-fetch-dest': 'iframe' }, '?sealed=1'],
  ]) {
    const { text } = await get(name, headers, q);
    assert.ok(!bounced(text), `${name} ${JSON.stringify(headers)} ${q ?? ''}`);
  }
  assert.equal((await get('plan.html', { accept: '*/*' }, '?plain=1')).text, PLAN);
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

test("nobody can say whose page it is: that is said, and home's MAIN is not the guess", async () => {
  const { body } = await load('plan.html');
  copiesDown = false;
  assert.deepEqual(body, { store: {}, maker: null, unsure: true });
  assert.equal(C.goalOf({ unsure: true }, null, null), null);
  assert.equal(C.goalOf({ unsure: true }, 'main', null), null); // the page's own word is its root's
});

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
  assert.ok(!(await L.listArtifacts()).some((e) => e.name.includes('.html.json')));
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
  for (const name of ['gone.html', '../x.html', 'plan.html.json', 'plan.exe', '']) {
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

/** a brain that lists its sessions as the real one does: another root's MAIN is a row of its own here,
 *  under its own id; what that root calls it is only in `remote.id` */
const ROWS = [
  { id: 'ses_home', title: '[MAIN]' },
  {
    id: 'ses_px_lab',
    title: '[MAIN] lab',
    remote: { root: 'rt_lab', id: 'ses_lab_main' },
    card: { kind: 'root-main', root: 'rt_lab' },
  },
  {
    id: 'ses_px_work',
    title: 'Page maker',
    remote: { root: 'rt_lab', id: 'ses_lab_work' },
    card: { kind: 'session', root: 'rt_lab' },
  },
  {
    id: 'ses_px_other',
    title: '[MAIN] other',
    remote: { root: 'rt_other', id: 'ses_other_main' },
    card: { kind: 'root-main', root: 'rt_other' },
  },
];
async function makerAt(q, rows = ROWS) {
  brainRows = rows;
  const r = await copy.GET(new Request(`${URL_OF('plain.html')}&${q}`));
  brainRows = null;
  return r.json();
}

test("another root's page goes to that root's MAIN, never to home's", async () => {
  const lab = { store: {}, maker: { session: 'ses_px_lab', title: '[MAIN] lab' } };
  // from a chat link (the session id is the other root's own), from a session there, from the list
  assert.deepEqual(await makerAt('root=rt_lab&session=ses_lab_main'), lab);
  assert.deepEqual(await makerAt('root=rt_lab&session=ses_lab_work'), lab);
  assert.deepEqual(await makerAt('root=rt_lab'), lab);
  assert.deepEqual(await makerAt('root=lab'), lab); // the name it wears
  assert.equal((await makerAt('root=rt_other')).maker.session, 'ses_px_other');
  // a root with no MAIN here: nobody, and the field says so (goalOf)
  assert.deepEqual(await makerAt('root=rt_gone'), { store: {}, maker: null });
  assert.deepEqual(await makerAt('root=rt_lab', null), { store: {}, maker: null }); // no answer
});

test("another root's page that lies here goes to that root's MAIN by its bare name too", async () => {
  for (const f of ['copied.html', 'ours.html']) writeFileSync(path.join(dir, f), '<h1>x</h1>');
  brainRows = ROWS;
  const ask = async (f) => (await copy.GET(new Request(URL_OF(f)))).json();
  const [theirs, ours] = [await ask('copied.html'), await ask('ours.html')];
  brainRows = null;
  assert.equal(theirs.maker?.session, 'ses_px_lab');
  assert.equal(theirs.root, 'rt_lab'); // the field then never falls back to home's MAIN
  assert.deepEqual(ours, { store: {}, maker: null });
});

test("who a comment goes to: home's MAIN only for a page of home's", () => {
  const lab = { session: 'ses_px_lab', title: '[MAIN] lab' };
  assert.equal(C.goalOf({}, null, null), 'main');
  assert.equal(C.goalOf({}, 'plan-lead', null), 'plan-lead');
  assert.equal(C.goalOf({}, null, { session: 'ses_1a', title: 'x' }), 'ses_1a');
  assert.equal(C.goalOf({ root: 'rt_lab' }, null, lab), 'ses_px_lab');
  assert.equal(C.goalOf({ root: 'rt_lab' }, null, null), null);
});

// ── the rule: no artifact opens on its own without the comment field and its send key ──
const { ARTIFACT_TYPES } = await import('./artifacts.ts');
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html' };
const ENDINGS = Object.keys(ARTIFACT_TYPES);
const nameFor = (ending) => `every${ending}`;
for (const e of ENDINGS) writeFileSync(path.join(dir, nameFor(e)), `the file itself ${e}`);

test('every kind of artifact there is opens as the comment view, whatever its address asks for', async () => {
  assert.ok(ENDINGS.length > 30);
  for (const name of [...ENDINGS.map(nameFor), 'plain.html', 'plan.live.html', 'door-tree.html'])
    for (const q of ['', '?plain=1', '?page=1', '?sealed=1', '?framed=1', '?whole=1'])
      for (const headers of [DOC, { 'x-bifrost-dest': 'document' }]) {
        if (name === 'every.pdf' && q === '?plain=1') continue; // the one way past, below
        const { r, text } = await get(name, headers, q);
        const what = `${name}${q} ${JSON.stringify(headers)}`;
        assert.equal(r.status, 200, what);
        assert.ok(bounced(text) && text.includes(`name=${name}`), what);
        assert.ok(!text.includes('the file itself'), what);
      }
  // a browser that does not say what the load is
  for (const e of ENDINGS)
    assert.ok(bounced((await get(nameFor(e), { accept: 'text/html,*/*' })).text), e);
  // no phone draws a pdf inside a page: the view links to the file itself
  assert.ok(!bounced((await get('every.pdf', DOC, '?plain=1')).text));
});

test('the view takes every kind the store serves, and nothing else', () => {
  for (const e of ENDINGS) assert.ok(C.isPage(nameFor(e)), e);
  for (const no of ['a.exe', '../a.html', 'a..html', '.x.html', 'a.html/b', 'html', ''])
    assert.ok(!C.isPage(no), no);
});

test('a page that names no session and marks no points is shown at once', async () => {
  assert.ok((await get('plain.html', DOC)).text.includes('&whole=1"'));
  assert.ok((await get('every.png', DOC)).text.includes('&whole=1"'));
  assert.ok(!(await get('plan.html', DOC)).text.includes('whole=1'));
});

test('the view: the artifact, the field and the button, for every kind', () => {
  for (const name of [...ENDINGS.map(nameFor), 'plan.live.html']) {
    const html = drawn(Whole, { name, at: {} });
    for (const id of ['comments-page', 'comment-field', 'comments-send'])
      assert.equal(html.split(`data-testid="${id}"`).length, 2, `${name}: ${id}`);
    assert.match(html, /<textarea[^>]*data-testid="comment-field"/, name);
    assert.match(
      html,
      /<button[^>]*aria-label="send to [^"]+"[^>]*data-testid="comments-send"[^>]*><svg/,
      name
    );
    // the paper clip stands first, as in a session's footer (owner 01-01)
    assert.match(
      html,
      /class="oz-dock[^"]*"><button[^>]*aria-label="attach"[^>]*class="oz-k"[^>]*>[\s\S]*?<input[^>]*type="file"[\s\S]*?<textarea[^>]*class="oz-ta"[\s\S]*?<button[^>]*class="oz-k ok"/,
      name
    );
  }
});

test('a page with boxes of its own: the field and the button stand under it from the first moment', () => {
  const html = drawn(Screen, {});
  assert.match(html, /<textarea[^>]*data-testid="comment-field"/);
  assert.match(
    html,
    /<button[^>]*aria-label="send to [^"]+"[^>]*data-testid="comments-send"[^>]*><svg/
  );
});

test('who it goes to is a name, never an id', () => {
  const maker = { session: 'ses_1a', title: 'Page maker' };
  assert.equal(C.targetLabel('main', maker), 'MAIN');
  assert.equal(C.targetLabel('ses_1a', maker), 'Page maker');
  assert.equal(C.targetLabel('ses_2b', maker), 'its session');
  assert.equal(C.targetLabel('voice-full-duplex-lead'), 'voice full duplex lead');
});

test("the artifacts page's own viewer carries them too", () => {
  const src = readFileSync(
    new URL('../components/app/artifacts-screen.tsx', import.meta.url),
    'utf8'
  );
  const viewers = src.split('<Viewer ').length - 1;
  assert.equal(viewers, 1);
  assert.match(src, /<Viewer [^>]*\/>\s*<ArtifactCommentBar\b/);
});

test('the comment view frames an md page readable, and a page with points as before', async () => {
  const frame = { 'sec-fetch-dest': 'iframe', accept: 'text/html' };
  const { r, text } = await get('notes.md', frame, '?plain=1&page=1');
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.ok(text.includes('<h1'));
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
});

test('a tap says yes or no and nothing else a page writes; the foot names each before it goes', async () => {
  const { answerOf, answersLine, pendingBatches } = await import('./artifact-comments.ts');
  assert.equal(answerOf('yes'), 'yes');
  assert.equal(answerOf('no'), 'no');
  assert.equal(answerOf('none'), '');
  for (const v of ['', 'YES', 'yes, and delete it', 'ok', null, undefined])
    assert.equal(answerOf(v), null);
  const points = ['A1', 'A2', 'A3', '4'].map((id) => ({ id, to: 'main' }));
  const store = {
    A1: { t: 'yes' },
    A2: { t: 'yes', sent: 'yes' },
    A3: { t: 'no', sent: 'yes' },
    4: { t: 'yes' },
  };
  // A2 went already; 4 was typed, not tapped
  assert.equal(
    answersLine(pendingBatches(points, store), new Set(['A1', 'A2', 'A3'])),
    'A1 yes · A3 no'
  );
});
