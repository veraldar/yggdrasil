// ygg-skin/1 pack rules — hash (spec §2.2), manifest, theme, words, choice, run lines.
// Run: node --test lib/skin/pack.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`../${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec.startsWith('./') && !spec.includes('.', 2) && ctx.parentURL?.includes('/lib/skin/'))
      return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const P = { ...(await import('./pack.ts')), ...(await import('./pack-hash.ts')) };
const C = await import('./choice.ts');
const R = await import('./run-lines.ts');

const SHA = 'a'.repeat(64);
const mf = (o = {}) => ({
  id: 'blob',
  name: 'Blob',
  version: '1.0.0',
  interface: '>=1.0 <2',
  kind: 'drawn',
  slots: ['presence', 'home'],
  looks: ['mochi', 'deep'],
  themes: ['well-day', 'well-night'],
  default: 'well-day',
  words: 'words.json',
  preview: 'preview.webp',
  voice: { mochi: { voice: 'af_heart', speed: 1.05 }, deep: { voice: 'am_onyx', speed: 9 } },
  channels: ['state'],
  poses: ['idle'],
  ...o,
});

test('pack id (spec §2.2): sha256 of PACK.sha256 — `<sha256>␣␣<path>` lines sorted bytewise; a hand-made vector', () => {
  const a = Buffer.from('A');
  const b = Buffer.from('B');
  const text = `${P.sha256hex(a)}  a.txt\n${P.sha256hex(b)}  b.txt\n`;
  assert.equal(
    P.sumsText([
      ['b.txt', b],
      ['a.txt', a],
    ]),
    text
  );
  assert.equal(
    P.packId([
      ['b.txt', b],
      ['a.txt', a],
    ]),
    P.sha256hex(text)
  );
  assert.notEqual(
    P.packId([
      ['a.txt', a],
      ['b.txt', Buffer.from('C')],
    ]),
    P.packId([
      ['a.txt', a],
      ['b.txt', b],
    ])
  );
  // bytewise: "-" before "/", uppercase before lowercase
  assert.deepEqual(
    [
      ...P.parseSums(
        P.sumsText([
          ['b', a],
          ['a/b', a],
          ['a-b', a],
          ['B', a],
        ])
      ).keys(),
    ],
    ['B', 'a-b', 'a/b', 'b']
  );
});

test('PACK.sha256 text: refused when a line is not `<64 hex>␣␣<path>`, or paths repeat / are out of order', () => {
  const h = 'a'.repeat(64);
  assert.ok(P.parseSums(`${h}  a\n${h}  b\n`));
  assert.equal(P.parseSums(`${h}  b\n${h}  a\n`), null);
  assert.equal(P.parseSums(`${h}  a\n${h}  a\n`), null);
  assert.equal(P.parseSums(`${h} a\n`), null);
  assert.equal(P.parseSums(`${h}  a`), null);
  assert.equal(P.parseSums('nope\n'), null);
});

// the interface repo's vectors (kit/fixtures/hash-vectors.json) when a checkout is given: YGG_SKIN_KIT=<ygg-skin>/kit
const kit = process.env.YGG_SKIN_KIT;
const vec =
  kit && existsSync(`${kit}/fixtures/hash-vectors.json`)
    ? `${kit}/fixtures/hash-vectors.json`
    : null;
test(
  'pack id agrees with the kit vectors',
  { skip: vec ? false : 'set YGG_SKIN_KIT to a ygg-skin/kit checkout' },
  () => {
    const doc = JSON.parse(readFileSync(vec, 'utf8'));
    assert.ok(doc.vectors.length > 0);
    for (const v of doc.vectors) {
      const entries = Object.entries(v.files).map(([p, c]) => [
        p,
        c.b64 !== undefined ? Buffer.from(c.b64, 'base64') : Buffer.from(c.text, 'utf8'),
      ]);
      assert.equal(P.sumsText(entries), v.text, v.name);
      assert.equal(P.packId(entries), v.id, v.name);
    }
  }
);

test('stage files are named by their slot and kind; a plain skin has none', () => {
  assert.equal(P.stagePath('drawn', 'presence'), 'stage/presence.html');
  assert.equal(P.stagePath('live', 'main'), 'stage/main.live.html');
  const m = P.parseManifest(JSON.stringify(mf()));
  assert.ok(P.hasSlot(m, 'home') && !P.hasSlot(m, 'main'));
  const plain = P.parseManifest(JSON.stringify(mf({ kind: 'plain', slots: [], looks: [] })));
  assert.ok(!P.hasSlot(plain, 'presence'));
});

