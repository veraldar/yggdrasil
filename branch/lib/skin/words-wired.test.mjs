// every key of the words list (spec §6, words-keys.json) must be wired: some component asks `useWord('<key>', …)`
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const keys = Object.keys(JSON.parse(readFileSync(path.join(root, 'lib/skin/words-keys.json'), 'utf8')).keys);
const sources = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = path.join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f) && !/\.test\./.test(f)) sources.push(readFileSync(p, 'utf8'));
  }
};
for (const d of ['app', 'components']) walk(path.join(root, d));
const all = sources.join('\n');

test('the words list has the 16 keys of the kit', () => assert.equal(keys.length, 16));
for (const k of keys) test(`word "${k}" is wired (useWord('${k}', …) somewhere in app/ or components/)`, () => {
  assert.ok(new RegExp(`useWord\\(\\s*'${k}'`).test(all), `no useWord('${k}') in the app`);
});
