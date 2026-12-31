// public/sw.js: one tab that refused the box's key days ago, and tabs that checked it since (12-30: every
// artifact opened on the Mac was a "pin-refused" page while the app beside it worked). The newest check speaks
// for a page that has none of its own; the refused page itself, and a device whose newest check refused, stay shut.
// Run: node --test lib/sw-stale-refusal.test.mjs   (the real worker file in a vm; SW=<file> runs another one)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const FILE = process.env.SW || new URL('../public/sw.js', import.meta.url);

function rig() {
  const on = {};
  const network = [];
  const carried = [];
  const pages = new Map();
  const page = (id) => {
    const p = {
      id,
      url: 'https://ap.test/session/main',
      frameType: 'top-level',
      postMessage: (m, ports) => {
        if (!m.bifrostTunnel) return;
        carried.push(`${id} ${m.bifrostTunnel.url}`);
        ports[0].postMessage({
          status: 200,
          statusText: 'OK',
          headers: [['x-bifrost-via', 'pinned']],
          body: null,
        });
        setTimeout(() => ports[0].close(), 20);
      },
    };
    pages.set(id, p);
    return p;
  };
  const self = {
    addEventListener: (k, f) => (on[k] = f),
    location: { origin: 'https://ap.test' },
    clients: {
      get: async (id) => pages.get(id),
      matchAll: async () => [...pages.values()],
      claim() {},
    },
    skipWaiting() {},
    crypto,
  };
  vm.runInNewContext(readFileSync(FILE, 'utf8'), {
    self,
    caches: {
      open: async () => ({ match: async () => undefined, put: async () => {} }),
      keys: async () => [],
    },
    fetch: async (r) => (network.push(r.url), new Response('edge')),
    URL,
    Response,
    Request,
    Headers,
    MessageChannel,
    AbortController,
    ReadableStream,
    DOMException,
    setTimeout,
    clearTimeout,
    console,
  });
  const say = (p, bifrostPin, at) => on.message({ data: { bifrostPin, at }, source: p, ports: [] });
  const gone = (p) => (
    pages.delete(p.id),
    on.message({ data: { bifrostPinGone: true }, source: p, ports: [] })
  );
  /** what the worker answers; 'browser' = it leaves the load to the browser */
  const ask = async (path, { clientId = '', mode = 'navigate' } = {}) => {
    let answer;
    const request = {
      url: `https://ap.test${path}`,
      method: 'GET',
      mode,
      destination: mode === 'navigate' ? 'document' : '',
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new ArrayBuffer(0),
      clone: () => request,
    };
    on.fetch({
      request,
      clientId,
      resultingClientId: 'new-tab',
      respondWith: (x) => (answer = x),
      waitUntil() {},
    });
    if (!answer) return 'browser';
    const r = await answer;
    return r.headers.get('x-bifrost-via') || String(r.status);
  };
  return { page, say, gone, ask, network, carried };
}

const ART = '/api/artifact/plan.html';

test('a tab that refused days ago does not shut the artifacts of a tab that checked the key since', async () => {
  const { page, say, ask, carried } = rig();
  const old = page('old');
  const fresh = page('fresh');
  say(old, 'refused', 1000);
  say(fresh, 'pinned', 2000);
  assert.equal(await ask(ART), 'pinned');
  assert.deepEqual(carried, [`fresh ${ART}`], 'over the checked channel');
  // the refused tab itself stays shut
  assert.equal(await ask('/api/tree', { clientId: 'old', mode: 'cors' }), 'refused');
  assert.equal(await ask('/api/tree', { clientId: 'fresh', mode: 'cors' }), 'pinned');
});

test('said again to a new worker, in any order, the old refusal is still the older one', async () => {
  const { page, say, ask } = rig();
  say(page('fresh'), 'pinned', 2000);
  say(page('old'), 'refused', 1000);
  assert.equal(await ask(ART), 'pinned');
});

test('a tab from before this worker names no time: a check that does is the newer one', async () => {
  const { page, say, ask } = rig();
  say(page('fresh'), 'pinned', 2000);
  say(page('old'), 'refused', undefined);
  assert.equal(await ask(ART), 'pinned');
});

test('a refusal after the last good check shuts everything, also with a pinned tab open', async () => {
  const { page, say, ask, network } = rig();
  say(page('fresh'), 'pinned', 2000);
  say(page('late'), 'refused', 3000);
  assert.equal(await ask(ART), 'refused');
  assert.deepEqual(network, []);
});

test('a refusal with no check at all shuts everything; the tab gone, the browser loads as ever', async () => {
  const { page, say, gone, ask, network } = rig();
  const only = page('only');
  say(only, 'refused', 1000);
  assert.equal(await ask(ART), 'refused');
  assert.deepEqual(network, []);
  gone(only);
  assert.equal(await ask(ART), 'browser');
});
