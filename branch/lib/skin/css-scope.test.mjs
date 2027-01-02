// CSS leak sweep (skins diff d816ce74..head): every selector the skins work added to brand.css is either scoped under a
// skin / UI-set root, or sits in the explicit allow-list below WITH its reason. A new bare selector fails this test —
// that is how a bare `.oz-chip` once leaked onto the app's listen chip and file chips with the skins flag off.
//
// The skins diff touched exactly one stylesheet with new rules (styles/brand.css, a pure append from the "§ skins" marker
// on); tokens.css only changed its header comment. So: (1) the part of brand.css BEFORE the marker is pinned by a hash
// (changing it on purpose means updating the hash here, consciously); (2) every rule after the marker is checked;
// (3) no component / page opens a <style> block or builds a stylesheet at run time except the listed, older ones.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // branch/
const MARKER = '/* § skins (ygg-skin/1 §5)';
// sha256 of brand.css up to the marker (= the file at d816ce74, before skins, plus the six model-tag lines of tree-next dd45b1cc and the hands-free mute key's of 0680046d, minus the
// "mic off" over a skin's dock, gone with hands-free B, 12-26)
// 12-26: `.oz-film iframe` became `.oz-film > iframe` (the film's own frame only: it hid the figure on a root's tile, c355fd06)
// 12-30: the sessions page's swipe and sections (.oz-zone.keep, .oz-closed.all, .oz-sec, .oz-hint, .oz-by, 5d930335): the plain app's own rules
const BASE_SHA = '4d5882c6896247d96bd4f0b345e7b7cbee9f8774252fbbaf8f506d09218c3335';

/** a selector is scoped when it can only match under a skin / UI-set root or inside a tile's own body */
const SCOPE = [
  /\[data-ui[=\]~|^$*]/,
  /\[data-skin[-=\]]/,
  /\[data-tile-ui[=\]]/,
  /\.oz-tile-body\b/,
];

