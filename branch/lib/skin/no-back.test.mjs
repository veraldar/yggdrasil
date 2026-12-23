// rev 2.8 (owner 12-23, literal): "should not have back btns … always back with phone back no btn to go back".
// No header back key and no back pill on MAIN, the session list, a session or the root list — in any set, flag on or off.
// Back is the phone's: every page the walk crosses reaches the next by a push (a link / router.push), so history is the way back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGES = [
  'app/page.tsx',
  'app/roots/[root]/page.tsx',
  'app/session/[slug]/page.tsx',
  'components/app/home-parts.tsx',
  'components/app/header-parts.tsx',
  'components/roots-sheet.tsx',
  'components/skin/skin-stage.tsx',
];
// anything that draws or names a back key: the component, its test ids, its classes, the arrow icon
const BACK = /BackKey|data-testid="(?:back-key|list-back)"|testId="(?:back-key|list-back)"|oz-backkey|oz-back\b|name="back"|backToMain|MainFace/;

test('no back key, back pill or back arrow in the MAIN / list / session / root-list pages (rev 2.8)', () => {
  const hits = [];
  for (const f of PAGES) {
    const src = readFileSync(join(root, f), 'utf8').split('\n');
    src.forEach((l, i) => {
      if (l.trim().startsWith('//') || l.trim().startsWith('*') || l.trim().startsWith('/*')) return; // comments may say what is gone
      if (BACK.test(l)) hits.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(hits, [], 'a back key is back: back is the phone\'s (history walk session → list → MAIN → roots)');
});

test('the headers carry the roots key and nothing that goes back (headKeys has no back)', async () => {
  const src = readFileSync(join(root, 'lib/skin/header-keys.ts'), 'utf8');
  assert.ok(!/\bback\b\s*[:?]/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'header-keys.ts names a back key');
});
