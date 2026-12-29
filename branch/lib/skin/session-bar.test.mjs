// the ⋮ bar (rev 3.0, owner 12-24, no settings key; addendum 22: search is in the header row, so log · context): one nav, two icon buttons by default, no text, no dropdown — read from the source
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(join(root, 'components/app/head-edit.tsx'), 'utf8');
const page = readFileSync(join(root, 'app/session/[slug]/page.tsx'), 'utf8');
const bar = src.slice(src.indexOf('<nav'), src.indexOf('</nav>') + 6);
// slice H: the bar is row 2 of the header layout (HeadRows draws the nav; the page draws the keys by id). The default row 2 is HEADER_DEFAULT.row2.
const { HEADER_DEFAULT } = await import('./header-default.ts');
const draws = page.slice(page.indexOf('const headKeyDraws'), page.indexOf('const headKeyDraws') + 4200);
const keyDraw = (id) => draws.slice(draws.indexOf(`    ${id}: (where, close) => (`), draws.indexOf('\n    ),', draws.indexOf(`    ${id}: (where, close) => (`)) + 7);

test('the bar is one nav, labelled "session keys", that draws row 2 by key id — no link, no text of its own', () => {
  assert.ok(page.includes('barLabel="session keys"'));
  assert.ok(bar.includes('aria-label={barLabel}'));
  assert.doesNotMatch(bar, /settings/i);
  assert.doesNotMatch(bar, /<(a|Link|span|small)\b/);
});

test('the default row 2 is exactly incognito · log · context (addendum 22: search is in row 1), each one <button type="button" aria-label> with one LineIcon and no text', () => {
  assert.deepEqual([...HEADER_DEFAULT.row2], ['incognito', 'log', 'context']);
  // the incognito key is its own component (components/perms/incognito), drawn by the same rule
  assert.ok(draws.includes('incognito: () => <IncognitoKey'));
  const inc = readFileSync(join(root, 'components/perms/incognito.tsx'), 'utf8');
  const incKey = inc.slice(inc.indexOf('export function IncognitoKey'), inc.indexOf('</button>', inc.indexOf('export function IncognitoKey')) + 9);
  assert.match(incKey, /type="button"/);
  assert.match(incKey, /aria-label="incognito"/);
  assert.equal((incKey.match(/<LineIcon\b/g) || []).length, 1);
  assert.ok(HEADER_DEFAULT.row1.includes('search'));
  const parts = readFileSync(join(root, 'components/app/header-parts.tsx'), 'utf8');
  const searchKey = parts.slice(parts.indexOf('export function SearchKey'), parts.indexOf('</button>', parts.indexOf('export function SearchKey')) + 9);
  assert.match(keyDraw('search'), /<SearchKey\b/);
  // …and search, which the owner may drag into the bar, is drawn the same way
  for (const [id, b] of [['log', keyDraw('log')], ['context', keyDraw('context')], ['search', searchKey]]) {
    assert.ok(b.includes('<button'), id);
    assert.match(b, /type="button"/);
    assert.match(b, /aria-label=/);
    assert.equal((b.match(/<LineIcon\b/g) || []).length, 1);
    assert.doesNotMatch(b, /\btitle=/);
    const i = b.indexOf('<LineIcon');
    assert.equal(b.slice(0, i).trimEnd().split('\n').pop().trim(), '>', 'text before the icon');
    assert.equal(b.slice(b.indexOf('/>', i) + 2, b.lastIndexOf('</button>')).trim(), '', 'text after the icon');
  }
});

test('no dropdown anywhere: no role=menu, no .oz-mn / .oz-mshade, no more-menu testid', () => {
  const walk = (d) =>
    readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      if (f === 'node_modules' || f === '.next' || f === 'e2e') return [];
      return statSync(p).isDirectory() ? walk(p) : /\.(tsx|ts|css)$/.test(f) ? [p] : [];
    });
  for (const dir of ['app', 'components', 'styles']) {
    for (const p of walk(join(root, dir))) {
      const t = readFileSync(p, 'utf8');
      assert.doesNotMatch(
        t,
        /role="menu"|role='menu'|oz-mshade|\.oz-mn\b|"more-menu"|"more-shade"/,
        p
      );
    }
  }
});

test('the bar CSS is in the flow: never absolute / fixed', () => {
  const css = readFileSync(join(root, 'styles/brand.css'), 'utf8');
  const rules = css.match(/[^{}]*\.oz-bar\b[^{}]*\{[^}]*\}/g) || [];
  assert.ok(rules.length >= 6);
  for (const r of rules)
    assert.doesNotMatch(r.replace(/::before[^{]*\{[^}]*\}/, ''), /position:\s*(fixed|absolute)/, r);
});
