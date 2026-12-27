// owner 12-27: the second head is called Motoko on screen; its id (`silver`, in the pack and on the wire) stays. The head is chosen on
// its own page; the settings only lead there.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const { headName, headLine } = await import('./head-names.ts');

test('the second head reads Motoko; an unknown skin or look reads as its id', () => {
  assert.equal(headName('vanta', 'silver'), 'Motoko');
  assert.equal(headName('vanta', 'vanta'), 'Vanta');
  assert.equal(headName('vanta', 'ember'), 'Ember');
  assert.equal(headName('blob', 'silver'), 'silver');
  assert.equal(headName('vanta', 'gold'), 'gold');
  assert.equal(headName('constructor', 'name'), 'name');
  assert.equal(headName('vanta', 'toString'), 'toString');
  assert.equal(headLine('blob', 'mochi'), '');
  assert.doesNotMatch(headName('vanta', 'silver') + headLine('vanta', 'silver').split('·')[0], /^silver$/);
});

test('the choice has its own page: the settings block holds the way there and no chips', () => {
  const picker = read('components/skin/skin-picker.tsx');
  assert.match(picker, /data-testid="skin-head-link"/);
  assert.match(picker, /\/roots\/\$\{encodeURIComponent\(rootId\)\}\/head/);
  assert.doesNotMatch(picker, /data-testid="skin-look"|data-testid="skin-looks"/);
  const page = read('app/roots/[root]/head/page.tsx');
  assert.match(page, /data-testid="skin-look"/);
  assert.match(page, /headName\(worn\.id, l\)/);
});
