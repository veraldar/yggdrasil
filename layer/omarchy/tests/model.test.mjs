// node --test layer/omarchy/tests/model.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
function qmlLibrary(path) {
  const context = vm.createContext({});
  vm.runInContext(read(path).replace('.pragma library', ''), context);
  return context;
}

const M = qmlLibrary('../plugin/Model.js');
const Tree = qmlLibrary('../plugin/Tree.js');
const en = JSON.parse(read('../plugin/i18n/en.json'));
const tr = {
  t: (key) => { assert.ok(key in en, `no string ${key}`); return typeof en[key] === 'string' ? en[key] : en[key].other; },
  tn: (key, n) => { assert.ok(en[key]?.other, `no plural ${key}`); return n === 1 ? en[key].one : en[key].other; },
  num: (value, decimals) => Number(value).toFixed(decimals),
};

const NOW = 1798200000000; // the fixtures' `at`
const fixture = (name) => JSON.parse(read(`../../contract/fixtures/${name}.json`));
const parse = (name, change = (d) => d) => M.parse(JSON.stringify(change(fixture(name))));
const plain = (value) => JSON.parse(JSON.stringify(value)); // out of the vm's realm
const rootOf = (parsed, id) => parsed.doc.roots.find((r) => r.id === id);
const computerOf = (parsed, id) => parsed.doc.computers.find((c) => c.id === id);
const detail = (parsed, id, label) => M.details(rootOf(parsed, id), computerOf(parsed, rootOf(parsed, id).computer), NOW, tr)
  .find((row) => row.label === label).value;

test('every fixture is read, listed and worded', () => {
  const names = readdirSync(new URL('../../contract/fixtures/', import.meta.url)).map((f) => f.replace('.json', ''));
  assert.deepEqual(names.sort(), ['asking', 'calm', 'hostile', 'off', 'paused', 'running']);
  for (const name of names) {
    const p = parse(name);
    assert.equal(p.status, 'ok', name);
    const groups = M.groups(p.doc);
    assert.equal(M.order(groups).length, fixture(name).roots.length, name);
    for (const g of groups) {
      for (const r of g.roots) {
        for (const words of [M.stateWord(r, tr), M.line(r, NOW, tr), ...M.details(r, g.computer, NOW, tr).map((d) => d.value)]) {
          assert.ok(words && !/undefined|null|NaN|%\d/.test(words), `${name} ${r.id}: ${words}`);
        }
      }
    }
    assert.ok(M.tooltip(p, NOW, tr).startsWith('Yggdrasil\n'), name);
  }
});

test('the bar mark in every state', () => {
  const bar = (name, now = NOW) => plain(M.bar(parse(name), now));
  assert.deepEqual(bar('calm'), { warn: false, text: '3/3', dot: false, dim: true });
  assert.deepEqual(bar('running'), { warn: false, text: '3/3 · 10', dot: false, dim: false });
  assert.deepEqual(bar('asking'), { warn: false, text: '3/3 · 9', dot: true, dim: false });
  assert.deepEqual(bar('off'), { warn: false, text: '2/3', dot: false, dim: false });
  assert.deepEqual(bar('paused'), { warn: true, text: '⚠ v1', dot: false, dim: false });
  assert.deepEqual(bar('hostile'), { warn: false, text: '2/2', dot: true, dim: false });
  assert.equal(bar('asking', NOW + 46000).text, '⚠ v1');
});

test('stale after 45 s, not before', () => {
  const p = parse('running');
  assert.equal(M.mode(p, NOW + 45000), 'ok');
  assert.equal(M.mode(p, NOW + 45001), 'stale');
  assert.equal(M.staleIn(p.doc, NOW + 15000), 30000);
  assert.equal(M.staleIn(p.doc, NOW + 90000), 0);
  assert.equal(M.pill(p.doc, NOW + 200000, '25 Dec 09:43', tr), 'no new data for 3 min');
  assert.equal(M.healthLine(p.doc, NOW + 200000, tr).text, 'layer stale 3 min · 5/5 checks');
  assert.equal(M.healthLine(p.doc, NOW + 200000, tr).good, false);
});

