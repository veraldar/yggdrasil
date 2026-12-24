// addendum 17 L0–L2: no title is a link; the gear; /settings opens on look · per root; a root's settings opens on its look — read from the source
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test("L0: no page title is a link (the list headers, a session, /settings, a root's settings)", () => {
  const home = read('components/app/home-parts.tsx');
  assert.doesNotMatch(home, /settingsHref/);
  assert.doesNotMatch(home, /<Link[^>]*>\s*<h1/);
  assert.doesNotMatch(home, /aria-label=\{`\$\{title\} — settings`\}/);
  const sess = read('app/session/[slug]/page.tsx');
  // the header that is drawn (HEADER_APP_WIDE: the new head); the old branch below it is dead code
  const head = sess.slice(
    sess.indexOf('className="oz-head oz-head2" data-skin-fade'),
    sess.indexOf('<div className="oz-hk">')
  );
  assert.doesNotMatch(head, /<Link\b[^>]*\n?[^>]*>\s*\{slug\}/);
  assert.doesNotMatch(head.slice(head.indexOf('oz-slug') - 200, head.indexOf('oz-slug')), /<Link/);
  assert.match(sess, /data-testid="session-title"/);
});

test('L1: the gear is a LineIcon of a circle and eight ticks, icon only, aria-label "app settings", on the root list page only', () => {
  const icon = read('components/line-icon.tsx');
  const gear = icon.slice(icon.indexOf('gear: ['), icon.indexOf('],', icon.indexOf('gear: [')));
  assert.match(gear, /a2\.4 2\.4/);
  assert.equal((gear.match(/'M/g) || []).length, 3);
  const sheet = read('components/roots-sheet.tsx');
  const k = sheet.slice(
    sheet.indexOf('href="/settings"') - 40,
    sheet.indexOf('</Link>', sheet.indexOf('href="/settings"'))
  );
  assert.match(k, /aria-label="app settings"/);
  assert.match(k, /LineIcon name="gear"/);
  assert.doesNotMatch(
    k.replace(/<LineIcon[^>]*\/>/, ''),
    />\s*[a-z]/i.source ? /> *[A-Za-z]+ *</ : /x/
  );
  assert.match(
    sheet.slice(sheet.indexOf('{page && ('), sheet.indexOf('href="/settings"')),
    /page && \(/
  );
});

test('L1: /settings opens on "look · per root" and the world picker is gone', () => {
  const s = read('app/settings/page.tsx');
  assert.doesNotMatch(s, /WorldPicker/);
  assert.ok(s.indexOf('<LookPerRoot') > 0 && s.indexOf('<LookPerRoot') < s.indexOf('<section'));
  assert.match(read('components/app/look-per-root.tsx'), /look · per root/);
});

test("L2: a root's settings opens on its look block (SkinPicker first, before any other section), no world block, MAIN's session row", () => {
  const s = read('app/roots/[root]/settings/page.tsx');
  assert.doesNotMatch(s, /WorldPicker|root-world-block/);
  assert.ok(s.indexOf('<SkinPicker') > 0 && s.indexOf('<SkinPicker') < s.indexOf('<section'));
  assert.match(s, /main-session-link/);
});
