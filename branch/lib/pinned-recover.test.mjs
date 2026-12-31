// A lost pinned channel the page cannot get back (live 12-07 14:49–15:09Z, the owner's phone on
// the public door): 20 min in "pin-reconnecting", every request 503, the voice token hung 136 s,
// "my spoken message did not go through" — until they killed the page and refreshed, and it was
// pinned again within 2 s. The page now (1) bounds each reconnect attempt as a whole, (2) tries
// again the moment it is back on screen, (3) reloads itself once when it stays lost on screen.
// Run: node --test lib/pinned-recover.test.mjs   (the real lib/pinned.ts on a fake WebRTC peer;
//      the harness is lib/pinned-stall.test.mjs's)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { mock, test } from 'node:test';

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
const FP =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const store = new Map([
  [
    'bifrost.pin',
    JSON.stringify({ fp: FP, bridge: '', box: 'box', deviceId: 'dev_t', pairedAt: '' }),
  ],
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
    this.onmessage?.({
      data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    });
  }
  close() {
    this.readyState = 'closed';
  }
}
/** peers whose setRemoteDescription never settles (a page the phone froze mid-attempt) */
let hangRemote = 0;
/** offers the box answers 502 (the trunk up, the home link not) */
let failOffers = false;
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
    if (hangRemote > 0) {
      hangRemote--;
      return new Promise(() => {});
    }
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
/** every /offer the page sent: when */
let offers = [];
const fakeFetch = async (input, init) => {
  const url = String(typeof input === 'string' ? input : input.url);
  if (url.endsWith('/offer')) offers.push(Date.now());
  if (url.endsWith('/offer') && hangOffers > 0) {
    hangOffers--;
    return new Promise((_, fail) =>
      init?.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')))
    );
  }
  if (url.endsWith('/offer') && failOffers) return new Response('bad gateway', { status: 502 });
  if (url.endsWith('/offer'))
    return new Response(
      JSON.stringify({ type: 'answer', sdp: `a=fingerprint:sha-256 ${FP}\r\n` }),
      {
        headers: { 'content-type': 'application/json' },
      }
    );
  return new Response('{}', { headers: { 'content-type': 'application/json' } });
};