test('another contract number draws no list; a broken file is no data', () => {
  const other = parse('calm', (d) => ({ ...d, contract: 2 }));
  assert.equal(other.status, 'mismatch');
  assert.equal(other.doc, null);
  assert.equal(other.contract, '2');
  assert.equal(M.bar(other, NOW).text, '⚠ v1');
  for (const text of ['', '{', '[]', '{}', 'null', '{"contract":1}', ' '.repeat(M.MAX_BYTES + 1)]) {
    assert.equal(M.parse(text).status, 'nodata', text.slice(0, 20));
  }
  assert.equal(parse('calm', (d) => ({ ...d, counts: {} })).status, 'nodata');
});

test('unknown fields are ignored, null is "not known", never zero', () => {
  const p = parse('running', (d) => {
    d.new_thing = { a: 1 };
    d.counts.working = null;
    Object.assign(d.roots[0], { working: null, release: null, behind: null, network: null, world: null, models: null, questions_total: null });
    d.tokens.today = null;
    d.health.ok = null;
    return d;
  });
  assert.equal(M.bar(p, NOW).text, '3/3');
  assert.equal(M.bar(p, NOW).dim, false);
  assert.equal(M.pill(p.doc, NOW, 'T', tr), 'sessions working: not known · T');
  assert.equal(M.stateWord(rootOf(p, 'oak'), tr), 'not known');
  for (const label of ['Release', 'Network', 'World', 'Models', 'Questions']) assert.equal(detail(p, 'oak', label), 'not known', label);
  assert.equal(M.tokenLine(p.doc, NOW, tr), 'tokens today: not known');
  assert.equal(M.healthLine(p.doc, NOW, tr).text, 'layer fresh under 1 s · ?/5 checks');
});

test('questions that are not known are never "nobody asks"', () => {
  const unknown = (asking) => parse('calm', (d) => {
    d.roots[1].questions_total = null;
    d.roots[2].questions_total = null;
    Object.assign(d.counts, { asking, asking_unknown: 2 });
    return d;
  });
  const p = unknown(null);
  assert.equal(p.status, 'ok');
  assert.deepEqual(plain(M.bar(p, NOW)), { warn: false, text: '3/3', dot: false, dim: false });
  assert.ok(M.tooltip(p, NOW, tr).includes('questions of 2 roots not known'));
  assert.ok(!M.tooltip(p, NOW, tr).includes('ask you'));
  const row = p.doc.roots[1];
  assert.ok(M.line(row, NOW, tr).includes('questions not known'), M.line(row, NOW, tr));
  assert.ok(!M.asks(row));
  // one root is known to ask: the dot, and still the line about the others
  assert.deepEqual(plain(M.bar(unknown(1), NOW)), { warn: false, text: '3/3', dot: true, dim: false });
  assert.ok(M.tooltip(unknown(1), NOW, tr).includes('1 root asks you\nquestions of 2 roots not known'));
  // a root that is off says so, not that its questions are unknown
  assert.ok(!M.line(rootOf(parse('off'), 'elm'), NOW, tr).includes('questions'));
});

test('a root that is off stays, with last seen and the reason', () => {
  const p = parse('off');
  const elm = rootOf(p, 'elm');
  assert.equal(M.rootState(elm), 'off');
  assert.equal(M.stateWord(elm, tr), 'off');
  assert.equal(M.line(elm, NOW, tr), 'last seen 3 h ago · link closed: no answer to 3 pings');
  assert.equal(detail(p, 'elm', 'Questions'), 'not known');
  const silent = parse('off', (d) => { d.roots[2].off_reason = null; d.roots[2].seen_at = null; return d; });
  assert.equal(M.line(rootOf(silent, 'elm'), NOW, tr), 'last seen: not known · no reason given');
});

