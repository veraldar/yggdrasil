// The app's icons: what a phone installs and what its notifications show.
// Run: node --test lib/app-icons.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

// Chrome 144 and later replaces an installed app's icon only when the icon's URL changes: on 12-27 a phone still wore the
// old mark a day after the files had changed under the same names. docs/brand/icons.py writes the version
test('every installable icon exists and carries the version of the mark', () => {
  const icons = JSON.parse(read('public/manifest.json')).icons.filter((i) => i.src.startsWith('/icons/'));
  assert.equal(icons.length, 3);
  assert.equal(new Set(icons.map((i) => i.src.split('?v=')[1])).size, 1);
  for (const i of icons) {
    assert.match(i.src, /^\/icons\/icon-[\w-]+\.png\?v=[a-z]+-[0-9a-f]{6}$/);
    assert.ok(existsSync(new URL(`../public${i.src.split('?')[0]}`, import.meta.url)), i.src);
  }
});

test('a notification names its own picture and its own status-bar mark, and both files are there', () => {
  for (const f of ['public/sw.js', 'lib/notify.ts'])
    for (const [key, file] of [['icon', '/icons/icon-192.png'], ['badge', '/icons/badge-96.png']]) {
      assert.ok(read(f).includes(`${key}: '${file}'`), `${f}: ${key}`);
      assert.ok(existsSync(new URL(`../public${file}`, import.meta.url)), file);
    }
});
