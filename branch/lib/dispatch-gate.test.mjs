// POST /api/dispatch (re-arm the voice agent into the room the phone is ALREADY in) must
// work on the public door — BIFROST_AUTH=devices, ap.veraldar.org — for a paired device,
// exactly like /api/token beside it. Regression (phone diag 2026-11-30 06:46Z, MAIN): the
// phone came back from 15 min in the background, the LiveKit SDK rejoined with its old
// token into a FRESH server room (RM_YwtnX6LS479A, no dispatch: the old room had closed on
// its departure timeout), the app's re-arm called /api/dispatch — and the route's own gate,
// written when only the tailnet carried voice, threw "THIS API ROUTE IS INSECURE" on every
// mode but tailnet: a 500, no CreateDispatch reached LiveKit, and hands-free then
// tap-to-send both ended in "voice agent missing from the room — is lk-agent running?"
// while hub-voice-agent was healthy the whole time.
// Run: node --test lib/dispatch-gate.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const require = createRequire(path.join(process.cwd(), 'package.json'));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    // the route imports 'next/server': not in the package's exports map for bare ESM
    if (spec === 'next/server') {
      return next(
        new URL('file://' + require.resolve('next/server.js', { paths: [process.cwd()] })),
        ctx
      );
    }
    return next(spec, ctx);
  },
});

// a stand-in LiveKit server API: records every CreateDispatch it is asked for
const dispatched = [];
const lk = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url?.endsWith('/livekit.AgentDispatchService/CreateDispatch')) {
      const b = JSON.parse(body || '{}');
      dispatched.push({ room: b.room, agentName: b.agentName ?? b.agent_name });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({ id: `AD_test${dispatched.length}`, room: b.room, agentName: b.agentName })
      );
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"code":"not_found","msg":"no such method"}');
  });
});
await new Promise((r) => lk.listen(0, '127.0.0.1', r));
after(() => lk.close());

const home = mkdtempSync(path.join(tmpdir(), 'dispatch-gate-test-'));
process.env.BIFROST_DEVICES_FILE = path.join(home, 'devices.json');
process.env.BIFROST_OBS = 'off';
process.env.BIFROST_AUTH = 'devices'; // the public door: the mode under test
process.env.BIFROST_PEER_STAMP = 'server.mjs'; // region comes from x-bifrost-peer, as behind server.mjs
process.env.LIVEKIT_API_KEY = 'devkey';
process.env.LIVEKIT_API_SECRET = 'secret-secret-secret-secret-secret-0123';
process.env.LIVEKIT_URL = 'wss://lk.example.invalid';
process.env.LIVEKIT_API_URL = `http://127.0.0.1:${lk.address().port}`;
process.env.AGENT_NAME = 'bifrost-hub';

const devices = await import('./devices.ts');
const { regionOf } = await import('./region.ts');
const { POST } = await import(new URL('../app/api/dispatch/route.ts', import.meta.url).href);

const PEER = '192.168.50.7';
const ROOM = 'ses_d22c5891bc9d45e8b961bdb58dd25734';
let phone; // a paired phone's credentials

before(async () => {
  const { code } = await devices.mintPairCode('phone');
  const claimed = await devices.claimPairCode(code, 'phone', regionOf(PEER));
  assert.equal(claimed.ok, true, 'pairing the test phone');
  phone = claimed;
});

const dispatch = (headers = {}, room = ROOM) =>
  POST(
    new Request('http://127.0.0.1:4502/api/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bifrost-peer': PEER, ...headers },
      body: JSON.stringify({ room }),
    })
  );

test('devices mode: a paired phone (bearer) re-arms the agent into its room', async () => {
  dispatched.length = 0;
  const r = await dispatch({ Authorization: `Bearer ${phone.accessToken}` });
  assert.equal(r.status, 200, `re-arm must not fail: ${r.status} ${await r.clone().text()}`);
  assert.deepEqual(await r.json(), { ok: true });
  assert.deepEqual(
    dispatched,
    [{ room: ROOM, agentName: 'bifrost-hub' }],
    'LiveKit got the dispatch'
  );
});

test('devices mode: a paired phone (its bifrost_device cookie, as the PWA sends it) re-arms too', async () => {
  dispatched.length = 0;
  const r = await dispatch({ Cookie: `bifrost_device=${encodeURIComponent(phone.accessToken)}` });
  assert.equal(r.status, 200);
  assert.equal(dispatched.length, 1);
});

test('devices mode: no device (the box console, the admin token) gets a JSON 503 — never a throw, no dispatch', async () => {
  dispatched.length = 0;
  const r = await dispatch();
  assert.equal(r.status, 503);
  const body = await r.json();
  assert.equal(body.error, 'voice-unavailable');
  assert.match(body.why, /paired/);
  assert.equal(dispatched.length, 0);
});

test('devices mode: a revoked phone gets no dispatch', async () => {
  const { code } = await devices.mintPairCode('old phone');
  const old = await devices.claimPairCode(code, 'old phone', regionOf(PEER));
  assert.equal(old.ok, true);
  assert.equal(await devices.revokeDevice(old.id), true);
  dispatched.length = 0;
  const r = await dispatch({ Authorization: `Bearer ${old.accessToken}` });
  assert.equal(r.status, 503);
  assert.equal(dispatched.length, 0);
});

test('tailnet mode is unchanged: the tailnet is the gate, no device needed', async () => {
  process.env.BIFROST_AUTH = 'tailnet';
  try {
    dispatched.length = 0;
    const r = await dispatch();
    assert.equal(r.status, 200);
    assert.deepEqual(dispatched, [{ room: ROOM, agentName: 'bifrost-hub' }]);
  } finally {
    process.env.BIFROST_AUTH = 'devices';
  }
});

test('no auth mode in production: a JSON 503 naming the mode, not a 500 throw', async () => {
  delete process.env.BIFROST_AUTH;
  try {
    dispatched.length = 0;
    const r = await dispatch({ Authorization: `Bearer ${phone.accessToken}` });
    assert.equal(r.status, 503);
    assert.match((await r.json()).why, /BIFROST_AUTH/);
    assert.equal(dispatched.length, 0);
  } finally {
    process.env.BIFROST_AUTH = 'devices';
  }
});
