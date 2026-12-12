// A hub configured before the bifrost-net -> trunk rename (1d705a42) keeps minting link tokens and
// handing out its WireGuard key: the live app-public.env still says BIFROST_NET_BIN=<release>/bin/bifrost-net
// and BIFROST_WG_PUB_FILE, while the release now ships <release>/bin/trunk (12-03: refills answered
// "503 trunk rootlink mint failed: spawn trunk ENOENT" and both joined roots stayed unlinked).
// Run: node --test lib/roots-legacy-env.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(tmpdir(), 'roots-legacy-env-test-'));
const stateDir = path.join(home, 'state');
const relBin = path.join(home, 'release', 'bin'); // the release folder as hub-units.sh lays it out
mkdirSync(stateDir, { recursive: true });
mkdirSync(relBin, { recursive: true });

// `trunk rootlink mint` stub, plain sh (the mint child gets only PATH): one token per spawn, tagged
const stub = (tag) => `#!/bin/sh\nprintf '%s.%s\\n' '${tag}' "$$"\n`;
writeFileSync(path.join(relBin, 'trunk'), stub('renamed'), { mode: 0o755 });
// note: no relBin/bifrost-net — the rename removed it from every release
const pinned = path.join(home, 'pinned-trunk');
writeFileSync(pinned, stub('pinned'), { mode: 0o755 });

const secretFile = path.join(stateDir, 'rl-secret');
writeFileSync(secretFile, 'test-rootlink-secret\n', { mode: 0o600 });
const wgPubHub = path.join(stateDir, 'wg-hub.key.pub');
const HUB_WG = Buffer.alloc(32, 0xaa).toString('base64');
writeFileSync(wgPubHub, HUB_WG + '\n', { mode: 0o600 });

process.env.BIFROST_DEVICES_FILE = path.join(stateDir, 'devices.json');
process.env.BIFROST_ROOTS_FILE = path.join(stateDir, 'roots.json');
process.env.BIFROST_ROOTLINK_SECRET_FILE = secretFile;
process.env.BIFROST_AUTH = 'devices';
process.env.YGG_ROOT_NAME = 'home';
process.env.OPENCODE_URL = 'http://127.0.0.1:1'; // unreachable -> falls back to YGG_ROOT_NAME
// the live (pre-rename) config, word for word in shape
delete process.env.TRUNK_BIN;
delete process.env.TRUNK_WG_PUB_FILE;
process.env.BIFROST_NET_BIN = path.join(relBin, 'bifrost-net');
process.env.BIFROST_WG_PUB_FILE = wgPubHub;
process.env.PATH = '/usr/bin:/bin'; // no `trunk` on PATH, as for the hub-app unit

const devices = await import('./devices.ts');
const roots = await import('./roots.ts');

const { code } = await devices.mintPairCode('phone');
const paired = await devices.claimPairCode(code, 'phone', 'loopback');
assert.equal(paired.ok, true);
const devId = paired.id;

test('pre-rename BIFROST_NET_BIN: mints with the renamed trunk beside it, not `trunk` on PATH', async () => {
  const toks = await roots.mintLinkTokens('omarchy-lab', devId, 3);
  assert.equal(toks.length, 3);
  for (const t of toks) assert.match(t, /^renamed\.\d+$/);
});

test('TRUNK_BIN, when set, wins over the legacy name', async () => {
  process.env.TRUNK_BIN = pinned;
  try {
    const toks = await roots.mintLinkTokens('omarchy-lab', devId, 1);
    assert.match(toks[0], /^pinned\.\d+$/);
  } finally {
    delete process.env.TRUNK_BIN;
  }
});

test('pre-rename BIFROST_WG_PUB_FILE: an approved join still carries the hub node key', async () => {
  const wgPub = Buffer.alloc(32, 0x11).toString('base64');
  const j = roots.createJoin({ name: 'debian-box', os: 'linux', host: 'debian-box', wgPub }, '10.0.0.5');
  assert.ok(j);
  const ok = await roots.approveJoin(j.req, devId);
  assert.equal(ok.http, 200);
  const got = await roots.pollJoin(j.req, j.secret);
  assert.equal(got.http, 200);
  assert.equal(got.body.wg?.public_key, HUB_WG);
});
