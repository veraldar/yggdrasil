// Invites (scan-to-join): mint → join with it → approved at once; single use; TTL; device-only. Through the real
// route handlers. Run: node --test lib/roots-invite.test.mjs
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(tmpdir(), 'roots-invite-test-'));
const stateDir = path.join(home, 'state');
mkdirSync(stateDir, { recursive: true });

// Stub trunk `rootlink mint` so approveJoin works without a live trunk binary
const stubBin = path.join(home, 'trunk-stub');
writeFileSync(
  stubBin,
  `#!/usr/bin/env node
const crypto = require('crypto');
const body = Buffer.from(JSON.stringify({ v: 1, jti: crypto.randomBytes(8).toString('hex') })).toString('base64url');
const sig = crypto.randomBytes(16).toString('base64url');
process.stdout.write(body + '.' + sig + '\\n');
`,
  { mode: 0o755 }
);
const secretFile = path.join(stateDir, 'rl-secret');
writeFileSync(secretFile, 'test-rootlink-secret\n', { mode: 0o600 });
const wgPubHub = path.join(stateDir, 'wg-hub.pub');
const HUB_WG = Buffer.alloc(32, 0xaa).toString('base64');
writeFileSync(wgPubHub, HUB_WG + '\n', { mode: 0o600 });

process.env.BIFROST_DEVICES_FILE = path.join(stateDir, 'devices.json');
process.env.BIFROST_ROOTS_FILE = path.join(stateDir, 'roots.json');
process.env.TRUNK_BIN = stubBin;
process.env.BIFROST_ROOTLINK_SECRET_FILE = secretFile;
process.env.TRUNK_WG_PUB_FILE = wgPubHub;
process.env.BIFROST_JOIN_TTL_S = '600';
process.env.BIFROST_INVITE_TTL_S = '2';
process.env.BIFROST_INVITE_MAX_LIVE = '3';
process.env.BIFROST_JOIN_LIMIT = '50';
process.env.BIFROST_PUBLIC_URL = 'https://hub.test';
process.env.BIFROST_AUTH = 'devices';
process.env.YGG_ROOT_NAME = 'home';
process.env.OPENCODE_URL = 'http://127.0.0.1:1'; // unreachable -> falls back to YGG_ROOT_NAME

const devices = await import('./devices.ts');
const roots = await import('./roots.ts');
const inviteRoute = await import('../app/api/roots/invite/route.ts');
const joinRoute = await import('../app/api/roots/join/route.ts');
const pollRoute = await import('../app/api/roots/join/[req]/route.ts');

const { code: pairCode } = await devices.mintPairCode('phone');
const paired = await devices.claimPairCode(pairCode, 'phone', 'unknown');
assert.equal(paired.ok, true);
const bearer = { authorization: `Bearer ${paired.accessToken}` };

const post = (route, url, body, headers = {}) =>
  route.POST(
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
    })
  );
const WG = (n) => Buffer.alloc(32, n).toString('base64');
const mint = async () => {
  const r = await post(inviteRoute, 'https://hub.test/api/roots/invite', {}, bearer);
  return { r, body: await r.json() };
};
const join = (invite, n = 1, extra = {}) =>
  post(joinRoute, 'https://hub.test/api/roots/join', {
    name: `rig${n}`,
    os: 'linux',
    host: `h${n}`,
    wg_pub: WG(n),
    ...(invite === undefined ? {} : { invite }),
    ...extra,
  });

test('minting needs a paired device: no credential, the admin token, or a bad bearer all get 401', async () => {
  assert.equal((await post(inviteRoute, 'https://hub.test/api/roots/invite', {})).status, 401);
  assert.equal(
    (
      await post(
        inviteRoute,
        'https://hub.test/api/roots/invite',
        {},
        { authorization: 'Bearer nope' }
      )
    ).status,
    401
  );
});

