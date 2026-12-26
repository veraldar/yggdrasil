// public/sw.js and a piece of a file (owner 12-26, 60 MB): a piece that needed more than 4 s on the
// pinned channel was sent AGAIN over the trunk's TLS — twice the bytes on the phone's uplink, the file
// readable at the trunk. A channel that is busy with the piece is not a silent one.
// Run: node --test lib/sw-upload-piece.test.mjs   (the real worker file in a vm)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

/** the worker with one pinned page; `carry(tunnelRequest, port)` is what that page does */
function worker(carry) {
  const on = {};
  const network = [];
  const page = {
    id: 'page-1',
    url: 'https://ap.test/session/main',
    frameType: 'top-level',
    postMessage: (m, [port]) => carry(m.bifrostTunnel, port),
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: {
      addEventListener: (k, f) => (on[k] = f),
      location: { origin: 'https://ap.test' },
      clients: { get: async () => page, matchAll: async () => [page], claim() {} },
      skipWaiting() {},
      crypto,
    },
    caches: { open: async () => ({ match: async () => undefined, put: async () => {} }), keys: async () => [] },
    fetch: async (r) => (network.push(`${r.method} ${new URL(r.url).pathname}`), new Response('edge')),
    URL, Response, Request, Headers, MessageChannel, AbortController, ReadableStream, DOMException, setTimeout, clearTimeout, console,
  });
  on.message({ data: { bifrostPin: 'pinned' }, source: page, ports: [] });
  const ask = (method, path, body) => {
    let answer;
    on.fetch({
      request: new Request(`https://ap.test${path}`, { method, body }),
      clientId: page.id,
      respondWith: (p) => (answer = p),
      waitUntil() {},
    });
    return answer;
  };
  return { ask, network };
}
const PIECE = '/api/file/upload/up_1?offset=0';
const answered = { status: 200, statusText: 'OK', headers: [['x-bifrost-via', 'pinned']], body: null };

test('a piece that takes 6 s on a live channel is waited for, and goes once', async () => {
  const asked = [];
  const { ask, network } = worker((req, port) => {
    asked.push(req);
    const beat = setInterval(() => port.postMessage({ beat: true }), 500);
    setTimeout(() => {
      clearInterval(beat);
      port.postMessage(answered);
      setTimeout(() => port.close(), 20);
    }, 6_000);
  });
  const r = await ask('PUT', PIECE, 'bytes');
  assert.equal(r.headers.get('x-bifrost-via'), 'pinned');
  assert.deepEqual(network, [], 'nothing over the edge');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].piece, true, 'the page is asked to beat');
});

test('a silent channel still gives way after 4 s, for a piece as for anything else', async () => {
  const ports = [];
  const { ask, network } = worker((req, port) => ports.push(port));
  const t0 = Date.now();
  await Promise.all([ask('PUT', PIECE, 'bytes'), ask('GET', '/api/build')]);
  assert.ok(Date.now() - t0 >= 3_900 && Date.now() - t0 < 5_500, `${Date.now() - t0} ms`);
  assert.deepEqual(network.sort(), ['GET /api/build', 'PUT /api/file/upload/up_1']);
  for (const p of ports) p.close();
});
