import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { RELAY_HASH, RELAY_JS, behindRelay, stageEnvelope } from './envelope.ts';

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

test("the stage's frame keeps the normal scheme, whatever the envelope wears: no white ground on a dark page", () => {
  assert.match(stageEnvelope('https://a.test', `/api/skin/${'a'.repeat(64)}/stage/main.live.html`), /<style>[^<]*iframe\{[^}]*color-scheme:normal/);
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

/** two windows on one task queue, one message per task, as a page that wakes from a stall has them */
const twoWindows = () => {
  const queue = [];
  const win = () => {
    const ls = new Set();
    return {
      ls,
      addEventListener: (_, f) => ls.add(f),
      removeEventListener: (_, f) => ls.delete(f),
      postMessage(data) {
        queue.push(() => [...ls].forEach((f) => f({ data })));
      },
    };
  };
  const host = win();
  const env = win();
  env.addEventListener('message', (e) => e.data?.kind === 'ready' && host.postMessage(e.data)); // the relay
  return { host, env, step: () => queue.shift()?.(), left: () => queue.length };
};

test('behindRelay: a ready that waits at the envelope reaches the host before the verdict; one task alone would not do', () => {
  const { host, env, step, left } = twoWindows();
  const seen = [];
  host.addEventListener('message', (e) => e.data?.kind === 'ready' && seen.push('ready'));
  env.postMessage({ kind: 'ready' }); // said during the stall, still waiting
  behindRelay(host, env, () => seen.push('verdict'));
  step();
  assert.deepEqual(seen, [], 'after one task the ready is only at the relay');
  while (left()) step();
  assert.deepEqual(seen, ['ready', 'verdict']);
  assert.equal(host.ls.size, 1, 'its own listeners are gone');
  assert.equal(env.ls.size, 1);
});

test('behindRelay: an envelope that is gone answers nothing, the verdict comes after its own limit, once', async () => {
  const { host, env, step, left } = twoWindows();
  env.postMessage = () => {};
  let n = 0;
  behindRelay(host, env, () => n++, 20);
  while (left()) step();
  assert.equal(n, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, 1);
});
