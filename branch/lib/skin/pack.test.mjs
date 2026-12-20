// ygg-skin/1 pack rules — hash (spec §2.2), manifest, theme, words, choice, run lines.
// Run: node --test lib/skin/pack.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') && !spec.includes('.', 2) && ctx.parentURL?.includes('/lib/skin/')) return next(new URL(`${spec}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});

const P = { ...(await import('./pack.ts')), ...(await import('./pack-hash.ts')) };
const C = await import('./choice.ts');
const R = await import('./run-lines.ts');

const SHA = 'a'.repeat(64);
const mf = (o = {}) => ({
  id: 'blob', name: 'Blob', version: '1.0.0', interface: '>=1.0 <2', kind: 'drawn',
  slots: { presence: 'stage/presence.html' }, looks: [{ id: 'mochi', name: 'Mochi' }, { id: 'deep', name: 'Deep' }],
  themes: { mochi: 'themes/mochi.json' }, words: 'words.json', preview: 'preview.webp',
  voice: { mochi: { voice: 'af_heart', speed: 1.05 }, deep: { voice: 'am_onyx', speed: 9 } },
  channels: ['state'], poses: ['idle'], ...o,
});

test('the pack is skin.json plus what it lists, sorted bytewise; unsafe paths refused', () => {
  assert.deepEqual(P.packPaths(mf()), ['preview.webp', 'skin.json', 'stage/presence.html', 'themes/mochi.json', 'words.json']);
  assert.throws(() => P.packPaths(mf({ words: '../x.json' })));
  assert.throws(() => P.packPaths(mf({ slots: { presence: '/etc/passwd' } })));
  assert.equal(P.parseManifest(JSON.stringify(mf({ words: '../x.json' }))), null);
});

test('pack hash: one `<path>\\t<sha256>\\n` line per file, sorted — a tiny hand-made vector', () => {
  const a = Buffer.from('A');
  const b = Buffer.from('B');
  const text = `a.txt\t${P.sha256hex(a)}\nb.txt\t${P.sha256hex(b)}\n`;
  assert.equal(P.packHash([['b.txt', b], ['a.txt', a]]), P.sha256hex(text));
  assert.notEqual(P.packHash([['a.txt', a], ['b.txt', Buffer.from('C')]]), P.packHash([['a.txt', a], ['b.txt', b]]));
});

// the interface repo's vectors (kit/fixtures/hash-vectors.json) when a checkout is given: YGG_SKIN_KIT=<ygg-skin>/kit
const kit = process.env.YGG_SKIN_KIT;
const vec = kit && existsSync(`${kit}/fixtures/hash-vectors.json`) ? `${kit}/fixtures/hash-vectors.json` : null;
test('pack hash agrees with the kit vectors', { skip: vec ? false : 'set YGG_SKIN_KIT to a ygg-skin/kit checkout' }, () => {
  const doc = JSON.parse(readFileSync(vec, 'utf8'));
  assert.ok(doc.vectors.length > 0);
  for (const v of doc.vectors) {
    const files = {};
    for (const [p, c] of Object.entries(v.files)) files[p] = c.b64 !== undefined ? Buffer.from(c.b64, 'base64') : Buffer.from(c.text, 'utf8');
    let got;
    try {
      const m = P.parseManifest(files['skin.json']);
      const paths = P.packPaths(m ?? JSON.parse(files['skin.json'].toString()));
      got = P.packHash(paths.map((p) => [p, files[p]]));
      assert.deepEqual(paths, v.pack, v.name);
    } catch (e) {
      got = 'error: ' + e.message;
    }
    assert.equal(got, v.sha256, v.name);
  }
});

test('manifest: what the host needs, nothing it cannot wear', () => {
  const m = P.parseManifest(JSON.stringify(mf()));
  assert.equal(m.id, 'blob');
  assert.equal(m.kind, 'drawn');
  assert.deepEqual(m.looks.map((l) => l.id), ['mochi', 'deep']);
  assert.equal(P.parseManifest('{nope'), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ kind: 'weird' }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ looks: [] }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ slots: { presence: 'stage/x.js' } }))), null);
  assert.equal(P.parseManifest(JSON.stringify(mf({ id: 'A' }))), null);
});

test('look: the chosen one if the pack has it, else the first; voice per look (speed bounded)', () => {
  const m = P.parseManifest(JSON.stringify(mf()));
  assert.equal(P.lookOf(m, 'deep'), 'deep');
  assert.equal(P.lookOf(m, 'nope'), 'mochi');
  assert.equal(P.lookOf(m, ''), 'mochi');
  assert.deepEqual(P.voiceOf(m, 'mochi'), { voice: 'af_heart', speed: 1.05 });
  assert.deepEqual(P.voiceOf(m, 'deep'), { voice: 'am_onyx' }, 'a speed out of 0.5..2 is dropped');
  assert.equal(P.voiceOf(m, 'zzz'), null);
  assert.equal(P.voiceOf(null, 'mochi'), null);
});

