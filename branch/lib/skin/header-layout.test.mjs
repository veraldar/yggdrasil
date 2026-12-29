// slice H: the editable header's layout reducer (move / remove / add / limits / unknown ids / corrupt entry / defaults)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[a-z]+$/.test(spec)) {
      try {
        return next(spec + '.ts', ctx);
      } catch {}
    }
    return next(spec, ctx);
  },
});
const L = await import(process.env.HDR_LAYOUT_SRC || './header-layout.ts');
const { defaultLayout, parseLayout, serializeLayout, shown, trayKeys, moveKey, removeKey, addKey, showsMore, storeKey, KEY_IDS, MAX_ROW1, dropIndex } = L;
const { HEADER_DEFAULT, LIST_DEFAULT } = await import('./header-default.ts');

const ALL = new Set(KEY_IDS);
const MAIN = new Set(['roots', 'artifacts', 'sessions', 'requests', 'refresh', 'search', 'log', 'context', 'incognito']);
const SESS = new Set([...MAIN].filter((x) => x !== 'sessions'));
const LIST = new Set(['roots', 'artifacts', 'requests', 'refresh']);
const mk = (row1, row2) => ({ v: 1, row1, row2 });

test('the defaults are the app\'s constants: a session starts from HEADER_DEFAULT (addendum 22 C1), a list from LIST_DEFAULT', () => {
  assert.deepEqual(defaultLayout('session'), mk(['roots', 'artifacts', 'search', 'sessions'], ['incognito', 'log', 'context']));
  assert.deepEqual(defaultLayout('session'), mk([...HEADER_DEFAULT.row1], [...HEADER_DEFAULT.row2]));
  assert.deepEqual(defaultLayout('list'), mk(['roots', 'requests', 'artifacts', 'refresh'], []));
  assert.deepEqual(defaultLayout('list'), mk([...LIST_DEFAULT.row1], [...LIST_DEFAULT.row2]));
  // a copy each time: editing one never changes the next, nor the constant
  const a = defaultLayout('list');
  a.row1.push('x');
  assert.equal(defaultLayout('list').row1.length, 4);
  assert.equal(LIST_DEFAULT.row1.length, 4);
});

test('the store key is per skin and kind', () => {
  assert.equal(storeKey('mochi', 'list'), 'ygg.hdr.mochi.list');
  assert.equal(storeKey('none', 'session'), 'ygg.hdr.none.session');
});

test('shown: the page\'s keys only — not-applicable skipped (kept in storage), each once, row 1 ≤ 4, row 2 ≤ 7', () => {
  const d = defaultLayout('session');
  assert.deepEqual(shown(d, MAIN), { row1: ['roots', 'artifacts', 'search', 'sessions'], row2: ['incognito', 'log', 'context'] });
  assert.deepEqual(shown(d, SESS), { row1: ['roots', 'artifacts', 'search'], row2: ['incognito', 'log', 'context'] });
  assert.deepEqual(shown(defaultLayout('list'), LIST), { row1: ['roots', 'requests', 'artifacts', 'refresh'], row2: [] });
  const dup = mk(['roots', 'roots', 'artifacts'], ['artifacts', 'log']);
  assert.deepEqual(shown(dup, ALL), { row1: ['roots', 'artifacts'], row2: ['log'] });
  const big = mk(['roots', 'artifacts', 'sessions', 'requests', 'refresh'], ['log', 'context', 'search']);
  assert.equal(shown(big, ALL).row1.length, 4);
  const big2 = mk([], ['roots', 'artifacts', 'sessions', 'requests', 'refresh', 'log', 'context', 'search']);
  assert.equal(shown(big2, ALL).row2.length, 7);
});

test('parse: a corrupt entry falls back to the default; unknown and repeated ids are handled', () => {
  const def = defaultLayout('session');
  for (const bad of [null, undefined, '', 'not json', '[]', '{}', '{"v":2,"row1":[],"row2":[]}', '{"v":1,"row1":"x","row2":[]}', '{"v":1,"row1":[]}', '7', 'null'])
    assert.deepEqual(parseLayout(bad, def), def, String(bad));
  const p = parseLayout('{"v":1,"row1":["roots",7,"roots","mod:x",""],"row2":["roots","log",null]}', def);
  assert.deepEqual(p, mk(['roots', 'mod:x'], ['log']));
});

