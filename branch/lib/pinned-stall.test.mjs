// A pinned channel that carries nothing back (live 12-01 21:22:56–21:23:16Z): the phone's page
// kept it "pinned" for ~20 s because a Link only ended on its data channel's close or the peer
// connection's "failed". Chrome reports those late (ICE consent, ~20–30 s). Every request meanwhile
// took the service worker's 4 s detour, and the voice signal (a TunnelWebSocket) had none.
// The page now finds the stall itself: a request waits for its answer while nothing at all moves
// on the channel, and a probe gets no answer either → the link is ended and opened again.
// Run: node --test lib/pinned-stall.test.mjs   (the real lib/pinned.ts on a fake WebRTC peer)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { mock, test } from 'node:test';
import { gzipSync } from 'node:zlib';

// lib/pinned.ts uses TypeScript parameter properties, which node's type stripping refuses:
// transpile it (and lib/p2p.ts) with the repo's own typescript
const ts = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@/lib/p2p') return next(new URL('./p2p.ts', import.meta.url).href, ctx);
    if (spec === '@/lib/home-proof') return next(new URL('./home-proof.ts', import.meta.url).href, ctx);
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (/\/lib\/(pinned|p2p|home-proof)\.ts(\?|$)/.test(url)) {
      const src = readFileSync(new URL(url.replace(/\?.*$/, '')), 'utf8');
      const out = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: 'module', source: out.outputText, shortCircuit: true };
    }
    return next(url, ctx);
  },
});

// ---- the page's world ------------------------------------------------------------------------
const FP = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const store = new Map([
  ['bifrost.pin', JSON.stringify({ fp: FP, bridge: '', box: 'box', deviceId: 'dev_t', pairedAt: '' })],
]);
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};
globalThis.dispatchEvent ??= () => true;
globalThis.location = { protocol: 'https:', host: 'ap.test', href: 'https://ap.test/session/main' };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;
const enc = new TextEncoder();
const dec = new TextDecoder();
const frame = (kind, id, payload = new Uint8Array(0)) => {
  const f = new Uint8Array(5 + payload.length);
  f[0] = kind;
  new DataView(f.buffer).setUint32(1, id);
  f.set(payload, 5);
  return f;
};

/** the box's bridge: answers each request head after `delay(path)` ms (null = never) */
function makeBox() {
  const box = {
    delay: () => 0,
    opens: [], // every request head that reached it: [path, at]
    pcs: [],
    raw: null, // (request head) → the whole answer's bytes, sent in 16 KB frames
  };
  box.onFrame = (dc, f) => {
    if (f[0] !== OPEN) return;
    const id = new DataView(f.buffer, f.byteOffset).getUint32(1);
    const path = dec.decode(f.subarray(5)).split(' ')[1] || '';
    box.opens.push([path, Date.now()]);
    const ms = box.delay(path, dc);
    if (ms === null) return;
    setTimeout(() => {
      if (dc.readyState !== 'open') return;
      if (box.raw) {
        const b = box.raw(dec.decode(f.subarray(5)));
        for (let o = 0; o < b.length; o += 16384) dc.deliver(frame(DATA, id, b.subarray(o, o + 16384)));
        return dc.deliver(frame(CLOSE, id));
      }
      const head = path.startsWith('/rtc')
        ? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        : 'HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok';
      dc.deliver(frame(DATA, id, enc.encode(head)));
      if (!path.startsWith('/rtc')) dc.deliver(frame(CLOSE, id));
    }, ms);
  };
  return box;
}
let box = makeBox();

class FakeDC {
  readyState = 'connecting';
  bufferedAmount = 0;
  binaryType = 'blob';
  onmessage = null;
  onclose = null;
  onopen = null;
  open() {
    this.readyState = 'open';
    this.onopen?.();
  }
  send(b) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    box.onFrame(this, new Uint8Array(b));
  }
  deliver(bytes) {
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });
  }
  close() {
    this.readyState = 'closed';
  }
}
class FakePC {
  iceGatheringState = 'complete';
  connectionState = 'new';
  closed = false;
  constructor() {
    box.pcs.push(this);
  }
  createDataChannel() {
    this.dc = new FakeDC();
    return this.dc;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\n' };
  }
  async setLocalDescription(d) {
    this.localDescription = d;
  }
  async setRemoteDescription() {
    setTimeout(() => this.dc.open(), 10);
  }
  addEventListener() {}
  close() {
    this.closed = true; // per spec: no event fires on a local close
    this.dc.readyState = 'closed';
  }
  async getStats() {
    return new Map();
  }
}
globalThis.RTCPeerConnection = FakePC;
/** offers that get no answer at all (a dead keep-alive connection): they end only on abort */
let hangOffers = 0;
const fakeFetch = async (input, init) => {
  const url = String(typeof input === 'string' ? input : input.url);
  if (url.endsWith('/offer') && hangOffers > 0) {
    hangOffers--;
    return new Promise((_, fail) =>
      init?.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')))
    );
  }
  if (url.endsWith('/offer'))
    return new Response(JSON.stringify({ type: 'answer', sdp: `a=fingerprint:sha-256 ${FP}\r\n` }), {
      headers: { 'content-type': 'application/json' },
    });
  return new Response('{}', { headers: { 'content-type': 'application/json' } });
};

