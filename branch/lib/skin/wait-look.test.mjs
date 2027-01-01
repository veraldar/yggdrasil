// the loading screen's drawings: one per skin, each with its parts and its rules, and the page's first frame already says which one
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { WAIT_DEFAULT, WAIT_LOOKS, waitLook } from './wait-look.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const css = read('styles/skin-wait.css').replace(/\/\*[\s\S]*?\*\//g, '');
const tsx = read('components/skin/page-wait.tsx');

test("a skin gets its own drawing; one without gets yggdrasil's", () => {
  for (const l of WAIT_LOOKS) assert.equal(waitLook(l), l);
  for (const s of ['duo', '', null, undefined, 'constructor', '1']) assert.equal(waitLook(s), WAIT_DEFAULT);
});
test('every drawing has its parts, is shown by its own mark and by no other, and moves in a way of its own', () => {
  const moves = new Map();
  for (const l of WAIT_LOOKS) {
    assert.match(tsx, new RegExp(`^  ${l}: \\(`, 'm'), `${l}: no parts`);
    assert.ok(css.includes(`html[data-skin-wait='${l}'] .oz-wd[data-wait='${l}']`), `${l}: never shown`);
    const rules = css.split('\n').filter((r) => r.startsWith(`.oz-wd[data-wait='${l}']`)).join('\n');
    const names = new Set(rules.match(/oz-wait-[a-z0-9]+/g));
    assert.ok(names.size > 1, `${l}: stands still`);
    for (const n of names) {
      assert.ok(css.includes(`@keyframes ${n} `), `${n} is missing`);
      assert.ok(!moves.has(n), `${n}: ${l} moves like ${moves.get(n)}`);
      moves.set(n, l);
    }
  }
  for (const m of css.matchAll(/html\[data-skin-wait='(\w+)'\] \.oz-wd\[data-wait='(\w+)'\]/g)) assert.equal(m[1], m[2]);
});
test('only transform and opacity move, and nothing is loaded', () => {
  for (const m of css.matchAll(/@keyframes [^{]+\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g))
    for (const body of m[1].matchAll(/\{([^}]*)\}/g))
      for (const p of body[1].split(';').map((x) => x.split(':')[0].trim()).filter(Boolean))
        assert.ok(['transform', 'opacity', 'animation-timing-function'].includes(p), p);
  assert.ok(!/url\(|@import/.test(css));
  assert.ok(css.length < 14_000);
});