test('move: within a row, between rows, to the end; the key stays once', () => {
  const l = defaultLayout('session');
  let c = moveKey(l, MAIN, 'search', 1, 1); // inside a full row 1: an order change, not "over the limit"
  assert.ok(c.ok);
  assert.deepEqual(c.layout, mk(['roots', 'search', 'artifacts', 'sessions'], ['incognito', 'log', 'context']));
  c = moveKey(c.layout, MAIN, 'roots', 1, 3);
  assert.deepEqual(c.layout.row1, ['search', 'artifacts', 'sessions', 'roots']);
  c = moveKey(l, MAIN, 'artifacts', 2, 99);
  assert.deepEqual(c.layout, mk(['roots', 'search', 'sessions'], ['incognito', 'log', 'context', 'artifacts']));
  c = moveKey(c.layout, MAIN, 'log', 2, 3); // log → the end of row 2
  assert.deepEqual(c.layout.row2, ['incognito', 'context', 'artifacts', 'log']);
});

test('limits: a 5th key in row 1 and an 8th in row 2 are refused with no change', () => {
  const l = mk(['roots', 'artifacts', 'sessions', 'requests'], ['log', 'context', 'search']);
  const c = moveKey(l, MAIN, 'log', 1, 0);
  assert.equal(c.ok, false);
  assert.equal(c.why, 'full');
  assert.deepEqual(c.layout, l);
  const seven = mk(['roots', 'artifacts'], ['sessions', 'requests', 'refresh', 'log', 'context', 'search', 'incognito']);
  const d = moveKey(seven, MAIN, 'roots', 2, 0);
  assert.equal(d.ok, false);
  assert.deepEqual(d.layout, seven);
  // moving inside a full row is not "over the limit"
  const e = moveKey(l, MAIN, 'requests', 1, 0);
  assert.ok(e.ok);
  assert.deepEqual(e.layout.row1, ['requests', 'roots', 'artifacts', 'sessions']);
  const f = moveKey(seven, MAIN, 'log', 2, 0);
  assert.ok(f.ok);
});

test('remove: the key goes (every copy); the tray then lists it; add puts it at the end of the row', () => {
  const l = defaultLayout('session');
  const r = removeKey(l, 'log');
  assert.ok(r.ok);
  assert.deepEqual(r.layout.row2, ['incognito', 'context']);
  assert.ok(trayKeys(r.layout, MAIN).includes('log'));
  assert.ok(!trayKeys(l, MAIN).includes('log'));
  const a = addKey(r.layout, MAIN, 'log', 2);
  assert.ok(a.ok);
  assert.deepEqual(a.layout.row2, ['incognito', 'context', 'log']);
  assert.ok(!trayKeys(a.layout, MAIN).includes('log'));
  // a key shown already is not added twice
  assert.equal(addKey(l, MAIN, 'context', 2).ok, false);
  // a key that does not apply here is not offered and not added
  assert.ok(!trayKeys(removeKey(l, 'sessions').layout, SESS).includes('sessions'));
  assert.equal(addKey(r.layout, LIST, 'context', 2).ok, false);
});

test('C4 / C7: row 1 starts full (no room, so no "+"); a key that left makes room; a move onto a full row 1 is refused and nothing changes', () => {
  const l = defaultLayout('session');
  assert.equal(shown(l, MAIN).row1.length, MAX_ROW1);
  const c = moveKey(l, MAIN, 'log', 1, 2);
  assert.deepEqual([c.ok, c.why], [false, 'full']);
  assert.deepEqual(c.layout, l);
  const r = removeKey(l, 'search').layout;
  assert.equal(shown(r, MAIN).row1.length, MAX_ROW1 - 1);
  assert.ok(moveKey(r, MAIN, 'log', 1, 2).ok);
});

test('add over the limit is refused', () => {
  const l = mk(['roots', 'artifacts', 'sessions', 'requests'], ['log']);
  const c = addKey(l, MAIN, 'refresh', 1);
  assert.equal(c.ok, false);
  assert.equal(c.why, 'full');
  assert.deepEqual(c.layout, l);
});

test('the tray: keys that apply here and are shown nowhere, in the key order', () => {
  assert.deepEqual(trayKeys(defaultLayout('session'), MAIN), ['requests', 'refresh']);
  assert.deepEqual(trayKeys(defaultLayout('session'), SESS), ['requests', 'refresh']);
  assert.deepEqual(trayKeys(defaultLayout('list'), LIST), []);
  assert.deepEqual(trayKeys(mk([], []), LIST), ['roots', 'artifacts', 'requests', 'refresh']);
});

