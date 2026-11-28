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
