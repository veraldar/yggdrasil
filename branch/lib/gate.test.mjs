// deviceGate's public-door rule (lib/gate.ts): the door's tree film
// /api/artifact/door-tree.html opens with NO device credential, in devices
// mode, for GET/HEAD on exactly that name — the owner's 11-28 hang (the door
// asks "why these names?" → the film, before any pairing exists to carry a
// token; the gate answered 401 and the film never came). Everything beside
// that name stays a stranger. Run: node --test lib/gate.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { NextRequest } = require('next/dist/server/web/spec-extension/request');
const { NextResponse } = require('next/dist/server/web/spec-extension/response');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    // gate.ts (and everything it pulls) imports 'next/server': the package's
    // exports map does not carry it for bare ESM — hand the CJS shim through
    if (spec === 'next/server') {
      return next(
        new URL('file://' + require.resolve('next/server.js', { paths: [process.cwd()] })),
        ctx
      );
    }
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(tmpdir(), 'gate-test-'));
process.env.BIFROST_DEVICES_FILE = path.join(home, 'devices.json');
process.env.BIFROST_OBS = 'off';
process.env.BIFROST_AUTH = 'devices'; // the mode under test (set before the imports use it)

const { deviceGate } = await import('@/lib/gate');

const req = (path, init = {}) => new NextRequest(`http://127.0.0.1:8095${path}`, init);
const pass = (r) => r.headers.get('x-middleware-next') === '1';

test('the door film passes with no credential (GET/HEAD, that name only)', async () => {
  for (const method of ['GET', 'HEAD']) {
    const r = await deviceGate(req('/api/artifact/door-tree.html', { method }));
    assert.ok(pass(r), `${method} without a token must pass`);
  }
  const q = await deviceGate(req('/api/artifact/door-tree.html?lang=fr&at=film'));
  assert.ok(pass(q), 'the query string changes nothing');
});

test('anything beside the film still needs a device', async () => {
  for (const path of [
    '/api/artifact/far-vision.html',
    '/api/artifact',
    '/api/artifact/door-tree.html.bak',
    '/api/artifact/door-tree.html/extra',
    '/api/session',
    '/api/ping',
  ]) {
    const r = await deviceGate(req(path));
    assert.ok(!pass(r), `${path} must stay behind the token`);
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'device token required');
  }
  // a write to the film itself is still a stranger
  const post = await deviceGate(req('/api/artifact/door-tree.html', { method: 'POST' }));
  assert.ok(!pass(post), 'POST must stay behind the token');
});

test('a request that carries no credential at all to another artifact answers 401 missing', async () => {
  const r = await deviceGate(req('/api/artifact/privacy-pitch.html'));
  assert.equal(r.status, 401);
  assert.equal((await r.json()).why, 'missing');
});

// 12-08 12:13 (owner's phone on MAIN): the chat showed nine frames of one html artifact that names
// 150 pictures — ~1,400 artifact reads in seconds. They drew from the device's ONE bucket, so the
// voice token, the speech, the transcript, the run events and the diag itself answered 429 for a
// minute: "voice connect failed: no voice token (429 — rate limited)". A file of an artifact (a
// document's own pictures, a frame) draws from its own bucket now.
// The clock stands still for the flood and the checks after it: the buckets refill 5 a second, so a
// loaded machine (the unit suite runs its files in parallel) gave the files' bucket a token back
// between the flood and its last read — a 200 for the 429 this test expects, 1 run in 5.
test("a document pulling its pictures never starves the device's other calls (voice token 429)", async (t) => {
  const { mintDevice } = await import('@/lib/devices');
  const { regionOfReq } = await import('@/lib/region');
  const dev = await mintDevice('phone', regionOfReq(req('/api/token')));
  const auth = { authorization: `Bearer ${dev.accessToken}` };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let refusedAt = 0;
  for (let i = 1; i <= 400 && !refusedAt; i++) {
    const r = await deviceGate(req(`/api/artifact/heavy-${i % 150}.jpg`, { headers: auth }));
    if (r.status === 429) refusedAt = i;
  }
  assert.ok(refusedAt > 250, `a flood of artifact reads still meets a limit (refused at ${refusedAt})`);
  for (const [method, p] of [
    ['POST', '/api/token'],
    ['POST', '/api/tts/stream'],
    ['GET', '/api/session/main/messages?limit=60'],
    ['GET', '/api/run-events'],
    ['GET', '/api/artifact'],
    ['POST', '/api/diag'],
  ]) {
    const r = await deviceGate(req(p, { method, headers: auth }));
    assert.ok(pass(r), `${method} ${p} must pass after an artifact flood (got ${r.status})`);
  }
  // the files' own bucket is still spent: the next picture waits, and says how long
  const more = await deviceGate(req('/api/artifact/heavy-1.jpg', { headers: auth }));
  assert.equal(more.status, 429);
  assert.ok(Number(more.headers.get('retry-after')) >= 1);
});

