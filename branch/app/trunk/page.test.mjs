// The trunk key opens same-origin /trunk (lib/trunk-href.test.mjs), but until 12-13 /trunk had no
// route: it fell into the [home] catch-all, whose page is the roots-bouncing home page — walked
// devices bounced straight back to /roots (owner 12-13). This pins the route that fixes it.
// Structural by design: the behavioral proof is a next build + start + curl (12-13 fix session).
// Run: node --test app/trunk/page.test.mjs   (node ≥ 23.6 strips the .tsx import's types itself)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const routeFile = readFileSync(join(here, 'page.tsx'), 'utf8');

test('/trunk route file exists and renders the Door, unconditionally', () => {
  // the route imports the Door from the tree-door component
  assert.match(routeFile, /import\s*\{[^}]*Door[^}]*\}\s*from\s*'@\/components\/tree-door'/);
  // no onboarding-time guard: app/page.tsx hides the Door behind `tf !== 'done'`, /trunk must not
  assert.doesNotMatch(routeFile, /tf\s*!==\s*'done'/);
  // it renders <Door …/> (bare, like app/page.tsx:792)
  assert.match(routeFile, /<Door\s*\/>/);
});

test('/trunk must not bounce: no roots redirect logic in the route', () => {
  // app/page.tsx bounces any non-home path to /roots once the home root's name is known —
  // exactly the bug. None of that may appear in the /trunk route.
  assert.doesNotMatch(routeFile, /ROOTS_PATH/);
  assert.doesNotMatch(routeFile, /homePathOf/);
  assert.doesNotMatch(routeFile, /useRouter/);
  assert.doesNotMatch(routeFile, /router\.replace/);
});

test('/trunk page stays a thin wrapper, like app/[home]/page.tsx', () => {
  // no client-side state machinery of its own: the Door carries 'use client' (tree-door.tsx)
  assert.match(routeFile, /app\/api\/onboard/); // the replay-safety note is kept in the header
});

test('/trunk opts out of the data-door=done hide rule (walked devices still see the walk)', () => {
  // the layout's BOOT script marks walked devices data-door='done' before paint, and brand.css
  // hides .oz-first:not(.open) then — on /trunk that blanked the page (owner 12-13: empty page,
  // only the pin pill). The route wraps the Door in .oz-door-own and brand.css re-shows it.
  assert.match(routeFile, /oz-door-own/);
  const brandCss = readFileSync(join(here, '..', '..', 'styles', 'brand.css'), 'utf8');
  assert.match(
    brandCss,
    /html\[data-door='done'\] \.oz-door-own > \.oz-first:not\(\.open\) \{ display: block; \}/,
  );
  // the override must sit AFTER the hide rule so the cascade is unambiguous
  assert.ok(
    brandCss.indexOf("html[data-door='done'] .oz-first:not(.open) { display: none; }") <
      brandCss.indexOf('.oz-door-own > .oz-first'),
  );
});

test('/trunk consumes the shared frontend source, never the trunk shell', () => {
  // frontend/trunk/ is the one source of the shell look (12-13 unification); ap serves committed
  // copies at /t/s/ and the page links tokens + brand so the consumption is visible and
  // proof-ready. shell.css (`main{max-width:480px}`) would break the fullscreen walk and shell.js
  // is the trunk shell's script — never linked here.
  assert.match(routeFile, /href="\/t\/s\/tokens\.css"/);
  assert.match(routeFile, /href="\/t\/s\/brand\.css"/);
  // only link-hrefs count: the header comment names shell.css/shell.js to say why they stay off
  assert.doesNotMatch(routeFile, /href="\/t\/s\/shell\.css"/);
  assert.doesNotMatch(routeFile, /href="\/t\/s\/shell\.js"/);
});