test('theme: --oz-* custom properties with colour or length values only; url( and anything else dropped', () => {
  const t = P.cleanTheme({
    '--oz-bg': '#101018', '--oz-text': 'rgb(240 240 255 / 0.9)', '--oz-radius': '12px', '--oz-line': 'oklch(0.7 0.1 200)',
    '--oz-img': 'url(https://x/y.png)', '--other': 'red', '--oz-evil': 'red; background: url(x)', '--oz-x': { a: 1 }, '--oz-js': 'javascript:alert(1)',
  });
  assert.deepEqual(t, { '--oz-bg': '#101018', '--oz-text': 'rgb(240 240 255 / 0.9)', '--oz-radius': '12px', '--oz-line': 'oklch(0.7 0.1 200)' });
  assert.equal(P.cleanTheme({ '--other': 'red' }), null);
  assert.equal(P.cleanTheme([]), null);
  assert.equal(P.cleanTheme(null), null);
});

test('words: only keys the host knows, plain text', () => {
  const keys = ['composer.placeholder', 'state.working'];
  assert.deepEqual(P.cleanWords({ 'composer.placeholder': 'say it…', 'state.working': '<b>busy</b>\n', 'nope.key': 'x' }, keys), {
    'composer.placeholder': 'say it…',
    'state.working': 'b busy /b',
  });
  assert.equal(P.cleanWords({ 'nope.key': 'x' }, keys), null);
  assert.equal(P.cleanWords({ 'state.working': 'x'.repeat(41) }, keys), null);
});

test('a root\'s skin choice is read like its theme: from the tree, per root', () => {
  assert.deepEqual(C.readSkinChoice({ id: 'blob', sha256: SHA, look: 'deep' }), { id: 'blob', sha256: SHA, look: 'deep' });
  assert.equal(C.readSkinChoice({ id: 'blob', sha256: 'zz', look: 'deep' }), null);
  assert.equal(C.readSkinChoice(null), null);
  assert.equal(C.readSkinChoice({ id: '../x', sha256: SHA }), null);
  const tree = {
    home: { name: 'omarchy', skin: { id: 'blob', sha256: SHA, look: 'mochi' }, skin_rev: 2, caps: { skins: 1, delegating: true, error: true, fileIn: true, fileOut: false } },
    roots: [{ id: 'lab', name: 'lab', skin: null, skin_rev: 1 }, { id: 'box', skin: { id: 'vanta', sha256: 'b'.repeat(64), look: '' } }],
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
  assert.deepEqual(R.parseRunLine('tree|{"subs":2,"needs":1}'), { kind: 'tree', subs: 2, needs: 1 });
  assert.deepEqual(R.parseRunLine('file|in|photo.png'), { kind: 'file', dir: 'in', name: 'photo.png' });
  assert.deepEqual(R.parseRunLine('file|out|a|b.html'), { kind: 'file', dir: 'out', name: 'a|b.html' });
  for (const bad of ['hb', 'idle', 'step', 'error|x', 'tree|', 'tree|{"subs":"2"}', 'tree|{nope', 'file|up|x', 'future|1', '', 'tree|{"subs":-1,"needs":0}'])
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

test('the brain\'s run.line event on /event → { sid, line }; anything that could break the stream is refused', () => {
  const ev = (o) => `event: message\ndata: ${JSON.stringify(o)}`;
  const ok = ev({ type: 'run.line', properties: { sid: 'ses_abc123', line: 'tree|{"subs":1,"needs":0}' } });
  assert.deepEqual(R.runLineOfEvent(ok), { sid: 'ses_abc123', line: 'tree|{"subs":1,"needs":0}' });
  assert.deepEqual(R.runLineOfEvent(`data: ${JSON.stringify({ type: 'run.line', properties: { sid: 'ses_x', line: 'error|nope' } })}`), { sid: 'ses_x', line: 'error|nope' });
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

test('a root\'s counts (GET /root): MAIN, sub-sessions working, cards asking', () => {
  assert.deepEqual(C.readCounts({ main: 'ses_m', subs: 2, needs: 1 }), { main: 'ses_m', subs: 2, needs: 1 });
  assert.deepEqual(C.readCounts({ main: null, subs: -1, needs: 'x' }), { main: null, subs: 0, needs: 0 });
  assert.equal(C.readCounts(null), null);
  const tree = { home: { name: 'h', counts: { main: 'ses_m', subs: 3, needs: 0 } }, roots: [{ id: 'lab', counts: { subs: 9 } }] };
  assert.equal(C.skinInTree(tree, null).counts.subs, 3);
  assert.equal(C.skinInTree(tree, 'lab').counts, null, 'only home\'s MAIN has a presence');
});
