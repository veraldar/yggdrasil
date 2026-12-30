// The trunk's permissions held by a root's app: what a user branch may see, add to, change, remove, per root.
// Run: node --test lib/branch-rules.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (/^\.\.?\/[\w/-]+$/.test(spec) && ctx.parentURL?.includes('/branch/lib/')) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
  load: (url, ctx, next) =>
    next(url, url.endsWith('.json') ? { ...ctx, importAttributes: { type: 'json' } } : ctx),
});

const dir = mkdtempSync(path.join(tmpdir(), 'branch-rules-'));
const STATE = path.join(dir, 'trunk-state.json');
Object.assign(process.env, {
  BIFROST_AUTH: 'trunk',
  BIFROST_TRUNK_STATE: STATE,
  BIFROST_TRUNK_STATE_CHECK_MS: '1',
  BIFROST_PEER_STAMP: 'server.mjs',
  ARTIFACTS_DIR: dir,
  ARTIFACTS_MAIN_DIR: '',
  YGG_DOOR_TOKEN: 'x',
});

// a brain with a session on each root, and one the hidden root placed on the open one
const S = [
  { id: 'ses_here', title: 'mine' },
  { id: 'ses_open', title: 'on open', card: { root: 'rt_open' } },
  { id: 'ses_shut', title: 'on shut', remote: { root: 'rt_shut' } },
  { id: 'ses_from', title: 'from shut', card: { placed_by: { root: 'rt_shut' } } },
];
let up = true;
const got = [];
const brain = createServer((req, res) => {
  got.push(`${req.method} ${req.url}`);
  const say = (d) => res.end(JSON.stringify(d));
  if (!up) {
    res.statusCode = 503;
    return say({});
  }
  const at = req.url.split('?')[0];
  if (at === '/session') return say(S);
  if (at === '/tree') return say(S.map(({ id, title }) => ({ id, title })));
  if (at === '/asks') return say(S.map(({ id }) => ({ id: `msg_${id}`, home: { id: 'ses_here' }, session: { id } })));
  if (at === '/artifacts/copies') return say({ root: 'home', label: 'home', copies: { 'copy.html': 'rt_shut' } });
  res.statusCode = 404;
  say({ error: 'no route' });
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => {
  brain.close();
  rmSync(dir, { recursive: true, force: true });
});

const auth = await import('./trunk-auth.ts');
const rules = await import('./branch-rules.ts');
const { deviceGate, pageGate } = await import('./gate.ts');
const { deviceSees } = await import('./branch-limits.ts');
const { NextRequest } = await import('next/server');

const seed = Buffer.alloc(32, 3);
const key = auth.secretKeyFromSeed(seed);
const pub = auth.rawPublic(key);
const kid = auth.kidOf(pub);
const on = (get, post, patch, del) => ({ get, post, patch, delete: del });
const ROLES = {
  seq: 5,
  user: { every: on(true, true, false, false), roots: { rt_shut: on(false, false, false, false), rt_free: on(true, true, true, true) } },
  users: ['dev_phone', 'dev_was'],
};
let n = 0;
function state(roles) {
  const roots = [['home', 'home'], ['rt_open', 'open'], ['rt_shut', 'shut'], ['rt_free', 'free']];
  writeFileSync(
    STATE,
    JSON.stringify({
      version: 1,
      n: 'x'.repeat(++n), // another size: the reader looks at the file's stamp
      trunk: { url: 'https://t', issuers: ['https://t'] },
      root: { id: 'home', name: 'home' },
      keys: [{ kid, alg: 'ed25519', public: auth.b64url(pub), retired_at: null }],
      kill_epoch: 0,
      deny: [],
      directory: { roots: roots.map(([id, name]) => ({ id, name })) },
      ...(roles === undefined ? {} : { roles }),
    })
  );
  return new Promise((ok) => setTimeout(ok, 5));
}
function token(did, role) {
  const now = Date.now();
  const claims = {
    iss: 'https://t', sub: 'acc_1', did, role, rgn: 'loopback', kep: 0,
    iat: auth.rfc3339(now), exp: auth.rfc3339(now + 600_000), jti: auth.b64url(Buffer.alloc(16, 1)),
  };
  return auth.v4PublicSign(JSON.stringify(claims), key, JSON.stringify({ kid }));
}
const PHONE = token('dev_phone', 'member');
const ADMIN = token('dev_admin', 'admin');
const req = (method, url, tok = PHONE, { headers = {}, body } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { cookie: `bifrost_device=${tok}`, 'x-bifrost-peer': '127.0.0.1', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const gate = async (...a) => {
  const r = await deviceGate(req(...a));
  return r.headers.get('x-middleware-next') === '1' ? 200 : r.status;
};

test('every call of the app says which root it is about', () => {
  const api = new URL('../app/api/', import.meta.url).pathname;
  const files = readdirSync(api, { recursive: true }).filter((f) => f.endsWith('route.ts'));
  assert.ok(files.length > 70, 'the routes were found');
  const missing = [];
  for (const f of files) {
    const src = readFileSync(path.join(api, f), 'utf8');
    const at = `/api/${path.dirname(f)}`.replace(/\[\.\.\.\w+\]/g, 'a/b').replace(/\[\w+\]/g, 'x1');
    const verbs = [...src.matchAll(/export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
    assert.ok(verbs.length, f);
    for (const m of verbs) {
      const call = rules.callOf(m, at);
      if (!call) missing.push(`${m} ${at}`);
      // the route itself must ask
      else if (call.about === 'route' && !/from '@\/lib\/branch-limits'/.test(src)) missing.push(`${m} ${at}: asks nothing`);
    }
  }
  assert.deepEqual(missing, []);
  assert.equal(rules.callOf('POST', '/api/something-new'), null);
  assert.equal(rules.callOf('DELETE', '/api/session/ses_a').verb, 'delete');
  assert.equal(rules.callOf('POST', '/api/session/ses_a/close').verb, 'patch');
});

test('the rules: a root over every root, unknown names, a rule that cannot be read', () => {
  const st = { root: { id: 'home' }, directory: { roots: [{ id: 'home' }, { id: 'rt_shut', name: 'shut' }] }, roles: ROLES };
  const l = rules.limitsFor(st, 'dev_phone', 'member');
  assert.equal(rules.may(l, 'get'), true);
  assert.equal(rules.may(l, 'patch'), false);
  for (const name of ['rt_shut', 'shut', 'SHUT', 'who-knows']) assert.equal(rules.may(l, 'get', name), false, name);
  assert.equal(rules.limitsFor(st, 'dev_admin', 'admin'), null);
  assert.equal(rules.limitsFor({ ...st, roles: null }, 'dev_phone', 'member'), null, 'nothing saved: no limit');
  assert.ok(!rules.refusal(l, 'patch', 'shut').includes('shut'), 'a hidden root is not named');
  for (const bad of [{}, 'x', { user: { every: { get: 'yes' } } }, { user: { every: { get: true } } }]) {
    const b = rules.limitsFor({ ...st, roles: bad }, 'dev_phone', 'member');
    assert.equal(rules.may(b, 'get'), false, JSON.stringify(bad));
  }
});

test('nothing saved on the trunk: every signed-in branch does what it did', async () => {
  for (const roles of [undefined, null]) {
    await state(roles);
    for (const c of [['GET', '/api/session/ses_shut'], ['DELETE', '/api/session/ses_shut'], ['PATCH', '/api/roots/rt_shut/permissions'], ['PUT', '/api/provider']])
      assert.equal(await gate(...c), 200, c.join(' '));
  }
});

test('the gate: see, add, change, remove, by the root the call is about', async () => {
  await state(ROLES);
  const cases = [
    [200, 'GET', '/api/session/ses_here/messages'],
    [200, 'POST', '/api/session/ses_here/messages'],
    [200, 'POST', '/api/session/mine/messages'],
    [403, 'PATCH', '/api/session/ses_here'],
    [403, 'DELETE', '/api/session/ses_here'],
    [403, 'POST', '/api/session/ses_here/close'],
    [200, 'GET', '/api/session/ses_open/messages'],
    [403, 'GET', '/api/session/ses_shut/messages'],
    [403, 'GET', '/api/session/on-shut/messages'],
    [403, 'POST', '/api/session/ses_shut/messages'],
    [403, 'GET', '/api/session/ses_from/messages'],
    [403, 'GET', '/api/run-events?slug=on-shut'],
    [403, 'GET', '/api/notify?slug=on-shut&notice=1'],
    [200, 'GET', '/api/roots/open/artifacts'],
    [403, 'GET', '/api/roots/shut/artifacts'],
    [403, 'GET', '/api/roots/rt_shut/sessions'],
    [403, 'GET', '/api/roots/%72t_shut/sessions'],
    [403, 'PUT', '/api/roots/open/theme'],
    [200, 'PUT', '/api/roots/free/theme'],
    [200, 'DELETE', '/api/roots/rt_free/artifacts/a.html'],
    [403, 'DELETE', '/api/roots/open/artifacts/a.html'],
    [403, 'PATCH', '/api/roots/home/permissions'],
    [403, 'GET', '/api/artifact/copy.html'],
    [403, 'GET', '/api/artifact/x.html?root=rt_shut'],
    [200, 'GET', '/api/artifact/x.html'],
    [403, 'GET', '/api/file/abc?root=rt_shut'],
    [403, 'PUT', '/api/engines/claude'],
    [403, 'POST', '/api/something-new'],
    [200, 'POST', '/api/diag'],
  ];
  for (const [want, ...c] of cases) {
    assert.equal(await gate(...c), want, c.join(' '));
    assert.equal(await gate(...c, ADMIN), 200, `admin: ${c.join(' ')}`);
  }
  // the pinned session wins over the name in the route: it is asked too
  assert.equal(await gate('GET', '/api/session/mine/messages', PHONE, { headers: { 'x-session-pin': 'ses_shut' } }), 403);
  // an admin made a user a moment ago: its token still says admin
  assert.equal(await gate('DELETE', '/api/session/ses_here', token('dev_was', 'admin')), 403);
  const r = await deviceGate(req('PATCH', '/api/session/ses_open'));
  assert.deepEqual(await r.json(), { error: 'This branch may not change open (trunk permissions).', why: 'role', verb: 'patch' });
  // /layer draws every root on one page
  assert.equal((await pageGate(req('GET', '/layer'))).status, 403);
  assert.notEqual((await pageGate(req('GET', '/layer', ADMIN))).status, 403);
});

test('the lists leave out what the branch does not see; an admin gets them whole', async () => {
  await state(ROLES);
  const tree = await import('../app/api/tree/route.ts');
  const asks = await import('../app/api/asks/route.ts');
  const ids = async (route, tok) => (await (await route.GET(req('GET', '/api/x', tok))).json()).map((r) => r.id);
  assert.deepEqual(await ids(tree, PHONE), ['ses_here', 'ses_open']);
  assert.deepEqual(await ids(tree, ADMIN), S.map((s) => s.id));
  assert.deepEqual(await ids(asks, PHONE), ['msg_ses_here', 'msg_ses_open']);
  // a new session on a root named in the body
  const list = await import('../app/api/session/route.ts');
  const before = got.length;
  const r = await list.POST(req('POST', '/api/session', PHONE, { body: { name: 'x', root: 'shut' } }));
  assert.equal(r.status, 403);
  assert.ok(!got.slice(before).some((c) => c.startsWith('POST')), 'the brain was not asked');
});

test('a notification quotes a session: only to a branch that sees it', async () => {
  await state(ROLES);
  const sees = (did) => Promise.all(['ses_here', 'ses_shut'].map((s) => deviceSees(did, s)));
  assert.deepEqual(await sees('dev_phone'), [true, false]);
  assert.deepEqual(await sees('dev_admin'), [true, true]);
  assert.deepEqual(await sees(''), [true, false], 'an old subscription with no branch on it');
});

test('the brain is away: only what holds on every root', async () => {
  await state(ROLES);
  globalThis.__ozSessionRoots.known = null;
  up = false;
  assert.equal(await gate('GET', '/api/session/ses_here/messages'), 403);
  up = true;
  assert.equal(await gate('GET', '/api/session/ses_here/messages'), 200);
});