test('manifest: what the host needs, nothing it cannot wear', () => {
  const m = P.parseManifest(JSON.stringify(mf()));
  assert.equal(m.id, 'blob');
  assert.equal(m.kind, 'drawn');
  assert.deepEqual(m.looks, ['mochi', 'deep']);
  assert.deepEqual(m.themes, ['well-day', 'well-night']);
  assert.equal(m.default, 'well-day');
  assert.equal(P.parseManifest('{nope'), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ kind: 'weird' }))), null);
  assert.equal(
    P.parseManifest(JSON.stringify(mf({ slots: [] }))),
    null,
    'a stage skin names its slots'
  );
  assert.equal(
    P.parseManifest(JSON.stringify(mf({ kind: 'plain' }))),
    null,
    'a plain skin has none'
  );
  assert.equal(P.parseManifest(JSON.stringify(mf({ slots: ['dock'] }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ default: 'nope' }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ id: 'A' }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ words: '../x.json' }))), null);
  assert.equal(
    P.parseManifest(JSON.stringify(mf({ recede: true }))).recede,
    false,
    'recede only with a main slot'
  );
  assert.equal(
    P.parseManifest(JSON.stringify(mf({ slots: ['main'], kind: 'live', recede: true }))).recede,
    true
  );
});

test('look and theme: the chosen one if the pack has it, else the first / the default; voice per look (speed bounded)', () => {
  const m = P.parseManifest(JSON.stringify(mf()));
  assert.equal(P.lookOf(m, 'deep'), 'deep');
  assert.equal(P.lookOf(m, 'nope'), 'mochi');
  assert.equal(P.lookOf(m, ''), 'mochi');
  assert.equal(P.themeOf(m, 'well-night'), 'well-night');
  assert.equal(P.themeOf(m, 'nope'), 'well-day');
  assert.equal(P.themeOf({ themes: [], default: undefined }, ''), null);
  assert.deepEqual(P.voiceOf(m, 'mochi'), { voice: 'af_heart', speed: 1.05 });
  assert.deepEqual(P.voiceOf(m, 'deep'), { voice: 'am_onyx' }, 'a speed out of 0.5..2 is dropped');
  assert.equal(P.voiceOf(m, 'zzz'), null);
  assert.equal(P.voiceOf(null, 'mochi'), null);
});

const THEME = (o = {}) => ({
  id: 'drift',
  desc: 'x',
  scheme: 'light',
  tone: 'calm',
  tokens: {
    bg: '#e6e0f6',
    surface: '#f4f1fc',
    'surface-hover': '#ece6fa',
    border: 'rgba(36,29,69,.18)',
    text: '#241d45',
    dim: '#625b80',
    success: '#1f6f6a',
    active: '#845710',
    danger: '#a3354f',
    info: '#3e56a0',
    rule: 'dotted',
    tick: 0,
    ...o,
  },
});
test("theme (data, spec §6): ten colours, a rule and a tick → the app's --oz-* properties; anything else refuses the theme", () => {
  const t = P.cleanTheme(THEME(), 'drift');
  assert.equal(t.scheme, 'light');
  assert.equal(t.vars['--oz-bg'], '#e6e0f6');
  assert.equal(t.vars['--oz-surface-hover'], '#ece6fa');
  assert.equal(t.vars['--oz-rule'], 'dotted');
  assert.equal(t.vars['--oz-tick'], '0');
  assert.equal(Object.keys(t.vars).length, 12);
  assert.equal(P.cleanTheme(THEME({ bg: 'url(https://x/y.png)' })), null);
  assert.equal(P.cleanTheme(THEME({ bg: 'red; background: url(x)' })), null);
  assert.equal(P.cleanTheme(THEME({ rule: 'wavy' })), null);
  assert.equal(P.cleanTheme(THEME({ tick: 2 })), null);
  assert.equal(P.cleanTheme({ ...THEME(), scheme: 'sepia' }), null);
  assert.equal(P.cleanTheme(THEME(), 'other'), null, 'the id is the file name');
  assert.equal(P.cleanTheme([]), null);
  assert.equal(P.cleanTheme(null), null);
});

test('words: only keys the host knows, plain text', () => {
  const keys = ['composer.placeholder', 'state.working'];
  assert.deepEqual(
    P.cleanWords(
      { 'composer.placeholder': 'say it…', 'state.working': '<b>busy</b>\n', 'nope.key': 'x' },
      keys
    ),
    {
      'composer.placeholder': 'say it…',
      'state.working': 'b busy /b',
    }
  );
  assert.equal(P.cleanWords({ 'nope.key': 'x' }, keys), null);
  assert.equal(P.cleanWords({ 'state.working': 'x'.repeat(41) }, keys), null);
});