let n = 0;
/** a fresh page: its own pinned.ts instance, booted and pinned */
async function page() {
  box = makeBox();
  hangOffers = 0;
  globalThis.fetch = fakeFetch;
  const P = await import(`./pinned.ts?page=${++n}`);
  const states = [];
  P.onPinState((s) => states.push([s, Date.now()]));
  P.bootPinned();
  await run(2_000);
  assert.equal(P.pinState().state, 'pinned', 'the page pinned its channel');
  return { P, states };
}

/** let `ms` of mocked time pass, in 100 ms steps, flushing promises between them */
async function run(ms, until = () => false) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
    if (until()) break;
    mock.timers.tick(100);
  }
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
  return Date.now() - t0;
}

/** let time pass until `p` settles (at most `ms`): its value, or null when it did not */
async function settle(p, ms) {
  let done = false;
  let val;
  let err;
  p.then(
    (v) => ((done = true), (val = v)),
    (e) => ((done = true), (err = e))
  );
  await run(ms, () => done);
  if (err) throw err;
  return done ? val : null;
}

function timed(f) {
  return async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_796_160_000_000 });
    try {
      await f();
    } finally {
      mock.timers.reset();
    }
  };
}

const req = (url) => ({ method: 'GET', url, headers: [], body: null });

// ---- the cases ---------------------------------------------------------------------------------

test(
  'the 12-01 stall: the channel carries nothing back → the page ends it within 8 s and opens it again',
  timed(async () => {
    const { P } = await page();
    box.delay = () => null; // the box never answers again on this channel
    const first = box.pcs[0];
    let failed = null;
    P.tunnelFetch(req('/api/session/main/messages?limit=60')).catch((e) => (failed = e));
    const ms = await run(30_000, () => P.pinState().state !== 'pinned');
    assert.equal(P.pinState().state, 'reconnecting', 'the stall is found: the channel is lost');
    assert.ok(ms <= 8_000, `found after ${ms} ms (the service worker gives up after 4 s; Chrome ~20–30 s)`);
    assert.ok(first.closed, 'the stalled peer connection is closed, not left consenting');
    await run(100);
    assert.ok(failed, 'the request that waited is ended, not left hanging');
    // the box answers on the new channel: pinned again, requests flow
    box.delay = () => 0;
    await run(5_000, () => P.pinState().state === 'pinned');
    assert.equal(P.pinState().state, 'pinned');
    assert.equal(box.pcs.length, 2);
    const r = await settle(P.tunnelFetch(req('/api/tree')), 2_000);
    assert.equal(r?.status, 200);
  })
);

test(
  "the voice signal on a stalled channel is closed within 8 s (its connect can go again), not left to LiveKit's 15 s",
  timed(async () => {
    const { P } = await page();
    box.delay = () => null;
    const ws = new P.TunnelWebSocket('wss://ap.test/rtc/v1?access_token=x');
    let closed = 0;
    const t0 = Date.now();
    ws.onclose = () => (closed = Date.now() - t0);
    await run(30_000, () => closed > 0);
    assert.ok(closed > 0 && closed <= 8_000, `signal closed after ${closed} ms`);
  })
);

test(
  'a reconnect whose /offer never answers (rig 12-02: hung 28 s) is given up after 8 s and tried again',
  timed(async () => {
    const { P } = await page();
    box.delay = () => null;
    P.tunnelFetch(req('/api/tree')).catch(() => {});
    await run(30_000, () => P.pinState().state !== 'pinned');
    assert.equal(P.pinState().state, 'reconnecting');
    // the next offer goes into a connection that never answers; the one after it works
    hangOffers = 1;
    box.delay = () => 0;
    const ms = await run(60_000, () => P.pinState().state === 'pinned');
    assert.equal(P.pinState().state, 'pinned', 'the channel is back');
    assert.ok(ms <= 12_000, `back after ${ms} ms (a hung offer must not stop the retries)`);
  })
);

test(
  'a slow answer on a channel that is alive is no stall: the probe is answered, the channel stays',
  timed(async () => {
    const { P, states } = await page();
    // the brain takes 12 s to answer this one; everything else answers at once
    box.delay = (path) => (path.startsWith('/api/slow') ? 12_000 : 0);
    const t0 = Date.now();
    const r = await settle(P.tunnelFetch(req('/api/slow')), 20_000);
    assert.ok(r, 'the slow answer arrived');
    assert.equal(r.status, 200);
    assert.ok(Date.now() - t0 >= 12_000);
    assert.equal(P.pinState().state, 'pinned');
    assert.deepEqual(
      states.filter(([, t]) => t >= t0).map(([s]) => s),
      [],
      'never left pinned'
    );
    assert.equal(box.pcs.length, 1, 'no second channel');
  })
);