test('⋮ shows only while row 2 has a key that applies', () => {
  assert.equal(showsMore(shown(defaultLayout('session'), MAIN)), true);
  assert.equal(showsMore(shown(defaultLayout('list'), LIST)), false);
  assert.equal(showsMore(shown(mk(['roots'], ['log']), LIST)), false); // log does not apply on a list
  let l = defaultLayout('session');
  for (const id of ['incognito', 'log', 'context']) l = removeKey(l, id).layout;
  assert.equal(showsMore(shown(l, MAIN)), false);
});

test('mod ruling: an unknown id (mod:x) survives load → move → remove → add → save, is never rendered or counted', () => {
  const raw = '{"v":1,"row1":["roots","mod:x","artifacts"],"row2":["log","mod:y"]}';
  let l = parseLayout(raw, defaultLayout('session'));
  assert.deepEqual(shown(l, MAIN), { row1: ['roots', 'artifacts'], row2: ['log'] });
  assert.ok(!trayKeys(l, MAIN).some((x) => x.startsWith('mod:')));
  l = moveKey(l, MAIN, 'artifacts', 2, 0).layout;
  l = removeKey(l, 'log').layout;
  l = addKey(l, MAIN, 'context', 2).layout;
  l = moveKey(l, MAIN, 'roots', 1, 0).layout;
  const back = JSON.parse(serializeLayout(l));
  assert.ok(back.row1.includes('mod:x'), 'mod:x kept in row 1');
  assert.ok(back.row2.includes('mod:y'), 'mod:y kept in row 2');
  assert.equal(shown(parseLayout(serializeLayout(l), l), ALL).row1.concat(shown(l, ALL).row2).some((x) => x.startsWith('mod')), false);
  // the unknown id does not use a slot of the limit
  const full = mk(['roots', 'mod:x', 'artifacts', 'sessions', 'requests'], []);
  assert.equal(shown(full, MAIN).row1.length, 4);
  assert.equal(moveKey(mk(['mod:a', 'mod:b', 'roots'], ['log']), MAIN, 'log', 1, 1).ok, true);
});

test('an unknown id keeps its place among the known ones when a key lands next to it', () => {
  const l = mk(['roots', 'mod:x', 'artifacts'], ['log']);
  const c = moveKey(mk(['roots', 'mod:x', 'artifacts'], ['log', 'sessions']), MAIN, 'sessions', 1, 1);
  assert.deepEqual(c.layout.row1, ['roots', 'mod:x', 'sessions', 'artifacts']);
  assert.deepEqual(c.layout.row2, ['log']);
  assert.deepEqual(addKey(l, MAIN, 'context', 1).layout.row1, ['roots', 'mod:x', 'artifacts', 'context']);
});

test('removing or moving an unknown id by name is refused (nothing but known keys can be touched)', () => {
  const l = mk(['roots', 'mod:x'], []);
  assert.equal(removeKey(l, 'mod:x').ok, false);
  assert.equal(moveKey(l, MAIN, 'mod:x', 2, 0).ok, false);
});

test('drop index: the other keys\' places at the start of the drag, in reading order; a key let go where it started is where it was', () => {
  const row = [{ x: 29, y: 30 }, { x: 216, y: 30 }, { x: 294, y: 30 }]; // roots · artifacts · [search was at 256] · sessions
  assert.equal(dropIndex(row, 256, 30), 2);
  assert.equal(dropIndex(row, 300, 30), 3);
  assert.equal(dropIndex(row, 10, 30), 0);
  assert.equal(dropIndex(row, 256, 4), 2, 'a finger that drifts above the row keeps its place in it');
  assert.equal(dropIndex([], 100, 30), 0);
  const wrapped = [{ x: 40, y: 100 }, { x: 200, y: 100 }, { x: 40, y: 140 }]; // a bar on two lines
  assert.equal(dropIndex(wrapped, 10, 141), 2, 'left end of the second line comes after the first line');
  assert.equal(dropIndex(wrapped, 300, 99), 2, 'right end of the first line comes before the second');
});

// apps (APPS-BUILD): `mod:<id>` is a key while that app is on for the page's root — `avail` says so, the layout never does
const { isModKey, modKey } = L;
const APPS = new Set([...MAIN, 'mod:kanban', 'mod:leads']);

