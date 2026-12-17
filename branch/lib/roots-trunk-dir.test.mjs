// Behind a v1 trunk the roots list is the trunk's directory, not the hub's v0 roots.json (lib/roots.ts
// trunkDirectory, listRoots, rootsOverview). Run: node --test lib/roots-trunk-dir.test.mjs
//
// 2026-12-15: ap.veraldar.org switched to the v1 trunk; the hub's roots.json (v0's, kept for the way
// back) still names debian-box, which the import left out, and the roots page showed it "off". The
// v1 roots' ids are rt_… and two may share a name (thor-2 is named "thor").
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/'))
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const home = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'roots-trunk-dir-'));
const stateDir = path.join(home, 'state');
mkdirSync(stateDir, { recursive: true });
const ROOTS = path.join(stateDir, 'roots.json');
const STATE = path.join(stateDir, 'trunk-state.json'); // beside roots.json, as on the hub
const rec = (id, name) => ({
  id,
  name,
  os: 'linux',
  host: id,
  joined_at: '2026-11-20T00:00:00Z',
  dev: 'd1',
  secretHash: 'x',
  delivered_at: null,
});
writeFileSync(
  ROOTS,
  JSON.stringify({
    version: 1,
    roots: [
      rec('mac-studio', 'mac-studio'),
      rec('debian-box', 'debian-box'),
      rec('thor-2', 'thor'),
    ],
  })
);

// the hub brain's GET /root: the roots it learned from the WireGuard node (the directory's ids)
const brain = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      name: 'omarchy',
      hardware: { os: 'linux' },
      roots: [
        { name: 'mac-studio', reachable: true, os: 'macos' },
        { name: 'thor-2', reachable: true, os: 'macos' },
        { name: 'rt_mNHY_KilD2NGfq0F', reachable: true, os: 'linux' },
      ],
    })
  );
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
after(() => {
  brain.close();
  rmSync(home, { recursive: true, force: true });
});

delete process.env.BIFROST_TRUNK_STATE; // the hub's tailnet app has none: the file beside roots.json
process.env.BIFROST_ROOTS_FILE = ROOTS;
process.env.BIFROST_DEVICES_FILE = path.join(stateDir, 'devices.json');
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
const roots = await import('./roots.ts');

const dirRoot = (id, name) => ({
  id,
  name,
  wg_pub: '',
  wg_addr: '',
  dtls_fp: '',
  has_app: false,
  has_voice: false,
  online: true,
  peer_token_sha256: '',
});
const writeState = (dirRoots) =>
  writeFileSync(
    STATE,
    JSON.stringify({
      version: 1,
      keys: [],
      kill_epoch: 0,
      deny: [],
      link: { state: 'up' },
      directory: dirRoots && { seq: 3, issued_at: 1, sig: 'x', roots: dirRoots },
    })
  );

test('no trunk state (a v0 hub, a devices door): roots.json as it is', async () => {
  rmSync(STATE, { force: true });
  assert.equal(roots.trunkDirectory(), null);
  assert.deepEqual(
    (await roots.listRoots()).map((r) => r.id),
    ['mac-studio', 'debian-box', 'thor-2']
  );
  const o = await roots.rootsOverview();
  assert.ok(o.roots.some((r) => r.id === 'debian-box'));
});

test('a trunk state with no directory yet: roots.json as it is', async () => {
  writeState(null);
  assert.equal(roots.trunkDirectory(), null);
  assert.ok((await roots.listRoots()).some((r) => r.id === 'debian-box'));
});

test('an empty directory (a fresh or seeded trunk state): roots.json as it is', async () => {
  writeState([]);
  assert.equal(roots.trunkDirectory(), null);
  assert.ok((await roots.listRoots()).some((r) => r.id === 'debian-box'));
});

test("behind a v1 trunk: only the directory's roots, by the trunk's name, matched by id", async () => {
  writeState([
    dirRoot('omarchy', 'omarchy'),
    dirRoot('mac-studio', 'mac-studio'),
    dirRoot('thor-2', 'thor'),
    dirRoot('rt_mNHY_KilD2NGfq0F', 'thor'),
  ]);
  assert.deepEqual(
    (await roots.listRoots()).map((r) => [r.id, r.name]),
    [
      ['mac-studio', 'mac-studio'],
      ['thor-2', 'thor'],
    ]
  );
  const o = await roots.rootsOverview();
  assert.deepEqual(
    o.roots.map((r) => [r.id, r.name, r.reachable]),
    [
      ['mac-studio', 'mac-studio', true],
      ['thor-2', 'thor', true],
      ['rt_mNHY_KilD2NGfq0F', 'thor', true],
    ]
  );
  // BIFROST_TRUNK_STATE wins over the file beside roots.json (a root's app sets it)
  const other = path.join(home, 'other-state.json');
  writeFileSync(
    other,
    JSON.stringify({ version: 1, directory: { roots: [dirRoot('debian-box', 'debian-box')] } })
  );
  process.env.BIFROST_TRUNK_STATE = other;
  try {
    assert.deepEqual(
      (await roots.listRoots()).map((r) => r.id),
      ['debian-box']
    );
  } finally {
    delete process.env.BIFROST_TRUNK_STATE;
  }
});