/** selector → why it is global. Exact strings (whitespace-normalised), one per comma-part. */
const GLOBAL = {
  // ── the header and ⋮ (H7 ruled: one header, app-wide, flag off too — same shape in plain; a set only dresses it)
  '.oz-head .oz-hl': 'H7 header: left key group',
  '.oz-head .oz-hk': 'H7 header: right key group',
  '.oz-head2': 'H7 header: the one header row (class only on that header)',
  '.oz-head2 > .oz-slug': 'H7 header: the title takes the room between the key groups',
  '.oz-sessions-key': 'H7 header: the sessions icon (class only on that key)',
  '.oz-bar': 'H7 ⋮ bar (rev 2.9 B4): the plain bar, flag off too; class only on that nav',
  '.oz-bar .oz-k': 'H7 ⋮ bar: its keys',
  '.oz-bar .oz-ic': 'H7 ⋮ bar: its icons',
  // ── a key that waits (owner 12-28): the class is only on a "hear it" key in settings, from the tap to the first sound
  '.oz-k.wait': 'hear it: its key while the voice is being made',
  '.oz-k.wait::after': 'hear it: the line that moves along that key',
  // ── why a root is slow or stale: a pill on the roots page in every look, plain too. The classes are only on its own button and
  //    line, `data-why` only on the <li> that carries them (components/roots-sheet.tsx); without a reason to tell none of it exists
  '.oz-tiles > li[data-why]': 'why slow / stale: the tile that carries the pill is a column, not a fixed square',
  '.oz-tiles > li[data-why] > .oz-row.oz-sq': 'why slow / stale: that tile keeps its square as a minimum height',
  '.oz-why': 'why slow / stale: the pill (class only on that button)',
  '.oz-why > span': 'why slow / stale: what is drawn of the pill',
  ".oz-why[data-kind='stale'] > span": 'why slow / stale: the grey pill of a stale root',
  '.oz-why:focus-visible': 'why slow / stale: its focus ring is on the drawn part',
  '.oz-why:focus-visible > span': 'why slow / stale: that focus ring',
  '.oz-why-line': 'why slow / stale: the tapped line under the tile (class only on that line)',
  ".oz-tiles > li[data-why='stale'] > .oz-why-line": 'why slow / stale: that line on a stale root',
  // ── hands-free B (owner 12-26): the line under the figure; the class is only on that element, which exists only while a skin is worn
  '.oz-freeline': 'hands-free B: the line under the figure',
  '.oz-freeline.card': 'hands-free B: the line as the button that opens the speech card',
  '.oz-freeline .w': 'hands-free B: its words, cut with …',
  '.oz-freeline .w b': 'hands-free B: its dot',
  '.oz-freeline .w b.on': 'hands-free B: its dot while MAIN works',
  '.oz-freeline .s': 'hands-free B: the seconds MAIN has worked',
  '.oz-freeline .oz-caption': 'hands-free B: the spoken sentence, two lines at most',
  // ── slice H: the edit mode of the header (classes only the markup this slice adds carries; `[data-hedit]` is put on the header and the bar by a long press, which exists only while the device has not turned skins off)
  'html[data-hdr-wait] .oz-head2 > div > .oz-k': 'slice H: the header keys wait, unseen, for this device\'s own layout (the pre-paint script puts the mark only when one is stored)',
  '.oz-hkw': 'slice H edit mode: the wrapper a key gets while editing (class only on that span)',
  '.oz-hkw[data-dragging]': 'slice H edit mode: the key being dragged',
  '.oz-hkw > .oz-k': 'slice H edit mode: a key in edit mode does not navigate (inside the edit wrapper only)',
  '.oz-hx': 'slice H edit mode: the × badge (class only on that button)',
  '.oz-hx::after': 'slice H edit mode: the × badge\'s larger tap area',
  '.oz-hplus': 'slice H edit mode: the dashed "+" slot (class only on that button)',
  '.oz-hslot': 'slice H edit mode: the live drop slot (class only on that span)',
  '.oz-bar[data-hedit]': 'slice H edit mode: row 2 while editing (the attribute exists only in edit mode)',
  '.oz-bar[data-hedit] .oz-k': 'slice H edit mode: row 2 keys while editing',
  '.oz-hkw:nth-child(odd) > .oz-k': 'slice H edit mode: the keys tilt (inside the edit wrapper only)',
  '.oz-hkw:nth-child(even) > .oz-k': 'slice H edit mode: the keys tilt (inside the edit wrapper only)',
  '.oz-hkw[data-dragging] > .oz-k': 'slice H edit mode: the lifted key under the finger',
  '.oz-hkw[data-dragging]::before': 'slice H edit mode: the empty place the dragged key came from',
  '.oz-head[data-hedit] .oz-k.oz-hdone': 'slice H edit mode: the filled ✓ (under data-hedit only)',
  '.oz-head[data-hedit] ~ :not(.oz-bar):not(.oz-htray)': 'slice H edit mode: the page under the two rows steps back (under data-hedit only)',
  '.oz-htray-grab': 'slice H edit mode: the tray\'s handle',
  '.oz-htray-ic': 'slice H edit mode: a tray key\'s icon box',
  '.oz-hshake': 'slice H edit mode: a refused drop shakes its row (class put on in edit mode only)',
  '.oz-htray': 'slice H edit mode: the bottom tray (class only on that dialog)',
  '.oz-htray-h': 'slice H edit mode: the tray\'s title',
  '.oz-htray-none': 'slice H edit mode: the tray\'s empty line',
  '.oz-htray-list': 'slice H edit mode: the tray\'s keys',
  '.oz-htray-key': 'slice H edit mode: a tray key',
  '.oz-htray-reset': 'slice H edit mode: "back to the skin\'s layout"',
  '.oz-htray-reset:disabled': 'slice H edit mode: "back to the skin\'s layout" when nothing differs',
  '.oz-htray-close': 'slice H edit mode: the tray\'s close key',
  // ── classes that only the markup this diff added carries (no pre-existing element has them)
  '.oz-roots-sub': 'root list sub-line: <p> added with the root list (plain draws it too)',
  '.oz-role': 'role chip: rendered by RoleTag in the soft set only',
  // ── the root tiles (rev 2.8: every root a square, in every set, flag off too): classes only the root list's own elements carry
  '.oz-tiles': 'root list grid (the <ul> of the root list; plain draws it too)',
  '.oz-tiles > li': 'root list: the square cell (aspect-ratio 1)',
  '.oz-tiles > li.oz-tiles-wait': 'root list: the "…" line before the tree answers (not a tile)',
  '.oz-row.oz-sq': 'root tile: the square itself (class only on a root tile)',
  '.oz-row.oz-sq > .oz-r1': 'plain root tile: dot + state line',
  '.oz-row.oz-sq .oz-sq-name': 'plain root tile: the name',
  '.oz-row.oz-sq .oz-sq-mid': 'plain root tile: name block',
  '.oz-row.oz-sq > .oz-r2': 'plain root tile: os · running · skin word',
  '.oz-sq .oz-tile-face > .oz-skin-stage': 'root tile face frame (tile markup only)',
  // ── the hands-free A/B switch (duplex): class only on that chip, the same in every set
  '.oz-conv': 'classic | new chip on the hands-free dock: class only on that button',
  ".oz-conv [data-on='true']": 'the chip: the active word lit',
  '.oz-conv .bar': 'the chip: the divider between the two words',
  // ── apps (ygg-mod/1): classes only the apps markup carries — with no app on, offered or in the library none is drawn
  '.oz-app-ic': "apps: an app's icon (class only on that span)",
  '.oz-app-box': "apps: the icon box of an app row (only in apps markup)",
  '.oz-app-list': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-blk > .oz-app-list': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-row': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-row:last-child': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-row .nm': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-row .nm small': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-row .cv': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-app-note': 'apps: the field under the open release schedule (only in that markup)',
  '.oz-cfoot .oz-dock > .oz-k': 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  '.oz-cfoot .oz-ta::placeholder': 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  '.oz-cfoot p': 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  '.oz-cfoot p:empty': 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  ".oz-cfoot p[data-tone='bad']": 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  '.oz-cfoot p button': 'the comment foot: one line under an artifact and the release schedule (only in that markup)',
  'body:has(.oz-cfoot) .oz-pin': 'the comment foot says a fault of the pinned channel itself (only on a page with that foot)',
  '.oz-apps.oz-gone .oz-app-row': "apps D1/D2/D8: the rows of apps (only in apps markup; no app, no row)",
  '.oz-tgl': "apps D2: the on/off switch (class only on that button)",
  '.oz-tgl::after': "apps D2: the on/off switch (class only on that button)",
  '.oz-tgl i': "apps D2: the on/off switch (class only on that button)",
  ".oz-tgl[aria-checked='true']": "apps D2: the on/off switch (class only on that button)",
  ".oz-tgl[aria-checked='true'] i": "apps D2: the on/off switch (class only on that button)",
  '.oz-tgl:disabled': "apps D2: the on/off switch (class only on that button)",
  '.oz-app-crumb': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-blk > .oz-app-say': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-blk > .oz-app-ask': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-app-ask > .oz-k': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-blk > .oz-app-off': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-app-off > .oz-k': "apps D1/D8: the library's and the permissions page's own lines and keys",
  '.oz-app-scrim': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet .pq': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet .pw': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet .pbs': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet .pbs .oz-k': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app-sheet .pn': "apps D1C/D3/D11: bifrost's sheet (class only on that dialog)",
  '.oz-app': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  ".oz-app[data-state='dead']": "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-bar': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-bar small': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-tag': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-body': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-body > iframe': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-wait': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-dead': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-dead b': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-dead p': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-dead .pbs': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-abar': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-abar button': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  '.oz-app-abar + .oz-app': "apps D4/D9/D12: the app's page and its bars (only while an app is open)",
  'main:has(> .oz-app)': "apps D4/D7: only while an app page (.oz-app) is on the page: it takes the content area",
  'main:has(> .oz-app) > :not(.oz-head):not(.oz-bar):not(.oz-htray):not(.oz-app):not(.oz-app-abar)': "apps D4/D7: only while an app page (.oz-app) is on the page: it takes the content area",
  'body:has(main > .oz-app) .oz-roots': "apps D4/D7: only while an app page (.oz-app) is on the page: it takes the content area",
  '.oz-offer': "apps D1B/D1D: the offer card (class only on that card)",
  '.oz-offer .nm': "apps D1B/D1D: the offer card (class only on that card)",
  '.oz-offer .nm small': "apps D1B/D1D: the offer card (class only on that card)",
  '.oz-offer > .oz-k': "apps D1B/D1D: the offer card (class only on that card)",
  // ── permissions between roots + incognito: new elements, the same in every set unless a set's rule above dresses them
  '.oz-k.oz-inc.lit': 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  '.oz-k.oz-inc.lit:hover': 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  ".oz-k.oz-inc[aria-busy='true']": 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  ".oz-k.oz-inc[aria-pressed='mixed']": 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  '.oz-k.oz-inc-mark': 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  '.oz-perms-note': 'incognito: the key, the mark beside the name and its failed-save line (classes only those carry; all three sets)',
  '.oz-mist-sign': 'incognito: the tile sign (class only on that span)',
  '.oz table.oz-mx': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx th': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx thead th': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx thead th:first-child': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx tbody th': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx tbody th small': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-mx td': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-cell': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-cell[data-v='all']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-cell[data-v='yes']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-cell[data-v='own']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-cell[data-v='none']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-cell[data-changed]::after': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-cell[aria-expanded='true']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-cell:disabled': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-cell-open': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-cell-open h3': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-chips.oz-perm-chips button': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-chips.oz-perm-chips button.warn': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  ".oz-chips.oz-perm-chips button.warn[aria-pressed='true']": 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-perm-row': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-perm-row:last-child': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-perm-row .t': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-perm-row .e': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-perm-row .oz-subs.set': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-banner': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-banner .oz-ic': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-banner.bad': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-rule-word': 'permissions page: its table, chips, rows and banners (classes only that page and the settings row carry)',
  '.oz-inc-line': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-inc-line .e': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .who': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .keys': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .keys .oz-k': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .why': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .why a': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-file .bad': "artifacts page: an incognito root's line and one file's keys (classes only those carry)",
  '.oz-gone .oz-cell:disabled': 'permissions + one file: a root that is off is greyed once, by its block (classes only those carry)',
  '.oz-gone .oz-perm-row:disabled': 'permissions + one file: a root that is off is greyed once, by its block (classes only those carry)',
  '.oz-gone .oz-chips button:disabled': 'permissions + one file: a root that is off is greyed once, by its block (classes only those carry)',
  '.oz-file .keys.oz-gone .oz-k:disabled': 'permissions + one file: a root that is off is greyed once, by its block (classes only those carry)',
  // ── custom properties only: drawing nothing by themselves
  ':root':
    'declares --oz-round / --oz-cut-* (custom properties; nothing draws until a scoped rule reads them)',
};