test('G4: an app that is on is drawn in its place and offered in the tray; an off or unknown one is skipped and kept', () => {
  const l = mk(['roots', 'mod:nope', 'artifacts'], ['log', 'mod:kanban']);
  assert.deepEqual(shown(l, APPS), { row1: ['roots', 'artifacts'], row2: ['log', 'mod:kanban'] });
  // turned off: the key is gone from the page, the layout keeps it, and turning it on brings it back where it was
  assert.deepEqual(shown(l, MAIN).row2, ['log']);
  assert.deepEqual(parseLayout(serializeLayout(l), defaultLayout('session')), l);
  assert.deepEqual(shown(parseLayout(serializeLayout(l), defaultLayout('session')), APPS).row2, ['log', 'mod:kanban']);
  // the tray: today's keys first, then the apps of this root that no row shows
  assert.deepEqual(trayKeys(mk(['roots'], ['mod:leads']), APPS).slice(-1), ['mod:kanban']);
  assert.ok(!trayKeys(mk(['roots'], []), MAIN).some((x) => String(x).startsWith('mod:')), 'no app on: today\'s tray');
});

test('an app key is added, moved and removed like any key — only where it is on', () => {
  const l = mk(['roots', 'mod:nope'], ['log']);
  assert.deepEqual(addKey(l, APPS, 'mod:kanban', 2).layout.row2, ['log', 'mod:kanban']);
  assert.equal(addKey(l, MAIN, 'mod:kanban', 2).ok, false);
  assert.deepEqual(moveKey(mk(['roots', 'mod:nope'], ['mod:kanban']), APPS, 'mod:kanban', 1, 0).layout.row1, ['mod:kanban', 'roots', 'mod:nope']);
  assert.deepEqual(removeKey(mk(['roots'], ['log', 'mod:kanban']), 'mod:kanban', APPS).layout.row2, ['log']);
  assert.equal(removeKey(mk(['roots'], ['mod:kanban']), 'mod:kanban').ok, false, 'without the page\'s word an app key is not touched');
  assert.equal(removeKey(mk(['roots', 'mod:nope'], []), 'mod:nope', APPS).ok, false);
});

test('a row takes app keys up to its limit; a skipped one takes no place', () => {
  const full = mk([], ['log', 'context', 'search', 'refresh', 'requests', 'incognito', 'mod:leads']);
  assert.equal(addKey(full, APPS, 'mod:kanban', 2).why, 'full');
  assert.equal(addKey(full, new Set([...MAIN, 'mod:kanban']), 'mod:kanban', 2).ok, true, 'leads off: its place is free');
});

test('only a well-formed app id is a key', () => {
  assert.equal(modKey('kanban'), 'mod:kanban');
  assert.ok(isModKey('mod:a-1'));
  for (const bad of ['mod:', 'mod:../x', 'mod:A', 'mod:a b', 'kanban', 'mod:a"b', 7, null]) assert.equal(isModKey(bad), false, String(bad));
  const odd = new Set([...MAIN, 'mod:../x']);
  assert.deepEqual(shown(mk(['roots', 'mod:../x'], []), odd).row1, ['roots']);
});

// 12-27: the owner turned weather on and saw it nowhere: its key was only in the + tray
test('an app that is on and named nowhere stands at the end of the ⋮ bar, on a session and on a list', () => {
  const { withApps } = L;
  assert.deepEqual(shown(withApps(defaultLayout('session'), APPS), APPS).row2, ['incognito', 'log', 'context', 'mod:kanban', 'mod:leads']);
  const list = new Set([...LIST, 'mod:kanban']);
  const s = shown(withApps(defaultLayout('list'), list), list);
  assert.deepEqual(s.row2, ['mod:kanban']);
  assert.equal(showsMore(s), true, 'the list gets its ⋮');
  // no app on: the very same layout
  const d = defaultLayout('session');
  assert.equal(withApps(d, MAIN), d);
  // one the owner has placed stays where it is
  assert.deepEqual(shown(withApps(mk(['mod:leads', 'roots'], ['log', 'mod:kanban']), APPS), APPS), { row1: ['mod:leads', 'roots'], row2: ['log', 'mod:kanban'] });
  // a full bar takes no more; the rest are in the tray
  const full = mk([], ['log', 'context', 'search', 'refresh', 'requests', 'incognito']);
  assert.deepEqual(shown(withApps(full, APPS), APPS).row2.slice(-1), ['mod:kanban']);
  assert.ok(trayKeys(withApps(full, APPS), APPS).includes('mod:leads'));
});

