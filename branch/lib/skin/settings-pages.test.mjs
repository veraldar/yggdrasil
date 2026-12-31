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

test('L0 reversed: the list titles are links (the home root\'s name → /settings, a root\'s name → /roots/<root>/settings), in every set', () => {
  const home = read('components/app/home-parts.tsx');
  assert.match(home, /settingsHref/);
  // one name (HeadName, the same type and place as MAIN's), in HomeHead (plain: the new header, and the old one behind newHead=false) and ListHead (soft, edge)
  assert.equal((home.match(/aria-label=\{`\$\{title\} — settings`\}/g) || []).length, 1);
  assert.equal((home.match(/<HeadName title=\{title\} href=\{settingsHref\}/g) || []).length, 3);
  assert.match(read('app/page.tsx'), /settingsHref="\/settings"/);
  assert.match(read('app/roots/[root]/page.tsx'), /settingsHref=\{`\/roots\/\$\{hs\}\/settings`\}/);
});

test('L0 reversed: the session name is a link — a normal session\'s own settings, a MAIN page\'s root settings at #main (aria "session settings"), in the new header and the old', () => {
  const sess = read('app/session/[slug]/page.tsx');
  const links = sess.match(/href=\{nameHref\}\s+aria-label="session settings"/g) || [];
  assert.equal(links.length, 2);
  assert.match(sess, /`\/session\/\$\{slug\}\/settings`/);
  assert.match(sess, /\? \(sessionRoot \? rootHref\(sessionRoot, rootRows, '\/settings'\) : '\/settings'\) \+ '#main'/);
  // MAIN names its root; every other session keeps its slug
  assert.match(sess, /const headName =/);
});

test('rev 3.1: the home title is the home root\'s own name, never BIFROST', () => {
  const page = read('app/page.tsx');
  assert.match(page, /title=\{homeRoot \|\| '…'\}/);
  assert.doesNotMatch(page, /'BIFROST'/);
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

test('M7/K1/P3/P4: the skin block (heading `skin`) — on /settings right after "about", before every row; on a root\'s settings first (the model form aside); MAIN last', () => {
  const r = read('app/roots/[root]/settings/page.tsx');
  assert.ok(r.indexOf('<SkinPicker') > 0 && r.indexOf('<SkinPicker') < r.indexOf('<section'), 'root settings');
  assert.ok(r.indexOf('<MainBlock') > r.indexOf('root-info-block'), 'this host, then MAIN');
  assert.ok(r.indexOf('<MainBlock') < r.indexOf('root-danger-block'), 'remove <root> stays last');
  const a = read('app/settings/page.tsx');
  const i = a.indexOf('<SkinPicker');
  assert.ok(a.indexOf('<h2>about</h2>') > 0 && a.indexOf('<h2>about</h2>') < i, 'about first');
  for (const row of ['harnesses-link', 'agents-link', 'walk-again', 'voice-test-toggle']) {
    const k = a.indexOf(row);
    assert.ok(k < 0 || k > i, row);
    assert.ok(k < 0 || k < a.indexOf('<MainBlock'), row + ' before MAIN');
  }
  assert.match(read('components/skin/skin-picker.tsx'), /<h2>skin<\/h2>/);
  assert.doesNotMatch(read('components/skin/skin-picker.tsx'), /skin and theme<\/h2>/);
});

test('no "account & devices" row on any settings page (owner 12-31): the trunk page is the way to /account', () => {
  for (const f of ['app/settings/page.tsx', 'app/roots/[root]/settings/page.tsx']) {
    assert.doesNotMatch(read(f), /account-link|href="\/account|account (&amp;|&|and) devices/, f);
  }
  // the way that stays: the roots sheet's trunk key → /trunk, whose page links /account
  assert.match(read('components/roots-sheet.tsx'), /trunkHref\(/);
  assert.match(read('../frontend/trunk/devices.html'), /href="\/account"/);
});

test('rev 3.1 P2: every settings header is the title only — no a, no button, no roots key', () => {
  for (const f of ['app/settings/page.tsx', 'app/roots/[root]/settings/page.tsx']) {
    const s = read(f);
    const head = s.slice(s.indexOf('<header'), s.indexOf('</header>'));
    assert.ok(head.length > 20, f);
    assert.doesNotMatch(head, /<a\b|<Link|<button|RootsKey|MoreKey/, f);
    assert.doesNotMatch(s, /RootsKey|settings-back/, f);
  }
  const body = read('components/app/session-settings.tsx');
  const head = body.slice(body.indexOf('<header'), body.indexOf('</header>'));
  assert.doesNotMatch(head, /<a\b|<Link|<button/);
});

test('M13: a theme is a card in the shape of today\'s world card — picture, name, one line, six swatches, "current" — for yggdrasil and for a pack', () => {
  const card = read('components/skin/theme-card.tsx');
  assert.match(card, /className="oz-world"/);
  assert.match(card, /<b[\s\S]*?>\s*\{id\}\s*<\/b>/);
  for (const part of ['<small', 'className="sw6"', 'className="cur">current']) assert.ok(card.includes(part), part);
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

test('MAIN: its settings are the last block of the root\'s page (one component for both), and its old address replaces itself with that page at #main', () => {
  const blk = read('components/app/main-block.tsx');
  assert.match(blk, /id="main"/);
  assert.match(blk, /<h2>MAIN<\/h2>/);
  assert.match(blk, /<SessionSettings slug=\{slug\} embedded \/>/);
  assert.match(read('app/settings/page.tsx'), /<MainBlock slug="main" \/>/);
  // by the root's name, never its id (12-26 sigyn, thor): home titles a root's MAIN by the name it wears
  assert.match(read('app/roots/[root]/settings/page.tsx'), /<MainBlock\s+key=\{rootName\}\s+slug=\{isHome \? 'main' : proxySlug\(rootName\)\}[^\n]*\n\s+gone=\{!reachable\}\s+\/>/);
  const s = read('app/session/[slug]/settings/page.tsx');
  assert.match(s, /router\.replace\('\/settings#main'\)/);
  assert.match(s, /rootHref\(root, rows, '\/settings'\) \+ '#main'/);
  assert.doesNotMatch(s, /root-settings-link|· settings ›/);
});

test('M10: /trunk never wears a skin: the provider is off there', () => {
  assert.match(read('components/skin/skin-provider.tsx'), /NO_SKIN = .*\(pair\|login\|trunk\|/);
});