test("a root's skin choice is read like its theme: from the tree, per root; the built-in is no skin to load", () => {
  assert.deepEqual(
    C.readSkinChoice({ id: 'blob', sha256: SHA, look: 'deep', theme: 'well-night' }),
    { id: 'blob', sha256: SHA, look: 'deep', theme: 'well-night' }
  );
  assert.deepEqual(C.readSkinChoice({ id: 'blob', sha256: SHA, look: null, theme: null }), {
    id: 'blob',
    sha256: SHA,
    look: '',
    theme: '',
  });
  assert.equal(
    C.readSkinChoice({ id: 'yggdrasil', sha256: SHA, look: null, theme: 'aether' }),
    null
  );
  assert.equal(C.readSkinChoice({ id: 'blob', sha256: 'zz', look: 'deep' }), null);
  assert.equal(C.readSkinChoice(null), null);
  assert.equal(C.readSkinChoice({ id: '../x', sha256: SHA }), null);
  const tree = {
    home: {
      name: 'omarchy',
      skin: { id: 'blob', sha256: SHA, look: 'mochi' },
      skin_rev: 2,
      caps: { skins: 1, delegating: true, error: true, fileIn: true, fileOut: false },
    },
    roots: [
      {
        id: 'lab',
        name: 'lab',
        skin: { id: 'yggdrasil', sha256: SHA, theme: 'drift' },
        skin_rev: 1,
      },
      { id: 'box', skin: { id: 'vanta', sha256: 'b'.repeat(64), look: '' } },
    ],
  };
  assert.equal(C.skinInTree(tree, null).choice.id, 'blob');
  assert.equal(C.skinInTree(tree, 'omarchy').choice.id, 'blob');
  assert.equal(C.skinInTree(tree, 'omarchy').caps.fileOut, false);
  assert.equal(C.skinInTree(tree, 'lab').choice, null);
  assert.equal(C.skinInTree(tree, 'box').choice.id, 'vanta');
  assert.equal(C.skinInTree(tree, 'nowhere').choice, null);
  assert.equal(C.skinInTree(undefined, null).choice, null);
});

test('run-event lines: tree|, file|in|, file|out|; anything else is ignored', () => {
  assert.deepEqual(R.parseRunLine('tree|{"subs":2,"needs":1}'), {
    kind: 'tree',
    subs: 2,
    needs: 1,
  });
  assert.deepEqual(R.parseRunLine('file|in|photo.png'), {
    kind: 'file',
    dir: 'in',
    name: 'photo.png',
  });
  assert.deepEqual(R.parseRunLine('file|out|a|b.html'), {
    kind: 'file',
    dir: 'out',
    name: 'a|b.html',
  });
  for (const bad of [
    'hb',
    'idle',
    'step',
    'error|x',
    'tree|',
    'tree|{"subs":"2"}',
    'tree|{nope',
    'file|up|x',
    'future|1',
    '',
    'tree|{"subs":-1,"needs":0}',
  ])
    assert.equal(R.parseRunLine(bad), null, bad);
  R.resetRunSignals();
  assert.equal(R.runSignals().treeLive, false);
  assert.equal(R.feedRunLine('hb'), false);
  assert.equal(R.feedRunLine('tree|{"subs":3,"needs":0}'), true);
  assert.deepEqual([R.runSignals().treeLive, R.runSignals().subs], [true, 3]);
  R.feedRunLine('file|out|x');
  R.feedRunLine('file|out|y');
  R.feedRunLine('file|in|z');
  assert.deepEqual([R.runSignals().filesOut, R.runSignals().filesIn], [2, 1]);
  R.resetRunSignals();
  assert.equal(R.runSignals().subs, 0);
});

test("the brain's run.line event on /event → { sid, line }; anything that could break the stream is refused", () => {
  const ev = (o) => `event: message\ndata: ${JSON.stringify(o)}`;
  const ok = ev({
    type: 'run.line',
    properties: { sid: 'ses_abc123', line: 'tree|{"subs":1,"needs":0}' },
  });
  assert.deepEqual(R.runLineOfEvent(ok), { sid: 'ses_abc123', line: 'tree|{"subs":1,"needs":0}' });
  assert.deepEqual(
    R.runLineOfEvent(
      `data: ${JSON.stringify({ type: 'run.line', properties: { sid: 'ses_x', line: 'error|nope' } })}`
    ),
    { sid: 'ses_x', line: 'error|nope' }
  );
  for (const bad of [
    ev({ type: 'session.idle', properties: { sessionID: 'ses_abc' } }),
    ev({ type: 'run.line', properties: { sid: 'not-a-session', line: 'x' } }),
    ev({ type: 'run.line', properties: { sid: 'ses_a', line: 'two\nlines' } }),
    ev({ type: 'run.line', properties: { sid: 'ses_a', line: 'x'.repeat(601) } }),
    ev({ type: 'run.line', properties: { sid: 'ses_a' } }),
    'data: {"type":"run.line", broken',
    '',
  ])
    assert.equal(R.runLineOfEvent(bad), null, bad.slice(0, 60));
});

