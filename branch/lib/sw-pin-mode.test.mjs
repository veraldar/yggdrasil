// public/sw.js, the first page that ever pins (rig 12-25, 1 load in ~80): a request reaches the worker
// before the page's "pinned" does; the worker looks up its stored mode, the page's word lands during that
// lookup, and the lookup's late "never pinned" must not overwrite it — the page would say pinned while
// every request went over the trunk's TLS until the next change of state.
// Run: node --test lib/sw-pin-mode.test.mjs   (the real worker file in a vm)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

test("the page's word during the worker's first look at its stored mode is kept", async () => {
  const on = {};
  let lookedUp;
  const lookup = new Promise((r) => (lookedUp = r));
  const carried = [];
  const page = {
    id: 'page-1',
    url: 'https://ap.test/session/main',
    frameType: 'top-level',
    postMessage: (m, [port]) => {
      carried.push(m.bifrostTunnel.url);
      port.postMessage({ status: 200, statusText: 'OK', headers: [['x-bifrost-via', 'pinned']], body: null });
      setTimeout(() => port.close(), 20); // an open port keeps the test process alive
    },
  };
  const network = [];
  const self = {
    addEventListener: (k, f) => (on[k] = f),
    location: { origin: 'https://ap.test' },
    clients: { get: async () => page, matchAll: async () => [page], claim() {} },
    skipWaiting() {},
    crypto,
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self,
    caches: { open: async () => ({ match: () => lookup, put: async () => {} }), keys: async () => [] },
    fetch: async (r) => (network.push(r.url), new Response('edge')),
    URL, Response, Request, Headers, MessageChannel, AbortController, ReadableStream, DOMException, setTimeout, clearTimeout, console,
  });
  const ask = (path) => {
    let answer;
    on.fetch({
      request: Object.assign(new Request(`https://ap.test${path}`), {}),
      clientId: page.id,
      respondWith: (p) => (answer = p),
      waitUntil() {},
    });
    return answer;
  };
  const first = ask('/api/build'); // the worker starts its lookup
  on.message({ data: { bifrostPin: 'pinned' }, source: page, ports: [] });
  lookedUp(undefined); // nothing stored: this phone never pinned before
  const a = await first;
  const b = await ask('/api/tree');
  assert.deepEqual(network, [], 'nothing over the edge');
  assert.deepEqual(carried, ['/api/build', '/api/tree']);
  assert.equal(a.headers.get('x-bifrost-via'), 'pinned');
  assert.equal(b.headers.get('x-bifrost-via'), 'pinned');
});
