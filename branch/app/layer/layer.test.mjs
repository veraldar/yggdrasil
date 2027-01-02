// The app's door to the Omarchy layer (app/layer): the pass-through against a small fake
// service, and who the gate (lib/gate.ts) lets to it in tailnet, devices and trunk mode.
// Run (from branch/): node --test app/layer/layer.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// the app's alias, its extension-less imports and next/server for plain-node ESM
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/'))
      return next(new URL(`../../lib/${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (spec.endsWith('/pass')) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'layer-door-'));
const STATE = path.join(home, 'trunk-state.json');
process.env.BIFROST_TRUNK_STATE = STATE;
process.env.BIFROST_DEVICES_FILE = path.join(home, 'devices.json');
process.env.BIFROST_OBS = 'off';
process.env.BIFROST_PEER_STAMP = 'server.mjs';

// ─── the fake layer service ──────────────────────────────────────────────────────────────────────
const seen = [];
let how = (req, res) => send(res, 200, 'text/html; charset=utf-8', `<p>page ${req.url}</p>`);
// every page of the layer says whose it is; this fake's is the app's own default brain
const OWN = { 'ygg-layer-brain': 'http://127.0.0.1:4096' };
const send = (res, status, type, body, extra = {}) => {
  res.writeHead(status, { 'content-type': type, ...OWN, ...extra });
  res.end(body);
};
const fake = createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, headers: req.headers });
  how(req, res);
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${fake.address().port}`;
process.env.YGG_LAYER_URL = URL_;
after(() => {
  fake.closeAllConnections();
  fake.close();
  rmSync(home, { recursive: true, force: true });
});

const { NextRequest } = await import('next/server');
const { pass, MAX_BYTES } = await import('./pass.ts');
const views = await import('./[[...view]]/route.ts');
const gate = await import('../../lib/gate.ts');
const devices = await import('../../lib/devices.ts');
const ta = await import('../../lib/trunk-auth.ts');

const visit = (view) =>
  views.GET(
    new Request('http://app/layer?token=secret', { headers: { cookie: 'bifrost_device=x' } }),
    {
      params: Promise.resolve({ view }),
    }
  );
const GONE = 'The layer is not running on this computer';

test('the four views reach their own path, GET, carrying nothing of the visitor', async () => {
  seen.length = 0;
  how = (req, res) =>
    send(res, 200, 'text/html', req.url, { 'set-cookie': 'a=b', 'x-theirs': '1' });
  for (const [view, to] of [
    [undefined, '/layer'],
    [['network'], '/layer/network'],
    [['tokens'], '/layer/tokens'],
    [['trunk'], '/layer/trunk'],
  ]) {
    const r = await visit(view);
    assert.equal(r.status, 200, to);
    assert.equal(await r.text(), to);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(r.headers.get('x-theirs'), null);
  }
  assert.deepEqual(
    seen.map((s) => s.url),
    ['/layer', '/layer/network', '/layer/tokens', '/layer/trunk']
  );
  for (const s of seen) {
    assert.equal(s.method, 'GET');
    for (const h of ['cookie', 'authorization', 'x-bifrost-peer', 'x-forwarded-for', 'referer'])
      assert.equal(s.headers[h], undefined, h);
  }
});

test('any other path under /layer is 404 and never asked for', async () => {
  seen.length = 0;
  for (const view of [['v1.json'], ['health'], ['network', 'x'], ['..'], ['network?x'], ['']])
    assert.equal((await visit(view)).status, 404, view.join('/'));
  assert.equal(seen.length, 0);
});

test('the headers: own scripts only, no frame, nothing outside, never stored', async () => {
  how = (req, res) => send(res, 200, 'text/html', 'x', { 'cache-control': 'max-age=999' });
  const h = (await visit()).headers;
  const csp = h.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'none';/); // it named no hash
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /https?:/);
  assert.equal(h.get('x-frame-options'), 'DENY');
  assert.equal(h.get('cache-control'), 'no-store');
  assert.equal(h.get('x-content-type-options'), 'nosniff');
});

