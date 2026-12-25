// the ⋮ bar (rev 3.0, owner 12-24, no settings key; addendum 22: search is in the header row, so log · context): one component, exactly two icon buttons, no text, no dropdown — read from the source
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(join(root, 'components/app/header-parts.tsx'), 'utf8');
const bar = src.slice(src.indexOf('const keys: Record<BarKey'), src.indexOf('</nav>') + 6);

test('the bar is one nav of exactly two <button type="button" aria-label> keys, one LineIcon each, in the constant\'s row-2 order', () => {
  assert.ok(bar.includes('aria-label="session keys"'));
  const buttons = bar.match(/<button\b[\s\S]*?<\/button>/g) || [];
  assert.equal(buttons.length, 2);
  assert.ok(bar.includes('HEADER_DEFAULT.row2.map'));
  assert.doesNotMatch(bar, /search/i);
  assert.doesNotMatch(bar, /settings/i);
  for (const b of buttons) {
    assert.match(b, /type="button"/);
    assert.match(b, /aria-label=/);
    assert.equal((b.match(/<LineIcon\b/g) || []).length, 1);
    assert.doesNotMatch(b, /\btitle=/);
    // no text node: the opening tag ends on its own line, then the icon, then the closing tag
    const i = b.indexOf('<LineIcon');
    assert.equal(b.slice(0, i).trimEnd().split('\n').pop().trim(), '>', 'text before the icon');
    assert.equal(
      b.slice(b.indexOf('/>', i) + 2, b.lastIndexOf('</button>')).trim(),
      '',
      'text after the icon'
    );
  }
  assert.doesNotMatch(bar, /<(a|Link|span|small)\b/);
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