let n = 0;
/** a fresh page: its own pinned.ts instance, booted and pinned */
async function page() {
  box = makeBox();
  hangOffers = 0;
  hangRemote = 0;
  failOffers = false;
  offers = [];
  store.delete('bifrost.pin-reload');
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

/** a pinned page whose channel is then lost (the box stops answering: the stall watch ends it) */
async function lost() {
  const pg = await page();
  box.delay = () => null;
  pg.P.tunnelFetch(req('/api/tree')).catch(() => {});
  await run(30_000, () => pg.P.pinState().state !== 'pinned');
  assert.equal(pg.P.pinState().state, 'reconnecting', 'the channel is lost');
  return pg;
}

test(
  'a reconnect attempt that never settles (setRemoteDescription hangs) is given up within 18 s and tried again',
  timed(async () => {
    const { P } = await lost();
    box.delay = () => 0;
    hangRemote = 1; // the next attempt hangs after its offer was answered
    const before = box.pcs.length;
    const ms = await run(60_000, () => P.pinState().state === 'pinned');
    assert.equal(
      P.pinState().state,
      'pinned',
      'pinned again — the hung attempt did not hold every retry'
    );
    assert.ok(ms <= 20_000, `pinned again after ${ms} ms`);
    assert.equal(box.pcs.length, before + 2, 'one hung attempt, then one that opened');
    assert.ok(box.pcs[before].closed, 'the hung peer connection is closed');
  })
);

test(
  'back on screen, a page that lost its channel tries again at once (not after its backoff)',
  timed(async () => {
    const { P } = await lost();
    failOffers = true; // the box cannot be reached: retries back off to 8 s
    await run(30_000);
    assert.equal(P.pinState().state, 'reconnecting');
    failOffers = false;
    const n = offers.length;
    await run(100); // backoff timer not due yet: nothing goes
    const quiet = offers.length;
    P._visibleForTests();
    await run(300);
    assert.ok(offers.length > quiet, `an offer went at once (${n} → ${quiet} → ${offers.length})`);
    await run(2_000, () => P.pinState().state === 'pinned');
    assert.equal(P.pinState().state, 'pinned');
  })
);

test(
  'lost 45 s on screen: the page reloads itself once (the owner had to kill + refresh, 12-07 14:49–15:09Z), not again within 10 min',
  timed(async () => {
    const { P } = await lost();
    const reloads = [];
    P.pinRecovery.reload = (why) => reloads.push([Date.now(), why]);
    failOffers = true;
    const t0 = Date.now();
    await run(70_000, () => reloads.length > 0);
    assert.equal(reloads.length, 1, 'one reload');
    const after = reloads[0][0] - t0;
    assert.ok(after <= 60_000, `reloaded ${after} ms after the loss was found`);
    assert.match(reloads[0][1], /lost \d+ s ago/);
    assert.ok(
      JSON.parse(store.get('bifrost.pin-reload')).at,
      'remembered for the next page and the guard'
    );
    await run(5 * 60_000);
    assert.equal(reloads.length, 1, 'no second reload within 10 min');
  })
);

test(
  'no self-reload while hidden, with typed words in a box, or offline — and none when the channel comes back',
  timed(async () => {
    const doc = {
      visibilityState: 'hidden',
      fields: [],
      querySelectorAll: () => doc.fields,
      addEventListener() {},
    };
    globalThis.document = doc;
    try {
      const { P } = await lost();
      const reloads = [];
      P.pinRecovery.reload = (why) => reloads.push(why);
      failOffers = true;
      await run(90_000);
      assert.equal(reloads.length, 0, 'hidden: no reload');
      doc.visibilityState = 'visible';
      doc.fields = [{ value: 'half a sentence' }];
      P._visibleForTests();
      await run(90_000);
      assert.equal(reloads.length, 0, 'unsent text: no reload');
      doc.fields = [];
      navigator.onLine = false;
      await run(60_000);
      assert.equal(reloads.length, 0, 'offline: no reload');
      navigator.onLine = true;
      failOffers = false;
      box.delay = () => 0;
      await run(20_000, () => P.pinState().state === 'pinned');
      assert.equal(P.pinState().state, 'pinned');
      await run(120_000);
      assert.equal(reloads.length, 0, 'pinned again: no reload');
    } finally {
      delete globalThis.document;
      delete navigator.onLine;
    }
  })
);

test(
  'the page a self-reload made keeps "had the channel": a box still down leaves it reconnecting (nothing sent), never on the trunk\'s TLS',
  timed(async () => {
    // the record a self-reload left (checkStuck), seconds ago
    store.set('bifrost.pin-reload', JSON.stringify({ at: Date.now() - 2_000, why: 'test' }));
    box = makeBox();
    offers = [];
    failOffers = true; // the box still cannot be reached
    hangOffers = 0;
    hangRemote = 0;
    globalThis.fetch = fakeFetch;
    const P = await import(`./pinned.ts?page=${++n}`);
    P.bootPinned();
    await run(20_000);
    assert.equal(P.pinState().state, 'reconnecting', 'reconnecting — not fallback');
    assert.ok(offers.length >= 2, 'it keeps trying');
    failOffers = false;
    await run(20_000, () => P.pinState().state === 'pinned');
    assert.equal(P.pinState().state, 'pinned', 'and pins once the box answers');
  })
);

test(
  'control: a first contact with no channel still falls back as before (no self-reload record)',
  timed(async () => {
    store.delete('bifrost.pin-reload');
    box = makeBox();
    offers = [];
    failOffers = true;
    globalThis.fetch = fakeFetch;
    const P = await import(`./pinned.ts?page=${++n}`);
    P.bootPinned();
    await run(20_000);
    assert.equal(P.pinState().state, 'fallback');
    failOffers = false;
  })
);

test(
  'back on screen while an attempt from the background hangs (its offer stuck): a fresh attempt goes at once (live 12-07 18:50:13Z: 14 s)',
  timed(async () => {
    const { P, states } = await lost();
    hangOffers = 100; // every offer hangs until its 8 s abort, like the phone's frozen network
    // the page keeps trying in the background: wait for an attempt whose offer has hung 2.5 s
    // (it would hang until its 8 s abort; the live one was older still)
    const mark = offers.length;
    await run(
      30_000,
      () => offers.length > mark && Date.now() - offers[offers.length - 1] >= 2_500
    );
    const age = Date.now() - offers[offers.length - 1];
    assert.ok(
      offers.length > mark && age >= 2_500 && age < 8_000,
      `an attempt in flight, ${age} ms old`
    );
    hangOffers = 0; // the network is back with the screen
    const t0 = Date.now();
    P._visibleForTests();
    await run(5_000, () => P.pinState().state === 'pinned');
    assert.equal(P.pinState().state, 'pinned');
    const ms = Date.now() - t0;
    assert.ok(
      ms <= 1_500,
      `pinned again ${ms} ms after coming on screen (the stale attempt is not waited out)`
    );
    assert.match(
      P.pinState().why,
      /again after \d+ attempt\(s\), \d+ s/,
      'the diagnostics say how long it took'
    );
  })
);