test('a service that names its script hashes gets those only; anything else it says is dropped', async () => {
  const hash = `'sha256-${Buffer.alloc(32, 1).toString('base64')}'`;
  const style = `'sha256-${Buffer.alloc(32, 2).toString('base64')}'`;
  how = (req, res) =>
    send(res, 200, 'text/html', 'x', {
      'content-security-policy': `default-src *; style-src ${style}; script-src ${hash} https://x.example`,
    });
  const csp = (await visit()).headers.get('content-security-policy');
  assert.ok(csp.includes(`script-src ${hash};`), csp);
  assert.ok(
    !csp.includes(style) && !csp.includes('x.example') && !csp.includes('default-src *'),
    csp
  );
});

test('an answer that is not a whole 200 of the right kind is "not running"; a redirect is not followed', async () => {
  const cases = {
    redirect: (req, res) => send(res, 302, 'text/html', '', { location: `${URL_}/elsewhere` }),
    error: (req, res) => send(res, 500, 'text/html', 'boom'),
    'wrong kind': (req, res) => send(res, 200, 'application/json', '{}'),
    'too big': (req, res) => send(res, 200, 'text/html', 'x'.repeat(MAX_BYTES + 1)),
    'cut off': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': '100' });
      res.write('half');
      setTimeout(() => res.destroy(), 20);
    },
  };
  for (const [name, answer] of Object.entries(cases)) {
    seen.length = 0;
    how = answer;
    const r = await visit();
    assert.equal(r.status, 503, name);
    assert.match(await r.text(), new RegExp(GONE), name);
    assert.equal(seen.length, 1, name);
  }
  how = (req, res) => send(res, 200, 'text/html', 'x'.repeat(MAX_BYTES));
  assert.equal((await visit()).status, 200, 'exactly the limit passes');
});

test('a service that hangs is given up on after 3 s', async () => {
  how = () => {};
  const t0 = Date.now();
  assert.equal((await visit()).status, 503);
  const ms = Date.now() - t0;
  assert.ok(ms >= 2_900 && ms < 4_500, `${ms} ms`);
  fake.closeAllConnections();
});

test('no service at all: 503 at once, a plain page', async () => {
  process.env.YGG_LAYER_URL = 'http://127.0.0.1:1';
  const t0 = Date.now();
  const page = await pass('/layer');
  assert.ok(Date.now() - t0 < 1_000);
  assert.equal(page.status, 503);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(await page.text(), new RegExp(GONE));
  process.env.YGG_LAYER_URL = URL_;
});

// ─── the gate ────────────────────────────────────────────────────────────────────────────────────
const PHONE = '203.0.113.9';
const ELSEWHERE = '198.51.100.7';
const RGN = 'net:203.0.0.0/16';
const req = (url, { peer = PHONE, cookie } = {}) => {
  const headers = new Headers({ 'x-bifrost-peer': peer });
  if (cookie) headers.set('cookie', `bifrost_device=${cookie}`);
  return new NextRequest(`http://localhost:8250${url}`, { headers });
};
const what = (r) => ({
  status: r.status,
  next: r.headers.get('x-middleware-next'),
  rewrite: r.headers.get('x-middleware-rewrite'),
  location: r.headers.get('location'),
});
const through = (r) => r.headers.get('x-middleware-next') === '1';
const PAGES = ['/layer', '/layer/network', '/layer/tokens', '/layer/trunk'];

test('tailnet: everyone on the tailnet is let through, as for every page', async () => {
  process.env.BIFROST_AUTH = 'tailnet';
  for (const p of PAGES) assert.ok(through(await gate.pageGate(req(p))), p);
});

test('devices: an unpaired visitor gets exactly what other pages give; a paired one gets through', async () => {
  process.env.BIFROST_AUTH = 'devices';
  const other = what(await gate.pageGate(req('/settings')));
  assert.match(other.rewrite, /\/pair\?unpaired=1$/);
  for (const p of PAGES) {
    for (const cookie of [undefined, 'bfnd-' + 'x'.repeat(40)])
      assert.deepEqual(what(await gate.pageGate(req(p, { cookie }))), other, p);
  }
  const cookie = (await devices.mintDevice('phone', RGN)).accessToken;
  for (const p of PAGES) assert.ok(through(await gate.pageGate(req(p, { cookie }))), p);

  // a token that only needs a refresh opens the app's shell, but not a page with the data in it
  const roamed = { cookie, peer: ELSEWHERE };
  assert.ok(through(await gate.pageGate(req('/settings', roamed))));
  for (const p of PAGES) assert.deepEqual(what(await gate.pageGate(req(p, roamed))), other, p);
  // a page that only starts with the same letters is not one of them
  assert.ok(through(await gate.pageGate(req('/layers', roamed))));
});