test('questions: count, the oldest age, nothing hides because it is old', () => {
  const p = parse('asking');
  assert.equal(M.line(rootOf(p, 'oak'), NOW, tr), 'home · a question waits · 1 h');
  assert.equal(M.line(rootOf(p, 'ash'), NOW, tr), 'behind home · 7 questions wait · oldest 23 d');
  assert.equal(detail(p, 'ash', 'Questions'), '7 waiting · oldest 23 d old');
  assert.equal(detail(p, 'elm', 'Questions'), 'none waiting');
  assert.ok(M.asks(rootOf(p, 'ash')));
  assert.ok(!M.asks(rootOf(p, 'elm')));
});

test('words, details and the footer', () => {
  const p = parse('running');
  assert.equal(M.pill(p.doc, NOW, '25 Dec 09:43', tr), '10 sessions working · 25 Dec 09:43');
  assert.equal(M.stateWord(rootOf(p, 'oak'), tr), '9 working');
  assert.equal(M.stateWord(rootOf(p, 'elm'), tr), 'quiet');
  assert.equal(detail(p, 'ash', 'Computer'), 'Studio, macos, 28 cores');
  assert.equal(detail(p, 'oak', 'Computer'), 'This computer, linux, 16 cores, 30 GB');
  assert.equal(detail(p, 'ash', 'Release'), 'v1.2.1-10, behind home');
  assert.equal(M.hardware(computerOf(p, 'desk'), tr), '16 cores · 30 GB');
  assert.equal(M.hardware(computerOf(p, 'studio'), tr), '28 cores · WireGuard');
  assert.equal(M.tokenLine(p.doc, NOW, tr), '1.5k tokens today · some computers not counted');
  assert.equal(M.tokens(999, tr), '999');
  assert.equal(M.tokens(142400000, tr), '142.4M');
  assert.equal(M.tokens(999999, tr), '1.0M');
  assert.deepEqual([500, 90000, 7300000, 200000000].map((ms) => M.age(ms, tr)), ['under 1 s', '1 min', '2 h', '2 d']);
});

test('an old token count says its age, and yesterday\'s is not today\'s', () => {
  const p = parse('running');
  const at = fixture('running').tokens.at;
  assert.equal(M.tokenLine(p.doc, at + 3600000, tr), '1.5k tokens today · some computers not counted');
  assert.equal(M.tokenLine(p.doc, at + 3 * 3600000, tr), '1.5k tokens today · some computers not counted · counted 3 h ago');
  assert.equal(M.tokenLine(p.doc, at + 24 * 3600000, tr), 'tokens: not counted yet today');
  const none = parse('running', (d) => { d.tokens.today = null; return d; });
  assert.equal(M.tokenLine(none.doc, at, tr), 'tokens today: not known');
});

test('this computer first, its home root first, unknown computers last', () => {
  const p = parse('running', (d) => {
    d.computers.reverse();
    d.roots.reverse();
    d.roots.push({ ...d.roots[0], id: 'stray', computer: 'gone' });
    d.roots.push({ ...d.roots[0], id: 'oak2', computer: 'desk' });
    return d;
  });
  const groups = M.groups(p.doc);
  assert.deepEqual(plain(M.order(groups)), ['oak', 'oak2', 'elm', 'ash', 'stray']);
  assert.equal(M.computerName(groups[0].computer, tr), 'This computer');
  assert.equal(M.computerName(groups.at(-1).computer, tr), 'Computer not known');
});

test('cursor keys', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(M.move(ids, 'a', 1), 'b');
  assert.equal(M.move(ids, 'a', -1), 'a');
  assert.equal(M.move(ids, 'c', 1), 'c');
  assert.equal(M.move(ids, 'gone', 1), 'a');
  assert.equal(M.move([], 'a', 1), '');
  assert.equal(M.pick(ids, '3', 'a'), 'c');
  assert.equal(M.pick(ids, '4', 'a'), 'a');
  for (const key of ['0', '12', '', 'x']) assert.equal(M.pick(ids, key, 'b'), 'b');
});

