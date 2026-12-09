// Spec rev 7 ("The colours"): every feeling has its own --mc colour keyed on data-emo, derived from the
// root's theme tokens via relative oklch() (no fixed hex), with a @supports fallback to the old group
// colours and deadpan overriding every feeling to --oz-dim. Run: node --test lib/emo-colours.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { EMOS } from './mood-tags.ts';

const css = fs.readFileSync(new URL('../styles/brand.css', import.meta.url), 'utf8');

function extractMcRules(src, cls = 'oz-deck') {
  const out = new Map();
  const re = new RegExp(`\\.${cls}\\[data-emo=['"]([a-z]+)['"]\\]\\s*\\{\\s*--mc:\\s*([^;]+);`, 'g');
  let m;
  while ((m = re.exec(src))) out.set(m[1], m[2].trim());
  return out;
}

function splitSupportsFallback(src) {
  const head = /@supports\s+not\s*\(\s*color:\s*oklch\(from\s+red\s+l\s+c\s+h\)\s*\)\s*\{/.exec(src);
  if (!head) return null;
  let depth = 1;
  let i = head.index + head[0].length;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    i++;
  }
  return {
    fallback: src.slice(head.index + head[0].length, i - 1),
    main: src.slice(0, head.index) + src.slice(i),
  };
}

test('each of the 7 feelings maps data-emo to its own --mc rule (none keyed on data-mood)', () => {
  assert.doesNotMatch(css, /\.oz-deck\[data-mood=/, 'colour rules must key on data-emo, not data-mood');

  const split = splitSupportsFallback(css);
  assert.ok(split, '@supports not (color: oklch(from red l c h)) fallback block exists');

  const mainRules = extractMcRules(split.main);
  for (const emo of EMOS) {
    assert.ok(mainRules.has(emo), `missing .oz-deck[data-emo='${emo}'] rule`);
  }
  assert.equal(mainRules.size, EMOS.length, 'exactly the 7 emotions');
  assert.equal(new Set(mainRules.values()).size, EMOS.length, 'all 7 feelings have distinct --mc values');

  // Direct theme tokens (spec rev 7)
  assert.equal(mainRules.get('calm'), 'var(--oz-success)');
  assert.equal(mainRules.get('focused'), 'var(--oz-info)');
  assert.equal(mainRules.get('determined'), 'var(--oz-active)');
  assert.equal(mainRules.get('frustrated'), 'var(--oz-danger)');

  // Derived colours: relative oklch() from the theme tokens, no fixed hex
  assert.match(mainRules.get('happy'), /^oklch\(from\s+var\(--oz-active\)\s+/);
  assert.match(mainRules.get('proud'), /^oklch\(from\s+var\(--oz-info\)\s+/);
  assert.match(mainRules.get('curious'), /^oklch\(from\s+var\(--oz-info\)\s+/);
  for (const [emo, val] of mainRules) {
    assert.doesNotMatch(val, /#[0-9a-f]{3,8}\b/i, `${emo} must not use a fixed hex`);
  }

  // Fallback restores the pre-rev-7 group colours
  const fbRules = extractMcRules(split.fallback);
  assert.equal(fbRules.get('happy'), 'var(--oz-success)');
  assert.equal(fbRules.get('proud'), 'var(--oz-success)');
  assert.equal(fbRules.get('curious'), 'var(--oz-info)');

  // Spoken-side emotion tags (.oz-emo-tag) mirror .oz-deck's 7 per-emotion --mc rules & fallbacks 1-for-1
  const tagRules = extractMcRules(split.main, 'oz-emo-tag');
  for (const emo of EMOS) {
    assert.equal(tagRules.get(emo), mainRules.get(emo), `.oz-emo-tag[data-emo='${emo}'] matches .oz-deck`);
  }
  const tagFbRules = extractMcRules(split.fallback, 'oz-emo-tag');
  for (const emo of ['happy', 'proud', 'curious']) {
    assert.equal(tagFbRules.get(emo), fbRules.get(emo), `@supports fallback .oz-emo-tag[data-emo='${emo}'] matches .oz-deck`);
  }
});

test('deadpan flattens any feeling to --oz-dim and overrides all data-emo and @supports rules', () => {
  const deadpan = /\.oz-deck\[data-stance=['"]deadpan['"]\]\s*\{\s*--mc:\s*var\(--oz-dim\);\s*\}/.exec(css);
  assert.ok(deadpan, '.oz-deck[data-stance="deadpan"] sets --mc: var(--oz-dim)');
  const lastEmo = Math.max(...[...css.matchAll(/\.oz-deck\[data-emo=/g)].map((m) => m.index));
  assert.ok(deadpan.index > lastEmo, 'deadpan rule appears after all data-emo and @supports fallback rules');
});
