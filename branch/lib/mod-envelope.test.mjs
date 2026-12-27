// The envelope of an app page: a small document of ours whose CSP names the one page it may frame, and one fixed relay.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import vm from 'node:vm';

const { APP_FRAME_ID, MOD_RELAY_HASH, MOD_RELAY_JS, modEnvelope } = await import('./mod-envelope.ts');
const SHA = 'a'.repeat(64);
const O = 'http://phone.test';
const PATH = `/api/mod/${SHA}/page.html`;

test('the relay is named by its hash and cannot close its own tag', () => {
  assert.equal(MOD_RELAY_HASH, `sha256-${createHash('sha256').update(MOD_RELAY_JS).digest('base64')}`);
  assert.ok(!/<\/script/i.test(MOD_RELAY_JS));
});

test('the envelope frames exactly this page, sandboxed to scripts only, and nothing else may load', () => {
  const doc = modEnvelope(O, PATH);
  const csp = /content="([^"]+)"/.exec(doc)[1];
  const dir = Object.fromEntries(csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]));
  assert.equal(dir['default-src'], "'none'");
  assert.equal(dir['frame-src'], O + PATH);
  assert.equal(dir['script-src'], `'${MOD_RELAY_HASH}'`);
  assert.equal(dir['form-action'], "'none'");
  assert.match(doc, new RegExp(`<iframe id="${APP_FRAME_ID}" sandbox="allow-scripts" allow="" referrerpolicy="no-referrer"[^>]* src="${O}${PATH}">`));
});

test('a path that is not a plain pack page gives an envelope with no frame in it', () => {
  for (const bad of [`/api/mod/${SHA}/../x.html`, '/api/tree', `/api/mod/short/page.html`, `/api/mod/${SHA}/p"><x.html`, `/api/mod/${SHA}/page.html?x=1`, `//evil.test/api/mod/${SHA}/page.html`]) {
    const doc = modEnvelope(O, bad);
    assert.ok(!doc.includes('<iframe'), bad);
    assert.ok(/frame-src 'none'/.test(doc), bad);
  }
  assert.ok(!modEnvelope('http://a.test"><x', PATH).includes('<iframe'));
});

function relay() {
  const toHost = [];
  const toPage = [];
  let on;
  const H = { postMessage: (m, o) => toHost.push([m, o]) };
  const W = { postMessage: (m, o) => toPage.push([m, o]) };
  vm.runInNewContext(MOD_RELAY_JS, {
    parent: H,
    self: { origin: O },
    document: { getElementById: (id) => (id === APP_FRAME_ID ? { contentWindow: W } : null) },
    addEventListener: (_, f) => (on = f),
  });
  return { on: (e) => on(e), H, W, toHost, toPage };
}

test('the relay passes ygg-mod/1 between the app page and bifrost, and nothing from anyone else', () => {
  const r = relay();
  const call = { ygg: 'mod/1', id: 1, call: 'sessions.list', args: {} };
  r.on({ source: r.W, origin: 'null', data: call });
  assert.deepEqual(r.toHost, [[call, O]]);
  r.on({ source: r.H, origin: O, data: { ygg: 'mod/1', re: 1, ok: true, data: [] } });
  assert.deepEqual(r.toPage, [[{ ygg: 'mod/1', re: 1, ok: true, data: [] }, '*']]);
  const n = [r.toHost.length, r.toPage.length];
  r.on({ source: {}, origin: O, data: call }); // another frame
  r.on({ source: r.H, origin: 'http://evil.test', data: { ygg: 'mod/1', re: 1, ok: true } });
  r.on({ source: r.W, origin: 'null', data: { ygg: 'skin/1', kind: 'ready' } });
  r.on({ source: r.W, origin: 'null', data: null });
  r.on({ source: r.W, origin: 'null', data: 'mod/1' });
  assert.deepEqual([r.toHost.length, r.toPage.length], n);
});
