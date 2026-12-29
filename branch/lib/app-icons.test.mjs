// The app's icons: what a phone installs and what its notifications show.
// Run: node --test lib/app-icons.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

// docs/brand/icons.py writes the version, so a new mark is a new URL
test('every installable icon exists and carries the version of the mark', () => {
  const icons = JSON.parse(read('public/manifest.json')).icons.filter((i) => i.src.startsWith('/icons/'));
  assert.equal(icons.length, 3);
  assert.equal(new Set(icons.map((i) => i.src.split('?v=')[1])).size, 1);
  for (const i of icons) {
    assert.match(i.src, /^\/icons\/icon-[\w-]+\.png\?v=[a-z]+-[0-9a-f]{6}d$/);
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

/** An 8-bit RGBA PNG as (x, y) => [r, g, b, a]. */
function pixels(file) {
  const b = readFileSync(new URL(`../${file}`, import.meta.url));
  const w = b.readUInt32BE(16);
  assert.deepEqual([b[24], b[25], b[28]], [8, 6, 0], `${file}: 8-bit RGBA, not interlaced`);
  const idat = [];
  for (let o = 8; o < b.length; o += 12 + b.readUInt32BE(o))
    if (b.toString('latin1', o + 4, o + 8) === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + b.readUInt32BE(o)));
  const raw = inflateSync(Buffer.concat(idat));
  const row = w * 4;
  const out = Buffer.alloc(row * w);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < row; x++) {
      const left = x > 3 ? out[y * row + x - 4] : 0;
      const up = y ? out[(y - 1) * row + x] : 0;
      const corner = x > 3 && y ? out[(y - 1) * row + x - 4] : 0;
      const p = left + up - corner;
      const [dl, du, dc] = [left, up, corner].map((v) => Math.abs(p - v));
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      out[y * row + x] = raw[y * (row + 1) + 1 + x] + [0, left, up, (left + up) >> 1, paeth][raw[y * (row + 1)]];
    }
  return { w, at: (x, y) => [...out.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)] };
}

// Chrome on Android (WebApkUpdateManager, read at 159 and 160) swaps an installed app's icon by itself only when the new
// picture differs from the installed one by less than 11 %, averaged over red, green, blue and alpha. Phones that
// installed the app before 11-26 wear its favicon of then: a black disc with a white triangle, clear corners.
test("the maskable icon is close enough to the first icon for Chrome to swap it on a phone", () => {
  const { w, at } = pixels('public/icons/icon-maskable-512.png');
  const inTriangle = (x, y) => y > 0.246 && y < 0.68 && Math.abs(x - 0.5) < ((y - 0.246) / 0.434) * 0.246;
  let sum = 0;
  let clearInside = 0;
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const [u, v] = [(x + 0.5) / w, (y + 0.5) / w];
      const far = Math.hypot(u - 0.5, v - 0.5);
      const then = far > 0.5 ? [0, 0, 0, 0] : inTriangle(u, v) ? [255, 255, 255, 255] : [0, 0, 0, 255];
      const now = at(x, y);
      sum += then.reduce((n, c, i) => n + Math.abs(c - now[i]), 0);
      if (far < 0.49 && now[3] !== 255) clearInside++;
    }
  const percent = (100 * sum) / (w * w * 4 * 255);
  assert.ok(percent < 10.5, `${percent.toFixed(1)} % away; Chrome's limit is 11`);
  assert.equal(clearInside, 0, "everything Android's mask can show is painted");
});