/** strip comments, return [{sel, at}] for every rule (descending into @media / @supports) */
function rulesOf(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (s, at) => {
    let i = 0;
    while (i < s.length) {
      const o = s.indexOf('{', i);
      if (o < 0) break;
      const head = s.slice(i, o).trim();
      let depth = 1;
      let j = o + 1;
      while (j < s.length && depth) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
        j++;
      }
      const body = s.slice(o + 1, j - 1);
      if (head.startsWith('@')) {
        if (/^@(media|supports|layer|container)\b/.test(head)) walk(body, head);
      } else {
        let d = 0;
        let cur = '';
        const parts = [];
        for (const ch of head) {
          if (ch === '(' || ch === '[') d++;
          if (ch === ')' || ch === ']') d--;
          if (ch === ',' && !d) (parts.push(cur), (cur = ''));
          else cur += ch;
        }
        parts.push(cur);
        for (const p of parts) out.push({ sel: p.replace(/\s+/g, ' ').trim(), at });
      }
      i = j;
    }
  };
  walk(css, '');
  return out;
}

const brand = readFileSync(join(root, 'styles/brand.css'), 'utf8');
const cut = brand.indexOf(MARKER);

test('css-scope: brand.css carries the skins marker, and the part before it is the one skins started from', () => {
  assert.ok(cut > 0, 'the "§ skins" marker is missing from styles/brand.css');
  const sha = createHash('sha256').update(brand.slice(0, cut)).digest('hex');
  assert.equal(
    sha,
    BASE_SHA,
    'brand.css before the skins marker changed: a rule was edited or added up there — put new rules after the marker (scoped or allow-listed) or update the hash on purpose'
  );
});

