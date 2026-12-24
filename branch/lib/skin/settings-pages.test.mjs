// rev 3.0 (owner 12-24, audit M1–M14): the taps that already worked are back — the session name and the list title are links, the
// ⋮ bar has three keys, /roots has no gear, no look page and no "look · per root"; the SkinPicker is the first block of /settings and of a
// root's settings; a MAIN names its root. Read from the source.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('L0 reversed: the list titles are links (BIFROST → /settings, a root\'s name → /roots/<root>/settings), in every set', () => {
  const home = read('components/app/home-parts.tsx');
  assert.match(home, /settingsHref/);
  assert.equal((home.match(/aria-label=\{`\$\{title\} — settings`\}/g) || []).length, 2); // HomeHead (plain) and ListHead (soft, edge)
  assert.match(read('app/page.tsx'), /settingsHref="\/settings"/);
  assert.match(read('app/roots/[root]/page.tsx'), /settingsHref=\{`\/roots\/\$\{hs\}\/settings`\}/);
});

test('L0 reversed: the session name is a link to /session/<slug>/settings (aria "session settings"), in the new header and the old', () => {
  const sess = read('app/session/[slug]/page.tsx');
  const links = sess.match(/href=\{`\/session\/\$\{slug\}\/settings`\}\s+aria-label="session settings"/g) || [];
  assert.equal(links.length, 2);
  // MAIN names its root; every other session keeps its slug
  assert.match(sess, /const headName =/);
});

test('M3: no gear on the root list, and no gear glyph', () => {
  assert.doesNotMatch(read('components/roots-sheet.tsx'), /settings-gear|name="gear"|app settings/);
  assert.doesNotMatch(read('components/line-icon.tsx'), /\bgear\b/);
});

test('M4: the ⋮ bar has no settings key', () => {
  assert.doesNotMatch(read('components/app/header-parts.tsx'), /settings-key|settingsHref|settingsLabel/);
});

test('M7/M6: no look page, no "look · per root", no MAIN-session row on the settings pages', () => {
  assert.ok(!existsSync(join(root, 'app/roots/[root]/look')));
  assert.ok(!existsSync(join(root, 'components/app/look-per-root.tsx')));
  const a = read('app/settings/page.tsx');
  const b = read('app/roots/[root]/settings/page.tsx');
  assert.doesNotMatch(a + b, /LookPerRoot|look · per root|main-session-link|MAIN&apos;s session/);
});

test('M7/K1: "skin and theme" — first block of a root\'s settings; on /settings right after "about", before every row', () => {
  const r = read('app/roots/[root]/settings/page.tsx');
  assert.ok(r.indexOf('<SkinPicker') > 0 && r.indexOf('<SkinPicker') < r.indexOf('<section'), 'root settings');
  const a = read('app/settings/page.tsx');
  const i = a.indexOf('<SkinPicker');
  assert.ok(a.indexOf('<h2>about</h2>') > 0 && a.indexOf('<h2>about</h2>') < i, 'about first');
  for (const row of ['harnesses-link', 'roles-link', 'walk-again', 'voice-test-toggle']) {
    const k = a.indexOf(row);
    assert.ok(k < 0 || k > i, row);
  }
  assert.match(read('components/skin/skin-picker.tsx'), /<h2>skin and theme<\/h2>/);
});

test('M13: a theme is a card in the shape of today\'s world card — picture, name, one line, six swatches, "current" — for yggdrasil and for a pack', () => {
  const card = read('components/skin/theme-card.tsx');
  assert.match(card, /className="oz-world"/);
  for (const part of ['<b>{id}</b>', '<small', 'className="sw6"', 'className="cur">current']) assert.ok(card.includes(part), part);
  const picker = read('components/skin/skin-picker.tsx');
  assert.equal((picker.match(/<ThemeCard\b/g) || []).length >= 1, true);
  assert.match(picker, /<PackCard/);
});

test('M5: "roles", never "agents", in what the settings pages say', () => {
  for (const f of ['app/settings/page.tsx', 'app/roots/[root]/settings/page.tsx']) {
    const s = read(f)
      .replace(/data-testid="[^"]*"/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(s.replace(/\/agents?\b|agent\//g, ''), />\s*[^<>{}]*\bagents?\b/i, f);
  }
});

test('MAIN: its session settings end with "<root> · settings ›" to that root\'s settings', () => {
  const s = read('app/session/[slug]/settings/page.tsx');
  assert.match(s, /data-testid="root-settings-link"/);
  assert.match(s, /· settings ›/);
});

test('M10: /trunk never wears a skin: the provider is off there', () => {
  assert.match(read('components/skin/skin-provider.tsx'), /\(pair\|login\|trunk\)/);
});
