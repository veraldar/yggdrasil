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
const MAIN = new Set(['roots', 'artifacts', 'sessions', 'requests', 'refresh', 'search', 'log', 'context']);
const SESS = new Set([...MAIN].filter((x) => x !== 'sessions'));
const LIST = new Set(['roots', 'artifacts', 'requests', 'refresh']);
const mk = (row1, row2) => ({ v: 1, row1, row2 });

test('the defaults are the app\'s constants: a session starts from HEADER_DEFAULT (addendum 22 C1), a list from LIST_DEFAULT', () => {
  assert.deepEqual(defaultLayout('session'), mk(['roots', 'artifacts', 'search', 'sessions'], ['log', 'context']));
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

test('shown: the page\'s keys only — not-applicable skipped (kept in storage), each once, row 1 ≤ 4, row 2 ≤ 6', () => {
  const d = defaultLayout('session');
  assert.deepEqual(shown(d, MAIN), { row1: ['roots', 'artifacts', 'search', 'sessions'], row2: ['log', 'context'] });
  assert.deepEqual(shown(d, SESS), { row1: ['roots', 'artifacts', 'search'], row2: ['log', 'context'] });
  assert.deepEqual(shown(defaultLayout('list'), LIST), { row1: ['roots', 'requests', 'artifacts', 'refresh'], row2: [] });
  const dup = mk(['roots', 'roots', 'artifacts'], ['artifacts', 'log']);
  assert.deepEqual(shown(dup, ALL), { row1: ['roots', 'artifacts'], row2: ['log'] });
  const big = mk(['roots', 'artifacts', 'sessions', 'requests', 'refresh'], ['log', 'context', 'search']);
  assert.equal(shown(big, ALL).row1.length, 4);
  const big2 = mk([], ['roots', 'artifacts', 'sessions', 'requests', 'refresh', 'log', 'context', 'search']);
  assert.equal(shown(big2, ALL).row2.length, 6);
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
  assert.deepEqual(c.layout, mk(['roots', 'search', 'artifacts', 'sessions'], ['log', 'context']));
  c = moveKey(c.layout, MAIN, 'roots', 1, 3);
  assert.deepEqual(c.layout.row1, ['search', 'artifacts', 'sessions', 'roots']);
  c = moveKey(l, MAIN, 'artifacts', 2, 99);
  assert.deepEqual(c.layout, mk(['roots', 'search', 'sessions'], ['log', 'context', 'artifacts']));
  c = moveKey(c.layout, MAIN, 'log', 2, 2); // log → the end of row 2
  assert.deepEqual(c.layout.row2, ['context', 'artifacts', 'log']);
});

test('limits: a 5th key in row 1 and a 7th in row 2 are refused with no change', () => {
  const l = mk(['roots', 'artifacts', 'sessions', 'requests'], ['log', 'context', 'search']);
  const c = moveKey(l, MAIN, 'log', 1, 0);
  assert.equal(c.ok, false);
  assert.equal(c.why, 'full');
  assert.deepEqual(c.layout, l);
  const six = mk(['roots', 'artifacts'], ['sessions', 'requests', 'refresh', 'log', 'context', 'search']);
  const d = moveKey(six, MAIN, 'roots', 2, 0);
  assert.equal(d.ok, false);
  assert.deepEqual(d.layout, six);
  // moving inside a full row is not "over the limit"
  const e = moveKey(l, MAIN, 'requests', 1, 0);
  assert.ok(e.ok);
  assert.deepEqual(e.layout.row1, ['requests', 'roots', 'artifacts', 'sessions']);
  const f = moveKey(six, MAIN, 'log', 2, 0);
  assert.ok(f.ok);
});

test('remove: the key goes (every copy); the tray then lists it; add puts it at the end of the row', () => {
  const l = defaultLayout('session');
  const r = removeKey(l, 'log');
  assert.ok(r.ok);
  assert.deepEqual(r.layout.row2, ['context']);
  assert.ok(trayKeys(r.layout, MAIN).includes('log'));
  assert.ok(!trayKeys(l, MAIN).includes('log'));
  const a = addKey(r.layout, MAIN, 'log', 2);
  assert.ok(a.ok);
  assert.deepEqual(a.layout.row2, ['context', 'log']);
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
  for (const id of ['log', 'context']) l = removeKey(l, id).layout;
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