test(
  'a big upload still draining is no stall, though no answer comes back for 20 s',
  timed(async () => {
    const { P } = await page();
    const dc = box.pcs[0].dc;
    // the upload sits in the send queue and drains slowly; the box answers once it has it all
    // (an ordered channel: nothing of ours comes back before it)
    dc.bufferedAmount = 2_000_000;
    const drain = setInterval(() => {
      dc.bufferedAmount = Math.max(0, dc.bufferedAmount - 100_000);
    }, 1_000);
    box.delay = (_p, c) => (c.bufferedAmount > 0 ? 20_000 : 0);
    const r = await settle(
      P.tunnelFetch({ method: 'PUT', url: '/api/file/upload/up_1?offset=0', headers: [], body: new ArrayBuffer(8) }),
      25_000
    );
    clearInterval(drain);
    assert.ok(r, 'the upload got its answer');
    assert.equal(P.pinState().state, 'pinned');
    assert.equal(box.pcs.length, 1, 'never torn down');
  })
);

test(
  'a carried request that is cancelled before its answer ends: the box is told, the caller is not left waiting',
  timed(async () => {
    const { P } = await page();
    box.delay = (path) => (path.startsWith('/api/tts') ? null : 0);
    const closed = [];
    const onFrame = box.onFrame;
    box.onFrame = (dc, f) => {
      if (f[0] === CLOSE) closed.push(new DataView(f.buffer, f.byteOffset).getUint32(1));
      onFrame(dc, f);
    };
    const ac = new AbortController();
    let err = null;
    P.tunnelFetch({ method: 'POST', url: '/api/tts/stream', headers: [], body: new ArrayBuffer(8) }, ac.signal).catch(
      (e) => (err = e)
    );
    await run(1_000);
    assert.equal(closed.length, 0);
    ac.abort();
    await run(200);
    assert.equal(err?.name, 'AbortError');
    assert.equal(closed.length, 1, 'CLOSE went to the box: it drops its side');
    assert.equal(P.pinState().state, 'pinned');
  })
);

test(
  'an idle channel is never probed and never ended',
  timed(async () => {
    const { P } = await page();
    const before = box.opens.length;
    await run(120_000);
    assert.equal(P.pinState().state, 'pinned');
    assert.equal(box.opens.length, before, 'no probe on a channel nobody waits on');
  })
);

test(
  'a gzipped, chunked /api/tree (12-25: 1.25 MB → 353 KB) is asked for as gzip and reads as plain JSON',
  timed(async () => {
    const { P } = await page();
    const rows = Array.from({ length: 900 }, (_, i) => ({ id: `ses_${i}`, card: Array.from({ length: 60 }, (_, k) => `é${((i * 60 + k) * 2654435761) % 2 ** 32}`).join(' ') }));
    let asked = '';
    box.raw = (head) => {
      asked = head;
      const gz = gzipSync(JSON.stringify(rows));
      assert.ok(gz.length > 10 * 16384, 'many frames, as the real one');
      // chunk sizes that never line up with the frames
      const parts = [Buffer.from('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-encoding: gzip\r\ntransfer-encoding: chunked\r\n\r\n')];
      for (let o = 0; o < gz.length; o += 10_007) {
        const c = gz.subarray(o, o + 10_007);
        parts.push(Buffer.from(`${c.length.toString(16)}\r\n`), c, Buffer.from('\r\n'));
      }
      return new Uint8Array(Buffer.concat([...parts, Buffer.from('0\r\n\r\n')]));
    };
    const res = await settle(P.tunnelFetch(req('/api/tree')), 1_000);
    assert.match(asked, /accept-encoding: gzip/i);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), null, 'the page sees it unpacked');
    assert.deepEqual(await res.json(), rows);
  })
);

test(
  'does the channel answer? (voice asks after a silence, live 12-25): yes when the answer comes, no in silence or once lost',
  timed(async () => {
    const { P } = await page();
    // slow, never lost: something else keeps moving on the channel meanwhile
    box.delay = (path) => (path === '/api/build' ? 4_000 : 0);
    const alive = setInterval(() => box.pcs[0].dc.deliver(frame(DATA, 9_999, enc.encode('x'))), 1_000);
    const t0 = Date.now();
    assert.equal(await settle(P.pinSource.answers(20_000), 30_000), true);
    const ms = Date.now() - t0;
    assert.ok(ms >= 4_000 && ms < 4_500, `${ms} ms: with the answer, not before`);
    // nothing within the bound
    assert.equal(await settle(P.pinSource.answers(2_000), 3_000), false);
    clearInterval(alive);
    assert.equal(P.pinState().state, 'pinned');
    // the channel goes while it waits
    box.delay = () => null;
    const r = P.pinSource.answers(20_000);
    assert.equal(await settle(r, 9_000), false);
    assert.equal(P.pinState().state, 'reconnecting', 'the stall watch found the loss, and said so');
  })
);