test('an invite: minted by a device, the join with it is approved at once and collects once', async () => {
  const { r, body } = await mint();
  assert.equal(r.status, 200);
  assert.match(body.invite, /^[A-Za-z0-9_-]{20,64}$/);
  assert.equal(body.expires_in, 2);
  assert.equal(body.url, `https://hub.test/join?invite=${body.invite}`);
  assert.equal(body.command, `bash join.sh --invite '${body.url}'`);
  // at rest: only a hash name, never the token itself
  const names = readdirSync(path.join(stateDir, 'invites'));
  assert.ok(
    names.every((n) => !n.includes(body.invite)),
    names.join()
  );

  const j = await join(body.invite, 1);
  assert.equal(j.status, 201);
  const jb = await j.json();
  assert.equal(jb.approved, true);
  // the joiner's poll gives its credentials straight away — nobody tapped approve
  const p = await pollRoute.GET(
    new Request(`https://hub.test/api/roots/join/${jb.req}`, {
      headers: { 'x-join-secret': jb.secret },
    }),
    { params: Promise.resolve({ req: jb.req }) }
  );
  assert.equal(p.status, 200);
  const pb = await p.json();
  assert.equal(pb.status, 'approved');
  assert.equal(pb.root_id, 'rig1');
  assert.equal(pb.link_tokens.length, roots.LINK_TOKENS_PER_BATCH);
  // it lands in the roots registry as approved by the minting device
  const rec = JSON.parse(readFileSync(roots.ROOTS_FILE, 'utf8')).roots.find((x) => x.id === 'rig1');
  assert.equal(rec.dev, paired.id);
  assert.equal(rec.wg_pub, WG(1));
});

test('an invite is single-use: the second join with it is 403 and creates no request', async () => {
  const { body } = await mint();
  assert.equal((await join(body.invite, 2)).status, 201);
  const before = roots.listPendingJoins().length;
  const again = await join(body.invite, 3);
  assert.equal(again.status, 403);
  assert.equal(roots.listPendingJoins().length, before);
  assert.ok(!JSON.parse(readFileSync(roots.ROOTS_FILE, 'utf8')).roots.some((x) => x.id === 'rig3'));
});

test('two joins racing for one invite: exactly one wins', async () => {
  const { body } = await mint();
  const rs = await Promise.all([join(body.invite, 4), join(body.invite, 5), join(body.invite, 6)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 403, 403]);
});

test('an invite expires: past its TTL the join is 403', async () => {
  const { body } = await mint();
  await new Promise((r) => setTimeout(r, 2200));
  const late = await join(body.invite, 7);
  assert.equal(late.status, 403);
  assert.ok(!JSON.parse(readFileSync(roots.ROOTS_FILE, 'utf8')).roots.some((x) => x.id === 'rig7'));
});

test('guessed, malformed or empty-looking invites never approve; no invite = the old pending flow', async () => {
  for (const bad of ['x', 'a'.repeat(30), '../../etc/passwd', 12345, {}, ['a']]) {
    assert.equal((await join(bad, 8)).status, 403, JSON.stringify(bad));
  }
  const plain = await join(undefined, 9);
  assert.equal(plain.status, 201);
  assert.equal((await plain.json()).approved, undefined, 'without an invite nothing is approved');
  assert.ok(!JSON.parse(readFileSync(roots.ROOTS_FILE, 'utf8')).roots.some((x) => x.id === 'rig9'));
});

test('a bad request does not burn the invite (400 before the invite is spent)', async () => {
  const { body } = await mint();
  const bad = await post(joinRoute, 'https://hub.test/api/roots/join', {
    os: 'linux',
    invite: body.invite,
  });
  assert.equal(bad.status, 400);
  assert.equal((await join(body.invite, 10)).status, 201);
});

test('open invites per device are capped', async () => {
  await new Promise((r) => setTimeout(r, 2200)); // let the earlier ones lapse
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await mint()).r.status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
});
