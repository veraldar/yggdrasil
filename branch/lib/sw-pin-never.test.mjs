// public/sw.js and a pinned channel that never opens (12-31: the home bridge started before DNS and offered no
// address a browser could reach). Behind a v1 trunk the page tries for good, connecting ↔ reconnecting; the worker
// held each request until the next change of state, up to 16 s, longer than the app waits for any answer: the root
// list crawled, and a tapped root never reached its MAIN.
// The rule: a page whose try failed and that never had the channel sends its requests to the network at once, until
// the channel opens; one that HAD it waits, as before; a wrong key sends nothing, as before.
// Run: node --test lib/sw-pin-never.test.mjs   (the real worker file in a vm)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const NOT_YET = Symbol('still waiting');
const soon = (p, ms = 150) => Promise.race([p, new Promise((r) => setTimeout(r, ms, NOT_YET))]);

/** a worker of its own; `kept`: the browser's cache, which outlives it */
function worker(kept = new Map()) {
  const on = {};
  const network = [];
  const carried = [];
  const pages = new Map();
  const page = (id) => {
    if (!pages.has(id))
      pages.set(id, {
        id,
        url: 'https://ap.test/roots',
        frameType: 'top-level',
        postMessage: (m, [port]) => {
          carried.push(m.bifrostTunnel.url);
          port.postMessage({ status: 200, statusText: 'OK', headers: [['x-bifrost-via', 'pinned']], body: null });
          setTimeout(() => port.close(), 20);
        },
      });
    return pages.get(id);
  };
  const timers = new Set();
  const self = {
    addEventListener: (k, f) => (on[k] = f),
    location: { origin: 'https://ap.test' },
    clients: { get: async (id) => pages.get(id), matchAll: async () => [...pages.values()], claim() {} },
    skipWaiting() {},
    crypto,
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self,
    caches: {
      open: async () => ({ match: async (k) => kept.get(k)?.clone(), put: async (k, r) => void kept.set(k, r) }),
      keys: async () => [],
    },
    fetch: async (r) => (network.push(new URL(r.url).pathname), new Response('edge', { headers: { 'x-bifrost-via': 'edge' } })),
    setTimeout: (f, ms) => {
      const t = setTimeout(f, ms);
      t.unref(); // a request still held must not keep the test process
      timers.add(t);
      return t;
    },
    clearTimeout, URL, Response, Request, Headers, MessageChannel, AbortController, ReadableStream, DOMException, console,
  });
  return {
    network, carried, kept,
    say: (id, bifrostPin, more = {}) =>
      on.message({ data: { bifrostPin, at: Date.now(), ...more }, source: page(id), ports: [], waitUntil() {} }),
    gone: (id) => {
      const source = page(id);
      pages.delete(id);
      on.message({ data: { bifrostPinGone: true }, source, ports: [] });
    },
    ask: (id, path) => {
      page(id);
      let answer;
      on.fetch({ request: new Request(`https://ap.test${path}`), clientId: id, respondWith: (p) => (answer = p), waitUntil() {} });
      return answer;
    },
  };
}
const via = async (p) => {
  const r = await soon(p);
  return r === NOT_YET ? 'held' : `${r.status} ${r.headers.get('x-bifrost-via')}`;
};
const NEVER = { opened: false, keyOk: false };
const KEY = { opened: false, keyOk: true };
const HAD = { opened: true, keyOk: true };

test('the first try holds the requests; its failure lets them go, and nothing waits for the tries after it', async () => {
  const w = worker();
  w.say('p', 'connecting', NEVER);
  const first = w.ask('p', '/api/roots');
  assert.equal(await via(first), 'held', 'a channel on its way: never the network first');
  w.say('p', 'connecting', NEVER); // it dials
  w.say('p', 'connecting', KEY); // the box answered with the right key
  assert.equal(await via(first), 'held', 'the same state said again is no news');
  w.say('p', 'reconnecting', KEY);
  assert.equal(await via(first), '200 edge');
  assert.equal(await via(w.ask('p', '/api/roots/hub/sessions')), '200 edge', 'between two tries');
  w.say('p', 'connecting', KEY);
  assert.equal(await via(w.ask('p', '/api/roots/hub/artifacts')), '200 edge', 'during the next try');
});

test('the channel opens at last: carried from then on, and a loss after that waits as before', async () => {
  const w = worker();
  w.say('p', 'connecting', NEVER);
  w.say('p', 'reconnecting', KEY);
  assert.equal(await via(w.ask('p', '/api/a')), '200 edge');
  w.say('p', 'pinned', HAD);
  assert.equal(await via(w.ask('p', '/api/b')), '200 pinned');
  w.say('p', 'reconnecting', HAD);
  const lost = w.ask('p', '/api/c');
  assert.equal(await via(lost), 'held');
  w.say('p', 'pinned', HAD);
  assert.equal(await via(lost), '200 pinned');
  assert.deepEqual(w.network, ['/api/a']);
});

test('the next page of a browser that never had a channel waits for the right key only', async () => {
  const one = worker();
  one.say('p', 'connecting', NEVER);
  one.say('p', 'reconnecting', KEY);
  await soon(one.ask('p', '/api/a'));
  const w = worker(one.kept); // the worker was stopped meanwhile: its cache is all that is left
  w.say('q', 'connecting', NEVER);
  const r = w.ask('q', '/api/roots');
  assert.equal(await via(r), 'held', 'the key is not known to be right yet');
  w.say('q', 'connecting', KEY);
  assert.equal(await via(r), '200 edge');
});

test('a browser that had the channel once waits out the first try on every new page', async () => {
  const one = worker();
  one.say('p', 'pinned', HAD);
  one.say('p2', 'reconnecting', KEY); // another page's failed try does not undo it
  await soon(one.ask('p2', '/api/a'));
  const w = worker(one.kept);
  w.say('q', 'connecting', KEY);
  assert.equal(await via(w.ask('q', '/api/roots')), 'held');
});

test('a wrong key sends nothing, also in a browser that never had a channel', async () => {
  const w = worker();
  w.say('p', 'connecting', NEVER);
  w.say('p', 'reconnecting', NEVER);
  assert.equal(await via(w.ask('p', '/api/a')), '200 edge');
  w.say('p', 'refused', NEVER);
  assert.equal(await via(w.ask('p', '/api/b')), '503 refused');
  assert.deepEqual(w.network, ['/api/a']);
});

test('a page left before its channel ever opened: its last reads go nowhere, and kept by the browser it reads again', async () => {
  const w = worker();
  w.say('p', 'connecting', NEVER);
  const held = w.ask('p', '/api/a');
  w.gone('p');
  assert.equal(await via(held), '503 reconnecting', 'left while it waited for the first try');
  w.say('p', 'reconnecting', KEY);
  assert.equal(await via(w.ask('p', '/api/b')), '200 edge', 'back again');
  w.gone('p');
  assert.equal(await via(w.ask('p', '/api/c')), '503 reconnecting', 'left between two tries');
  assert.deepEqual(w.network, ['/api/b']);
});

test('a page from before this rule (it does not say `opened`) is held as it was', async () => {
  const w = worker();
  w.say('p', 'connecting');
  w.say('p', 'reconnecting');
  assert.equal(await via(w.ask('p', '/api/a')), 'held');
});
