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
// sha256 of brand.css up to the marker (= the file at d816ce74, before skins, plus the six model-tag lines of tree-next dd45b1cc
// and the seven lines of the hands-free mute key, 0680046d: .oz-k.mute, .oz-pill.strip.muted, .oz-bars.flat, .oz-micoff — the app's own dock, skin or not)
const BASE_SHA = '3eb17b0bec2eaebc17eb8a8d7e1317992127621ec335628214c0ee6829323d87';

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
  // ── classes that only the markup this diff added carries (no pre-existing element has them)
  '.oz-roots-sub': 'root list sub-line: <p> added with the root list (plain draws it too)',
  '.oz-listhead': 'session-list header (H7, plain too): class only on that header',
  '.oz-listhead .oz-listtitle': 'session-list header: title block',
  '.oz-listhead .oz-listtitle .t': 'session-list header: title',
  '.oz-listhead .oz-listtitle .sub': 'session-list header: sub-line',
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
