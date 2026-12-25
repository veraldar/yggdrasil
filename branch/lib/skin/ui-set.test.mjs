// the UI set a pack names (addendum 14, ruling P) and the one walk (ruling Q)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const { parseManifest, uiSetOf } = await import('./pack.ts');

const base = { id: 'duo', name: 'Duo', kind: 'drawn', slots: ['presence'] };
const sha = 'a'.repeat(64);

test('ui: plain by default; soft and edge when named; a word this app does not have is plain', () => {
  assert.equal(parseManifest(JSON.stringify(base)).ui, 'plain');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'soft' })).ui, 'soft');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'edge' })).ui, 'edge');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: 'glass' })).ui, 'plain');
  assert.equal(parseManifest(JSON.stringify({ ...base, ui: { soft: true } })).ui, 'plain');
  assert.equal(uiSetOf(undefined), 'plain');
});

test('flow is retired: still accepted (1.x packs), and it changes nothing about the set', () => {
  const m = parseManifest(JSON.stringify({ ...base, slots: ['main'], flow: 'main', ui: 'edge' }));
  assert.equal(m.ui, 'edge');
  assert.ok(m);
});

test('the walk: a tap on a root opens its MAIN whatever is worn (owner 12-25: "roots now goes to sessions list, should go to main session")', () => {
  const sheet = readFileSync(new URL('../../components/roots-sheet.tsx', import.meta.url), 'utf8');
  const i = sheet.indexOf('clearListFromMain();');
  const tap = sheet.slice(i, sheet.indexOf('}}', i));
  assert.match(tap, /if \(r\.home\) router\.push\('\/session\/main'\);/);
  assert.match(tap, /else router\.push\(`\$\{rootHref\(r\.id, rows\)\}\?open=main`\);/);
  assert.equal((tap.match(/router\.push/g) || []).length, 2, 'no third way: nothing chosen or skins off on the device changes it');
});
