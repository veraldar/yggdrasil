// Unit tests for chunk-load / white-screen recovery (lib/chunk-recover.ts).
// Run: node --test lib/chunk-recover.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
  BOOT_CHUNK_GUARD,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_KEY,
  canAutoReload,
  formatBoundaryError,
  isChunkError,
} = await import('./chunk-recover.ts');

test('isChunkError detects webpack / Next chunk load failures and rejects ordinary errors', () => {
  const chunkErr = new Error('Loading chunk 6059 failed.');
  chunkErr.name = 'ChunkLoadError';
  assert.equal(isChunkError(chunkErr), true);
  assert.equal(isChunkError(new Error('Loading chunk 4655 failed.')), true);
  assert.equal(isChunkError(new Error('Loading CSS chunk 123 failed.')), true);
  assert.equal(isChunkError(new Error('Failed to fetch dynamically imported module: /_next/static/x.js')), true);
  assert.equal(isChunkError(new TypeError("Cannot read properties of undefined (reading 'call')")), true);

  assert.equal(isChunkError(new TypeError('e.map is not a function')), false);
  assert.equal(isChunkError(new Error('network offline')), false);
  assert.equal(isChunkError(null), false);
});

test('canAutoReload allows one reload per cooldown window and never loops', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  const t0 = 1_700_000_000_000;
  assert.equal(canAutoReload(storage, t0), true);
  assert.equal(map.get(CHUNK_RELOAD_KEY), String(t0));
  assert.equal(canAutoReload(storage, t0 + 1000), false);
  assert.equal(canAutoReload(storage, t0 + CHUNK_RELOAD_COOLDOWN_MS - 1), false);
  assert.equal(canAutoReload(storage, t0 + CHUNK_RELOAD_COOLDOWN_MS), true);
  assert.equal(canAutoReload(null, t0), false);
});

test('formatBoundaryError formats Error + digest cleanly', () => {
  const e = Object.assign(new Error('boom'), { digest: 'abc123' });
  assert.equal(formatBoundaryError(e), 'Error: boom [digest=abc123]');
  assert.equal(formatBoundaryError('plain'), 'plain');
});

test('BOOT_CHUNK_GUARD parses and reloads once on /_next/static/ script 404, records oz-diag, skips when offline', () => {
  const ls = new Map();
  const ss = new Map();
  const listeners = new Map();
  let reloads = 0;
  const beacons = [];
  const win = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };
  const nav = {
    onLine: true,
    sendBeacon(url, body) {
      beacons.push({ url, body });
      return true;
    },
  };
  const loc = {
    pathname: '/session/main',
    reload() {
      reloads++;
    },
  };
  const mkStore = (m) => ({
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
  });

  // Must parse cleanly and execute against simulated browser globals
  const fn = new Function('window', 'navigator', 'location', 'localStorage', 'sessionStorage', BOOT_CHUNK_GUARD);
  fn(win, nav, loc, mkStore(ls), mkStore(ss));

  const onError = listeners.get('error');
  assert.equal(typeof onError, 'function');

  // Non-static script error must NOT reload
  onError({ target: { tagName: 'SCRIPT', src: 'https://ap.veraldar.org/other.js' } });
  assert.equal(reloads, 0);

  // /_next/static/ chunk error MUST record to oz-diag + beacon and reload once
  onError({ target: { tagName: 'SCRIPT', src: 'https://ap.veraldar.org/_next/static/chunks/app/session/%5Bslug%5D/page-old.js' } });
  assert.equal(reloads, 1);
  assert.equal(beacons.length, 1);
  const stored = JSON.parse(ls.get('oz-diag') || '[]');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].kind, 'crash');
  assert.match(stored[0].msg, /boot-chunk: asset .*page-old\.js/);

  // Second error within cooldown must NOT loop-reload
  onError({ target: { tagName: 'SCRIPT', src: 'https://ap.veraldar.org/_next/static/chunks/app/session/%5Bslug%5D/page-old.js' } });
  assert.equal(reloads, 1);

  // Offline must NOT reload even with fresh sessionStorage
  ss.clear();
  nav.onLine = false;
  onError({ message: 'Loading chunk 6059 failed.', error: { name: 'ChunkLoadError' } });
  assert.equal(reloads, 1);
});