test('an app key taken out with × stays out, until it is added from the tray or the app is turned off', () => {
  const { withApps, forgetOff } = L;
  const read = (l) => parseLayout(serializeLayout(l), defaultLayout('session'));
  const out = read(removeKey(withApps(defaultLayout('session'), APPS), 'mod:kanban', APPS).layout);
  assert.deepEqual(out.off, ['mod:kanban']);
  assert.deepEqual(shown(withApps(out, APPS), APPS).row2, ['incognito', 'log', 'context', 'mod:leads']);
  assert.ok(trayKeys(withApps(out, APPS), APPS).includes('mod:kanban'));
  // moving another key does not bring it back
  assert.deepEqual(moveKey(out, APPS, 'log', 2, 1).layout.off, ['mod:kanban']);
  const back = addKey(out, APPS, 'mod:kanban', 2).layout;
  assert.equal('off' in back, false);
  assert.ok(back.row2.includes('mod:kanban'));
  assert.ok(withApps(forgetOff(out, 'mod:kanban'), APPS).row2.includes('mod:kanban'));
  // one of today's keys taken out is not remembered: the stored form is unchanged
  assert.equal(serializeLayout(removeKey(defaultLayout('session'), 'log').layout), '{"v":1,"row1":["roots","artifacts","search","sessions"],"row2":["incognito","context"]}');
  assert.equal('off' in parseLayout('{"v":1,"row1":[],"row2":[],"off":["log",7,"mod:../x"]}', out), false);
});

// incognito arrived after phones had saved their own headers
const { withLate } = L;
test('a saved header that does not name incognito gets it at the front of row 2; taken out with × it stays out', () => {
  const base = defaultLayout('session');
  const old = parseLayout('{"v":1,"row1":["roots","artifacts"],"row2":["context","log"]}', base);
  assert.deepEqual(shown(withLate(old, base, MAIN), MAIN).row2, ['incognito', 'context', 'log']);
  // no root known yet (the page cannot draw it): nothing changes
  assert.equal(withLate(old, base, new Set([...MAIN].filter((x) => x !== 'incognito'))), old);
  // the owner put it in the header row: it stays there, not twice
  const moved = moveKey(removeKey(base, 'search').layout, MAIN, 'incognito', 1, 0).layout;
  assert.deepEqual(shown(withLate(moved, base, MAIN), MAIN).row2, ['log', 'context']);
  // × is remembered across a reload; adding it from the tray brings it back
  const out = parseLayout(serializeLayout(removeKey(withLate(old, base, MAIN), 'incognito').layout), base);
  assert.deepEqual(out.off, ['incognito']);
  assert.deepEqual(shown(withLate(out, base, MAIN), MAIN).row2, ['context', 'log']);
  assert.ok(trayKeys(out, MAIN).includes('incognito'));
  const back = addKey(out, MAIN, 'incognito', 2).layout;
  assert.equal('off' in back, false);
  assert.ok(back.row2.includes('incognito'));
  // a full bar takes no more: it waits in the tray
  const full = mk([], ['log', 'context', 'search', 'refresh', 'requests', 'sessions', 'artifacts']);
  assert.equal(withLate(full, base, MAIN), full);
});

test('a list header never grows a ⋮ for it: incognito is in its tray only', () => {
  const list = new Set([...LIST, 'incognito']);
  const base = defaultLayout('list');
  assert.equal(withLate(base, base, list), base);
  assert.equal(showsMore(shown(withLate(base, base, list), list)), false);
  assert.deepEqual(trayKeys(base, list), ['incognito']);
});

test('the default bar has room for four apps beside its own three keys: none of them waits in the tray', () => {
  const four = ['kanban', 'leads', 'usage', 'weather'].map(modKey);
  const avail = new Set([...MAIN, ...four]);
  const base = defaultLayout('session');
  assert.deepEqual(shown(L.withApps(base, avail), avail).row2, ['incognito', 'log', 'context', ...four]);
  // the same on a phone whose layout was saved before incognito came, with its four apps in it
  const old = mk([...base.row1], ['log', 'context', ...four]);
  assert.deepEqual(shown(L.withApps(withLate(old, base, avail), avail), avail).row2, ['incognito', 'log', 'context', ...four]);
});