test("a root's counts (GET /root): MAIN, sub-sessions working, cards asking", () => {
  assert.deepEqual(C.readCounts({ main: 'ses_m', subs: 2, needs: 1 }), {
    main: 'ses_m',
    subs: 2,
    needs: 1,
  });
  assert.deepEqual(C.readCounts({ main: null, subs: -1, needs: 'x' }), {
    main: null,
    subs: 0,
    needs: 0,
  });
  assert.equal(C.readCounts(null), null);
  const tree = {
    home: { name: 'h', counts: { main: 'ses_m', subs: 3, needs: 0 } },
    roots: [{ id: 'lab', counts: { subs: 9 } }],
  };
  assert.equal(C.skinInTree(tree, null).counts.subs, 3);
  assert.equal(C.skinInTree(tree, 'lab').counts, null, "only home's MAIN has a presence");
});

test('manifest flow (rev 4): list by default, main needs the main slot, anything else refuses the pack', () => {
  const base = { id: 'f-skin', kind: 'live', slots: ['main'], looks: ['one'], themes: [] };
  assert.equal(P.parseManifest(JSON.stringify(base)).flow, 'list');
  assert.equal(P.parseManifest(JSON.stringify({ ...base, flow: 'main' })).flow, 'main');
  assert.equal(
    P.parseManifest(JSON.stringify({ ...base, flow: 'main', slots: ['presence'] })),
    null
  );
  assert.equal(P.parseManifest(JSON.stringify({ ...base, flow: { main: true } })), null);
  assert.equal(P.parseManifest(JSON.stringify({ ...base, flow: 'portrait' })), null);
});

test('the root list names a worn skin by its display name, not its id (addendum 13 A: "skin Mochi", never "skin blob")', () => {
  const c = { id: 'blob', sha256: SHA, look: '', theme: '' };
  const installed = [
    { id: 'other', sha256: 'b'.repeat(64), name: 'Other' },
    { id: 'blob', sha256: SHA, name: 'Mochi' },
  ];
  assert.equal(C.skinDisplayName(c, installed), 'Mochi');
  // another version of the same id installed: the id still names it
  assert.equal(C.skinDisplayName({ ...c, sha256: 'c'.repeat(64) }, installed), 'Mochi');
  // the same hash wins over the same id
  assert.equal(
    C.skinDisplayName(c, [{ id: 'blob', sha256: 'd'.repeat(64), name: 'Old' }, ...installed]),
    'Mochi'
  );
  // not installed here / library not heard / name not plain text: the id
  assert.equal(C.skinDisplayName(c, []), 'blob');
  assert.equal(C.skinDisplayName(c, null), 'blob');
  assert.equal(C.skinDisplayName(c, [{ id: 'blob', sha256: SHA, name: '<b>x</b>' }]), 'blob');
  assert.equal(C.skinDisplayName(c, [{ id: 'blob', sha256: SHA }]), 'blob');
});