// R1227-1: in tailnet mode the gate let every request through, so any website open in a browser on the
// box or on a tailnet device could POST to /api/session/main/messages and MAIN read it as the owner.
// A write from another site's page is refused in EVERY mode; the app, a terminal and every read pass.
const HOST = 'omarchy.example.ts.net:8447';
const from = (method, headers, p = '/api/session/main/messages') =>
  deviceGate(req(p, { method, headers: { host: HOST, 'x-forwarded-host': HOST, ...headers } }));
const inMode = async (mode, run) => {
  const was = process.env.BIFROST_AUTH;
  process.env.BIFROST_AUTH = mode;
  try {
    await run();
  } finally {
    process.env.BIFROST_AUTH = was;
  }
};
const FOREIGN = [
  ['another site', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
  ['another port of this host', { origin: 'https://omarchy.example.ts.net:8443', 'sec-fetch-site': 'same-site' }],
  ['a sealed frame', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
  ['another site, no Sec-Fetch-*', { origin: 'http://evil.example' }],
  ['another port, no Sec-Fetch-*', { origin: 'https://omarchy.example.ts.net:8443' }],
  ['a sealed frame, no Sec-Fetch-*', { origin: 'null' }],
  ['a broken Origin', { origin: 'evil' }],
  ['no Origin, cross-site by the browser', { 'sec-fetch-site': 'cross-site' }],
];

test('a write from another site is refused, in every mode', async () => {
  for (const mode of ['tailnet', 'devices', 'trunk'])
    await inMode(mode, async () => {
      for (const [name, headers] of FOREIGN)
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          const r = await from(method, headers);
          assert.equal(r.status, 403, `${mode}: ${method} from ${name}`);
          assert.equal((await r.json()).why, 'origin');
        }
      // an upload piece runs this gate by itself (the middleware skips it): the same answer
      assert.equal((await from('PUT', FOREIGN[0][1], '/api/file/upload/u1?offset=0')).status, 403);
    });
});

test('tailnet: the app itself, a terminal and any read still pass', async () => {
  await inMode('tailnet', async () => {
    for (const [name, headers] of [
      ['the app', { origin: `https://${HOST}`, 'sec-fetch-site': 'same-origin' }],
      ['the app, no Sec-Fetch-*', { origin: `https://${HOST}` }],
      ['the app behind a proxy that rewrites Host', { origin: `https://${HOST}`, host: '127.0.0.1:8101' }],
      ['the app at a name typed in capitals', { origin: 'http://box.lan', host: 'BOX.lan', 'x-forwarded-host': '' }],
      ['the user, no page', { 'sec-fetch-site': 'none' }],
      ['a terminal', {}],
    ])
      assert.ok(pass(await from('POST', headers)), `POST from ${name} must pass`);
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      for (const [name, headers] of FOREIGN)
        assert.ok(pass(await from(method, headers)), `${method} from ${name} must pass`);
  });
});

test('devices: a write from the app itself still needs its token', async () => {
  const r = await from('POST', { origin: `https://${HOST}`, 'sec-fetch-site': 'same-origin' });
  assert.equal(r.status, 401);
});
