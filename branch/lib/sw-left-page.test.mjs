// public/sw.js: a page that is left (pagehide) with the pinned channel, or while it opens, sends its last reads
// nowhere. They went to the trunk's TLS, where the trunk could read them (12-31, G3.2 E1: `GET /api/roots` as the
// phone walked from /roots to the home screen). A write still goes: it would be lost otherwise.
// Run: node --test lib/sw-left-page.test.mjs   (the real worker file in a vm; SW=<file> runs another one)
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
  const ask = async (path, { clientId = '', mode = 'cors', method = 'GET' } = {}) => {
    let answer;
    const request = {
      url: `https://ap.test${path}`,
      method,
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
  const vanish = (p) => pages.delete(p.id);
  return { page, say, gone, vanish, ask, network, carried };
}

const READ = '/api/roots';

for (const state of ['pinned', 'connecting', 'reconnecting'])
  test(`a page left while ${state}: its reads never reach the trunk's TLS`, async () => {
    const { page, say, gone, ask, network } = rig();
    const p = page('a');
    say(p, state, 1000);
    gone(p);
    assert.equal(await ask(READ, { clientId: 'a' }), 'reconnecting');
    assert.deepEqual(network, []);
  });

test('a page that is gone without a word (its goodbye never reached the worker) is left too', async () => {
  const { page, say, vanish, ask, network } = rig();
  const p = page('a');
  say(p, 'pinned', 1000);
  vanish(p);
  assert.equal(await ask(READ, { clientId: 'a' }), 'reconnecting');
  assert.deepEqual(network, []);
});

test('a page left while it carried its own read: the unanswered read is not sent again over TLS', async () => {
  const { page, say, gone, ask, network } = rig();
  const p = page('a');
  let port;
  p.postMessage = (_, ports) => (port = ports[0]); // the page is going: it takes the call and never answers
  say(p, 'pinned', 1000);
  const waiting = ask(READ, { clientId: 'a' });
  await new Promise((r) => setTimeout(r, 20));
  gone(p);
  assert.equal(await waiting, 'reconnecting');
  port.close();
  assert.deepEqual(network, []);
});

test('a read that waited for the channel when its page was left is not sent either', async () => {
  const { page, say, gone, ask, network } = rig();
  const p = page('a');
  say(p, 'connecting', 1000);
  const waiting = ask(READ, { clientId: 'a' });
  await new Promise((r) => setTimeout(r, 20));
  gone(p);
  assert.equal(await waiting, 'reconnecting');
  assert.deepEqual(network, []);
});

test("a left page's write still goes, and so does everything of a page that never had the channel", async () => {
  const { page, say, gone, ask, network } = rig();
  const a = page('a');
  const b = page('b');
  say(a, 'pinned', 1000);
  say(b, 'fallback', 1000);
  gone(a);
  gone(b);
  await ask('/api/session/x/read', { clientId: 'a', method: 'POST' });
  assert.equal(network.length, 1);
});

test('another tab with the channel carries it, and a page the browser kept is itself again', async () => {
  const { page, say, gone, ask, network, carried } = rig();
  const a = page('a');
  say(a, 'pinned', 1000);
  gone(a);
  say(page('b'), 'pinned', 2000);
  assert.equal(await ask(READ, { clientId: 'a' }), 'pinned');
  gone(page('b'));
  page('a');
  say(a, 'pinned', 3000);
  assert.equal(await ask(READ, { clientId: 'a' }), 'pinned');
  assert.equal(carried.length, 2);
  assert.deepEqual(network, []);
});