test('hostile text stays text; bad ids and links are dropped', () => {
  const p = parse('hostile');
  const ash = rootOf(p, 'ash');
  assert.ok(ash.name.startsWith('<img src='), 'markup is kept, to be shown as text');
  assert.equal(ash.name, fixture('hostile').roots[1].name.slice(0, 64));
  assert.equal(ash.world, '$(touch /tmp/x)`id`');
  const bad = parse('calm', (d) => {
    d.roots[0].name = 'a\u202eb\nc\u0000d';
    d.roots[0].url = 'javascript:alert(1)';
    d.roots[0].main_url = 'file:///etc/passwd';
    d.roots[1].url = 'https://home.example/a b';
    d.roots[2].id = '../x';
    d.links = { page: '-x', trunk: 'https://home.example/' + 'a'.repeat(500) };
    return d;
  });
  assert.equal(bad.doc.roots[0].name, 'a b c d');
  assert.deepEqual([bad.doc.roots[0].url, bad.doc.roots[0].mainUrl, bad.doc.roots[1].url], ['', '', '']);
  assert.deepEqual(plain(bad.doc.roots.map((r) => r.id)), ['oak', 'ash']);
  assert.deepEqual(plain(bad.doc.links), { page: '', trunk: '' });
  // Data never reaches the tooltip: the bar draws that itself.
  assert.ok(!M.tooltip(p, NOW, tr).includes('img'));
  assert.equal(M.fill('%1 and %2', '%2', 'x'), '%2 and x');
});

test('paths, mark and amber', () => {
  assert.equal(M.snapshotPath('', '/s', '/h'), '/s/yggdrasil/layer/v1.json');
  assert.equal(M.snapshotPath('', '', '/h'), '/h/.local/state/yggdrasil/layer/v1.json');
  assert.equal(M.snapshotPath('~/x.json', '/s', '/h'), '/h/x.json');
  assert.equal(M.homeFile('', '/h'), '');
  assert.equal(M.svgUrl('', '#fff'), '');
  assert.equal(M.svgUrl('not a drawing', '#fff'), '');
  assert.equal(decodeURIComponent(M.svgUrl('<svg fill="currentColor"/>', '#abc').split(',')[1]), '<svg fill="#abc"/>');
  assert.equal(M.amber('#e5c736', '#111111'), '#e5c736');
  assert.equal(M.amber('#8a5609', '#eeeeee'), '#8a5609');
  assert.equal(M.amber('#459451', '#111c18'), '#e5c736'); // a green "yellow"
  assert.equal(M.amber('#459451', '#eeeeee'), '#9a6208');
});

test('the tree is the one of branch/components/ygg.tsx', () => {
  const source = new URL('../../../branch/components/ygg.tsx', import.meta.url);
  assert.ok(existsSync(source));
  const base = read(source.href).split('const BASE = [')[1].split('];')[0];
  assert.deepEqual(plain(Tree.PATHS), base.match(/'M[^']*'/g).map((s) => s.slice(1, -1)));
  assert.ok(Tree.svg('#123456').includes('fill="#123456"'));
});

test('every string is in en.json and every entry is used', () => {
  const source = ['Model.js', 'Panel.qml', 'Content.qml'].map((f) => read(`../plugin/${f}`)).join('\n');
  const made = /^(state|tip|age)\./; // built from a state or a unit
  const named = [...source.matchAll(/["']([a-z]+(?:\.[a-z]+)+)["']/g)].map((m) => m[1])
    .filter((key) => /^(bar|tip|pill|group|state|line|detail|age|msg|foot)\./.test(key));
  for (const key of named) assert.ok(key in en, `missing ${key}`);
  for (const key of Object.keys(en)) assert.ok(named.includes(key) || made.test(key), `unused ${key}`);
});

test('the manifest names files that exist', () => {
  const manifest = JSON.parse(read('../plugin/manifest.json'));
  assert.equal(manifest.id, 'yggdrasil.roots');
  for (const file of Object.values(manifest.entryPoints)) assert.ok(existsSync(new URL(`../plugin/${file}`, import.meta.url)));
});
