// frontend/trunk/ is the ONE source of the trunk's shell look (the trunk embeds it, the app
// serves committed copies at /t/s/ — branch/public/t/s). Every frontend-facing asset in
// frontend/trunk/ (css, js, fonts — the .html pages are the trunk embed's own) must have a
// byte-identical copy here; if you change styles, change frontend/trunk/ AND branch/public/t/s/
// together or this fails (12-13: one-way sync-assets.sh rotted, it is gone).
// The rust side pins the same equality: cargo test frontend_trunk_matches_the_app.
// Run: node --test app/trunk/assets.test.mjs   (node ≥ 23.6 strips the .ts types itself)
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const shared = join(here, '..', '..', '..', 'frontend', 'trunk');
const copies = join(here, '..', '..', 'public', 't', 's');

const FRONTEND_ASSET = /\.(css|js|otf|html)$/;

test('every frontend/trunk asset has a byte-identical copy in branch/public/t/s', () => {
  for (const f of readdirSync(shared).filter((f) => FRONTEND_ASSET.test(f))) {
    const src = readFileSync(join(shared, f));
    const copy = readFileSync(join(copies, f));
    assert.ok(src.equals(copy), `${f}: branch/public/t/s differs from frontend/trunk — change both together (one source)`);
  }
});

test('no stale copy in branch/public/t/s (nothing frontend/trunk dropped)', () => {
  for (const f of readdirSync(copies)) {
    // ap-config.js is ap's own override — it lives only on the ap side by design
    if (f === 'ap-config.js') continue;
    assert.ok(readdirSync(shared).includes(f), `${f}: in branch/public/t/s but not in frontend/trunk — remove it`);
  }
});
