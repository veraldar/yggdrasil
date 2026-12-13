// COMMIT 2 (walk refinement, owner 12-13 verbatim: "there is only a walk if [you] click walk from
// bifrost app settings, or if it's the first claim on a trunk."): the walk lives at /walk —
// reachable ONLY from the settings entry and the first-claim flow. No DOOR_KEY auto-forwarding:
// the door state in localStorage gates no page. `/` is the tree (home) for everyone the gate
// lets through; an unclaimed install's first contact is /walk (first-claim setup); a claimed
// install's fresh visitor gets the pair face (the gate's law).
// Run: node --test app/trunk/page.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');

test('/walk is the walk route: the Door, wrapped so a walked device still sees it', () => {
  const walk = readFileSync(join(repo, 'branch', 'app', 'walk', 'page.tsx'), 'utf8');
  assert.match(walk, /tree-door/);
  assert.match(walk, /oz-door-own/); // brand.css's data-door=done override keeps it visible
});

test('the first-claim flow: an unclaimed install walks, and the claim setup follows', () => {
  const walk = readFileSync(join(repo, 'branch', 'app', 'walk', 'page.tsx'), 'utf8');
  assert.match(walk, /state|claim/i); // the page consults the claim state (CTA when unclaimed)
  assert.doesNotMatch(walk, /href="\/claim"|href=\{?['"`]\/claim/, 'no bare /claim link: without a live ticket the face has nothing to approve (12-13 bounce)');
  assert.match(walk, /claim\/mint/, 'the CTA names the console mint');
  const gate = readFileSync(join(repo, 'branch', 'lib', 'gate.ts'), 'utf8');
  assert.match(gate, /walk/); // the gate's first-contact law routes an unclaimed install to /walk
});

test('no DOOR_KEY auto-forwarding anywhere: localStorage door state gates no page', () => {
  const boot = readFileSync(join(repo, 'branch', 'app', 'layout.tsx'), 'utf8');
  assert.doesNotMatch(boot, /location\.replace\('\/roots/); // the old walked→/roots boot forward
  assert.doesNotMatch(boot, /location\.replace\('\/'/); // the old first→/ boot forward
  const home = readFileSync(join(repo, 'branch', 'app', 'page.tsx'), 'utf8');
  assert.doesNotMatch(home, /DOOR_KEY/); // `/` never reads the door state (redirect is unconditional)
  assert.doesNotMatch(home, /return <Door/); // the Door is not `/`'s pre-paint anymore
});

test('settings carries the explicit walk entry, targeting /walk', () => {
  const settings = readFileSync(join(repo, 'branch', 'app', 'settings', 'page.tsx'), 'utf8');
  assert.match(settings, /walk-again|walk/);
  assert.match(settings, /\/walk/);
});