test('css-scope: every selector added after the marker is scoped under a skin / UI-set root, or allow-listed with a reason', () => {
  const rules = rulesOf(brand.slice(cut));
  assert.ok(rules.length > 100, `parsed only ${rules.length} rules`);
  const bare = rules.filter(({ sel }) => !SCOPE.some((re) => re.test(sel)) && !(sel in GLOBAL));
  assert.deepEqual(
    bare.map((r) => r.sel),
    [],
    'bare selector(s) in the skins part of brand.css: scope them under html[data-ui=…] / [data-skin-main] / .oz-tile-body, or add them to GLOBAL with the reason they must be global'
  );
});

test('css-scope: the allow-list holds no dead entry (every listed selector is still in the stylesheet)', () => {
  const have = new Set(rulesOf(brand.slice(cut)).map((r) => r.sel));
  const dead = Object.keys(GLOBAL).filter((s) => !have.has(s));
  assert.deepEqual(dead, [], 'allow-listed selectors that no longer exist: remove them');
});

test('css-scope: no component or page opens a <style> block or builds a stylesheet at run time (only the older, listed ones)', () => {
  const OLD = { 'components/tree-door.tsx': 'older than skins, not in the skins diff' };
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (n === 'node_modules' || n === '.next' || n.startsWith('.') || p === join(root, 'app/api'))
        continue; // app/api + lib/ render artifact HTML, not the app's own UI
      if (statSync(p).isDirectory()) walk(p);
      else if (
        /\.(tsx|ts|jsx|js|mjs)$/.test(n) &&
        !/\.test\.mjs$/.test(n) &&
        !/\.spec\.ts$/.test(n)
      ) {
        const src = readFileSync(p, 'utf8');
        if (
          /<style[\s>]|createGlobalStyle|styled\.|styled\(|insertRule\(|adoptedStyleSheets|createElement\(['"]style['"]\)/.test(
            src
          )
        )
          hits.push(p.slice(root.length + 1));
      }
    }
  };
  for (const d of ['components', 'app']) walk(join(root, d));
  assert.deepEqual(
    hits.filter((h) => !(h in OLD)),
    [],
    'a component opens its own stylesheet: put the rule in brand.css, scoped'
  );
});
