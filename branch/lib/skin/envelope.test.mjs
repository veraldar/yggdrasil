import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { RELAY_HASH, RELAY_JS, stageEnvelope } from './envelope.ts';

const O = 'https://home.example:8447';
const FILE = `/api/skin/${'ab'.repeat(32)}/stage/main.live.html`;

test('the relay runs under its own hash', () => {
  assert.equal(RELAY_HASH, `sha256-${createHash('sha256').update(RELAY_JS).digest('base64')}`);
  assert.ok(!/<\/script/i.test(RELAY_JS));
});

test("the envelope frames the pack file's own URL and nothing else", () => {
  const html = stageEnvelope(O, FILE);
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  const dir = Object.fromEntries(csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]));
  assert.equal(dir['frame-src'], O + FILE);
  assert.equal(dir['default-src'], "'none'");
  assert.equal(dir['script-src'], `'${RELAY_HASH}'`);
  assert.ok(html.indexOf('http-equiv') < html.indexOf('<script') && html.indexOf('<script') < html.indexOf('<iframe'), 'policy, relay, frame');
  assert.match(html, new RegExp(`<iframe [^>]*sandbox="allow-scripts"[^>]*src="${O}${FILE}"`));
});

test('a path or an origin that could write into the policy gives no frame at all', () => {
  for (const p of [`${FILE}; script-src *`, `${FILE}" onload="x`, '/api/tree', `/api/skin/${'ab'.repeat(32)}/../../tree`, `//evil.example${FILE}`]) {
    const html = stageEnvelope(O, p);
    assert.ok(!html.includes('<iframe'), p);
    assert.match(html, /frame-src 'none'/);
  }
  assert.ok(!stageEnvelope('null', FILE).includes('<iframe'));
});

/** the relay in a small world: the host, the stage and a stranger are three windows */
function world() {
  const got = { host: [], stage: [] };
  const win = (k) => ({ postMessage: (d, to) => got[k].push([d, to]) });
  const host = win('host');
  const stage = win('stage');
  let on;
  const self = { origin: O };
  vm.runInNewContext(RELAY_JS, {
    parent: host,
    self,
    document: { getElementById: (id) => (id === 's' ? { contentWindow: stage } : null) },
    addEventListener: (t, f) => t === 'message' && (on = f),
  });
  return { got, host, stage, say: (source, data, origin = O) => on({ source, data, origin }) };
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('stage → host: ready and perf, rebuilt; nothing else', () => {
  const w = world();
  w.say(w.stage, { ygg: 'skin/1', kind: 'ready', extra: 'x' }, 'null');
  w.say(w.stage, { ygg: 'skin/1', kind: 'perf', fps: 30, extra: 'x' }, 'null');
  for (const d of [{ ygg: 'skin/1', kind: 'perf', fps: '30' }, { ygg: 'skin/1', kind: 'hello' }, { ygg: 'skin/1', kind: 'evil' }, { kind: 'ready' }, 'ready', null]) w.say(w.stage, d, 'null');
  assert.deepEqual(plain(w.got.host), [
    [{ ygg: 'skin/1', kind: 'ready' }, O],
    [{ ygg: 'skin/1', kind: 'perf', fps: 30 }, O],
  ]);
  assert.equal(w.got.stage.length, 0);
});

test('host → stage: the four kinds; not from a stranger, not from another origin', () => {
  const w = world();
  const kinds = ['hello', 'snap', 'mood', 'levels'];
  for (const kind of kinds) w.say(w.host, { ygg: 'skin/1', kind });
  w.say(w.host, { ygg: 'skin/1', kind: 'ready' });
  w.say(w.host, { ygg: 'skin/1', kind: 'text', title: 'words' });
  w.say(w.host, { ygg: 'skin/1', kind: 'snap' }, 'https://evil.example');
  w.say({ postMessage() {} }, { ygg: 'skin/1', kind: 'snap' });
  assert.deepEqual(plain(w.got.stage.map(([d]) => d.kind)), kinds);
  assert.equal(w.got.host.length, 0);
});
