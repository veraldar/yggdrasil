// the loading screen's drawings: one per skin, each with its parts and its rules, and the page's first frame already says which one
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { WAIT_DEFAULT, WAIT_LOOKS, WAIT_PIC_BYTES, readWaitPic, waitLook, waitMark } from './wait-look.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const css = read('styles/skin-wait.css').replace(/\/\*[\s\S]*?\*\//g, '');
const tsx = read('components/skin/page-wait.tsx');

/** the head of a transparent .webp of this size */
const webp = (w, h, { alpha = true, kind = 'VP8X', bytes = 64 } = {}) => {
  const b = Buffer.alloc(bytes, 7);
  b.write(`RIFF....WEBP${kind}`, 0, 'latin1');
  b[20] = alpha ? 0x10 : 0;
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
};

test("the skin's own picture goes before any drawing; without one Mochi gets the logo, never a look-alike", () => {
  for (const n of [1, 2, 3]) {
    const b = webp(336 * n, 336);
    const pic = readWaitPic(b);
    assert.deepEqual(waitMark('blob', pic), { mark: `pic${n}`, url: `url("data:image/webp;base64,${b.toString('base64')}")` });
  }
  assert.deepEqual(waitMark('blob', null), { mark: WAIT_DEFAULT, url: null });
  assert.deepEqual(waitMark('akari', null), { mark: 'akari', url: null });
  for (const bad of ['3|data:image/svg+xml;base64,AAAA', '4|data:image/webp;base64,AAAA', '3|data:image/webp;base64,AA")', 'x'])
    assert.equal(waitMark('blob', bad).url, null, bad);
});
test('a file that is not one to three transparent squares, or is too big, is no picture', () => {
  for (const b of [webp(336 * 4, 336), webp(500, 336), webp(336, 336, { alpha: false }), webp(336, 336, { kind: 'VP8 ' }), webp(336, 336, { bytes: WAIT_PIC_BYTES + 1 }), Buffer.from('<svg/>')])
    assert.equal(readWaitPic(b), null);
});
test("a skin gets its own drawing; one without gets yggdrasil's", () => {
  for (const l of WAIT_LOOKS) assert.equal(waitLook(l), l);
  for (const s of ['duo', 'blob', '', null, undefined, 'constructor', '1']) assert.equal(waitLook(s), WAIT_DEFAULT);
});
test('every drawing has its parts, is shown by its own mark and by no other, and moves in a way of its own', () => {
  const moves = new Map();
  for (const l of WAIT_LOOKS) {
    assert.match(tsx, new RegExp(`^  ${l}: \\(`, 'm'), `${l}: no parts`);
    assert.ok(css.includes(`html[data-skin-wait='${l}'] .oz-wd[data-wait='${l}']`), `${l}: never shown`);
    const rules = css.split('\n').filter((r) => r.startsWith(`.oz-wd[data-wait='${l}']`)).join('\n');
    const names = new Set(rules.match(/oz-wait-[a-z0-9-]+/g));
    assert.ok(names.size > 1, `${l}: stands still`);
    for (const n of names) {
      assert.ok(css.includes(`@keyframes ${n} `), `${n} is missing`);
      assert.ok(!moves.has(n), `${n}: ${l} moves like ${moves.get(n)}`);
      moves.set(n, l);
    }
  }
  assert.ok(css.includes("html[data-skin-wait^='pic'] .oz-wd[data-wait='pic']") && tsx.includes('data-wait="pic"'));
  for (const m of css.matchAll(/html\[data-skin-wait='(\w+)'\] \.oz-wd\[data-wait='(\w+)'\]/g)) assert.equal(m[1].replace(/^pic[123]$/, 'pic'), m[2]);
});
test('only transform and opacity move, and nothing is loaded', () => {
  for (const m of css.matchAll(/@keyframes [^{]+\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g))
    for (const body of m[1].matchAll(/\{([^}]*)\}/g))
      for (const p of body[1].split(';').map((x) => x.split(':')[0].trim()).filter(Boolean))
        assert.ok(['transform', 'opacity', 'animation-timing-function'].includes(p), p);
  assert.ok(!/url\(|@import/.test(css));
  assert.ok(css.length < 14_000);
});