test('trunk: unpaired → /login as every page; a token to refresh → /login and back', async () => {
  process.env.BIFROST_AUTH = 'trunk';
  const key = ta.secretKeyFromSeed(Buffer.alloc(32, 9));
  const raw = ta.rawPublic(key);
  const ISS = 'https://trunk.invalid';
  writeFileSync(
    STATE,
    JSON.stringify({
      version: 1,
      trunk: { url: ISS, issuers: [ISS] },
      keys: [
        { kid: ta.kidOf(raw), alg: 'ed25519', public: raw.toString('base64url'), retired_at: null },
      ],
      kill_epoch: 0,
      deny: [],
    })
  );
  await new Promise((r) => setTimeout(r, ta.STATE_CHECK_MS + 20));

  const other = what(await gate.pageGate(req('/settings')));
  assert.equal(other.status, 302);
  assert.equal(new URL(other.location).pathname + new URL(other.location).search, '/login');
  for (const p of PAGES) assert.deepEqual(what(await gate.pageGate(req(p))), other, p);

  const good = ta.mintToken(key, { did: 'dev_phone', rgn: RGN });
  for (const p of PAGES) assert.ok(through(await gate.pageGate(req(p, { cookie: good }))), p);

  const old = ta.mintToken(key, { did: 'dev_phone', rgn: RGN }, { now: Date.now() - 16 * 60_000 });
  assert.ok(through(await gate.pageGate(req('/settings', { cookie: old }))));
  for (const p of PAGES) {
    const r = await gate.pageGate(req(p, { cookie: old }));
    assert.equal(r.status, 302, p);
    const to = new URL(r.headers.get('location'));
    assert.equal(to.pathname, '/login');
    assert.equal(to.searchParams.get('next'), p);
  }
});

// the snapshot holds the texts of the questions: no address of the app may give it
test('there is no /api/layer: it answers like any unknown address, and /v1.json is never passed', async () => {
  assert.ok(!existsSync(new URL('../api/layer', import.meta.url)));
  const answered = async (r) => ({ ...what(r), body: await r.text() });
  for (const mode of ['tailnet', 'devices', 'trunk']) {
    process.env.BIFROST_AUTH = mode;
    assert.deepEqual(
      await answered(await gate.deviceGate(req('/api/layer'))),
      await answered(await gate.deviceGate(req('/api/no-such-address'))),
      mode
    );
  }
  seen.length = 0;
  how = (req, res) => send(res, 200, 'application/json', '{"secret":1}');
  assert.equal((await visit(['v1.json'])).status, 404);
  assert.equal(seen.length, 0);
  // and a snapshot answered where a page is asked for does not get through either
  const r = await visit();
  assert.equal(r.status, 503);
  assert.doesNotMatch(await r.text(), /secret/);
});

test('a page of another root on this computer is not passed on', async () => {
  const was = process.env.OPENCODE_URL;
  const page = (whose) => (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', ...(whose && { 'ygg-layer-brain': whose }) });
    res.end('its roots');
  };
  const ask = async (own, whose) => {
    if (own) process.env.OPENCODE_URL = own;
    else delete process.env.OPENCODE_URL;
    how = page(whose);
    const r = await visit(undefined);
    const text = await r.text();
    return r.status === 200 ? text : text.includes(GONE) && !text.includes('its roots') && 'gone';
  };
  try {
    const mine = 'http://127.0.0.1:4100';
    assert.equal(await ask(mine, mine), 'its roots');
    assert.equal(
      await ask('http://localhost:4100/', mine),
      'its roots',
      'the same, written another way'
    );
    assert.equal(await ask('', 'http://127.0.0.1:4096'), 'its roots', 'the default brain');
    assert.equal(await ask('http://127.0.0.1:4196', mine), 'gone', 'a second root');
    assert.equal(await ask('', mine), 'gone');
    assert.equal(await ask(mine, ''), 'gone', 'a page that does not say whose');
    assert.equal(await ask('', ''), 'gone');
    assert.equal(await ask(mine, 'unknown'), 'gone', 'a layer that has not found its root');
  } finally {
    if (was === undefined) delete process.env.OPENCODE_URL;
    else process.env.OPENCODE_URL = was;
  }
});