test('a stored theme the worn pack does not have is worn as its default (spec §6): a root storing well-day on Mochi 1.3 wears mochi-day', () => {
  // Mochi 1.3 renamed its themes outright (no aliases: skins never shipped, so no root stores them — lead ruling 12-23)
  const m13 = P.parseManifest(
    JSON.stringify(
      mf({ version: '1.3.0', themes: ['mochi-day', 'mochi-night'], default: 'mochi-day' })
    )
  );
  const stored = C.readSkinChoice({ id: 'blob', sha256: SHA, look: 'mochi', theme: 'well-day' });
  assert.equal(
    stored.theme,
    'well-day',
    'the choice keeps what the root stored (nothing is migrated)'
  );
  assert.equal(
    P.themeOf(m13, stored.theme),
    'mochi-day',
    'well-day is not in Mochi 1.3: worn as its default'
  );
  assert.equal(P.themeOf(m13, 'well-night'), 'mochi-day');
  assert.equal(
    P.themeOf(m13, 'mochi-night'),
    'mochi-night',
    'a theme the pack has is worn as chosen'
  );
  assert.equal(P.themeOf(m13, null), 'mochi-day');
  // the picker marks its card from the same rule (components/skin/skin-picker.tsx PackRow `chosen`)
  const picker = readFileSync(
    new URL('../../components/skin/skin-picker.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(
    /themeOf\(\{ themes, default: s\.default \?\? undefined \}, sel\)/.test(picker),
    'the card on is the one the worn rule picks for a stale stored id'
  );
});

test('themeOf rule (a): stored id the pack has; else the default when its scheme fits the device; else the first theme of the device scheme; else the default', () => {
  const m = { themes: ['mochi-night', 'mochi-day'], default: 'mochi-day' }; // night listed first, default is the day theme
  const sc = { 'mochi-night': 'dark', 'mochi-day': 'light' };
  // 1. a stored id the pack has wins, even against the device
  assert.equal(P.themeOf(m, 'mochi-night', 'light', sc), 'mochi-night');
  assert.equal(P.themeOf(m, 'mochi-day', 'dark', sc), 'mochi-day');
  // 2. stored null / lost id, default fits the device → the default
  assert.equal(P.themeOf(m, null, 'light', sc), 'mochi-day');
  assert.equal(P.themeOf(m, 'well-night', 'light', sc), 'mochi-day');
  // 2b. the default fits but is not the first of its scheme → still the default (Vanta's order: vanta, ember; a pack may list another first)
  const second = { themes: ['x-night', 'y-night'], default: 'y-night' };
  assert.equal(P.themeOf(second, null, 'dark', { 'x-night': 'dark', 'y-night': 'dark' }), 'y-night');
  // 3. the default does not fit → the first theme of the device's scheme, in `themes` order
  assert.equal(P.themeOf(m, null, 'dark', sc), 'mochi-night');
  const wide = { themes: ['a-day', 'b-night', 'c-night'], default: 'a-day' };
  assert.equal(
    P.themeOf(wide, null, 'dark', { 'a-day': 'light', 'b-night': 'dark', 'c-night': 'dark' }),
    'b-night'
  );
  // 4. nothing of the device's scheme (Vanta: both dark, phone light) → the default
  const v = { themes: ['vanta', 'ember'], default: 'vanta' };
  assert.equal(P.themeOf(v, null, 'light', { vanta: 'dark', ember: 'dark' }), 'vanta');
  assert.equal(P.themeOf(v, 'ember', 'light', { vanta: 'dark', ember: 'dark' }), 'ember');
  // 5. the device or the theme files are not known yet: the old answer (stored id, else the default); no themes: none
  assert.equal(P.themeOf(m, null), 'mochi-day');
  assert.equal(P.themeOf(m, null, 'dark', null), 'mochi-day');
  assert.equal(P.themeOf(m, null, null, sc), 'mochi-day');
  assert.equal(P.themeOf({ themes: [], default: undefined }, null, 'dark', {}), null);
});

test('per-skin themes: a store reducer that touches only that skin\'s entry (null = as the phone), never yggdrasil\'s world', () => {
  const none = C.readSkinThemes(undefined);
  assert.deepEqual(none, {});
  const a = C.withSkinTheme(none, 'blob', 'mochi-night');
  assert.deepEqual(a, { blob: 'mochi-night' });
  const b = C.withSkinTheme(a, 'vanta', 'ember');
  assert.deepEqual(b, { blob: 'mochi-night', vanta: 'ember' });
  // wearing Mochi as the phone clears only Mochi's entry value
  assert.deepEqual(C.withSkinTheme(b, 'blob', null), { blob: null, vanta: 'ember' });
  // the reducer returns a new object; yggdrasil has no entry (its theme is the world)
  assert.notEqual(C.withSkinTheme(b, 'vanta', 'ember'), b);
  assert.deepEqual(C.withSkinTheme(b, 'yggdrasil', 'terminus'), b);
  // what the brain says is untrusted: junk keys and values are dropped, null is kept
  assert.deepEqual(
    C.readSkinThemes({ blob: null, vanta: 'ember', yggdrasil: 'aether', '../x': 'a', bad: 7, up: 'Up' }),
    { blob: null, vanta: 'ember' }
  );
  assert.deepEqual(C.readSkinThemes([1, 2]), {});
  // the tree's row carries them
  const t = { home: { name: 'h', skin_themes: { blob: 'mochi-day' } }, roots: [{ id: 'lab', skin_themes: { vanta: null } }] };
  assert.deepEqual(C.skinInTree(t, null).themes, { blob: 'mochi-day' });
  assert.deepEqual(C.skinInTree(t, 'lab').themes, { vanta: null });
  assert.deepEqual(C.skinInTree(t, 'nope').themes, {});
});
