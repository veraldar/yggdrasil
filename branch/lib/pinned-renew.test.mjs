// The pinned peer's credential must be renewed BEFORE the access token runs out (live 12-02).
// The bridge binds each peer to the token its /offer carried (trunk/src/bridge.rs): from the
// token's expiry it refuses the peer's requests (401 expired), 30 s later it severs the peer.
// The page renewed on a fixed 12-minute interval counted from the PAGE's start, but the phone
// loads a new page every few minutes (navigation, Android reloading a backgrounded tab) and each
// one goes out with the token it finds — on 12-02 a page that started with 2 min left on its
// token (19:56:47, token out 19:58:59) never renewed in time: its requests were refused at the
// expiry (19:59:16 api.diag, 20:14:16 api.diag + api.artifact + api.session.messages, 16:13:09,
// 18:22:45) and only then refreshed ("4 refreshes came after the token had expired" while awake).
// Run: node --test lib/pinned-renew.test.mjs   (the real lib/pinned.ts on a fake WebRTC peer)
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

// ---- the phone's world: one origin, its localStorage shared by every page --------------------
const FP =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const PIN = [
  'bifrost.pin',
  JSON.stringify({ fp: FP, bridge: '', box: 'box', deviceId: 'dev_t', pairedAt: '' }),
];
const store = new Map();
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

const TTL_MS = 15 * 60_000; // lib/devices.ts ACCESS_TTL_MS
const GRACE_MS = 30_000; // trunk/src/bridge.rs EXPIRY_GRACE_MS
const AUTH = 5;
const dec = new TextDecoder();

/** the box: the app's token registry + the bridge's peers, each bound to the token it was given */
function makeBox(ttl = TTL_MS) {
  const box = {
    ttl, // how long an access token lives (BIFROST_ACCESS_TTL_S)
    tokens: new Map(), // access token → expiry (ms)
    cookie: '', // the access cookie the phone's browser holds
    refreshes: [], // when /api/pair/refresh was answered
    peers: [], // { exp, cut } per /offer
    lapses: [], // [when, why] a peer was past its token: requests refused / severed
  };
  box.issue = (now) => {
    const t = `bfnd-${box.tokens.size + 1}`;
    box.tokens.set(t, now + box.ttl);
    box.cookie = t;
    return t;
  };
  /** the bridge's 500 ms sweep, plus what the peer's requests would meet */
  box.sweep = (now) => {
    for (const p of box.peers) {
      if (p.cut || p.pc.closed) continue;
      if (now > p.exp + GRACE_MS) {
        p.cut = now;
        box.lapses.push([now, 'severed']);
        p.pc.dc.readyState = 'closed';
        p.pc.dc.onclose?.();
      } else if (now > p.exp && !p.refused) {
        p.refused = now;
        box.lapses.push([now, 'requests refused (401 expired)']);
      }
    }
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
  constructor(peer) {
    this.peer = peer;
  }
  open() {
    this.readyState = 'open';
    this.onopen?.();
  }
  send(b) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    const f = new Uint8Array(b);
    if (f[0] === AUTH) {
      // the bridge: rebind the peer to the fresh token (same device)
      const exp = box.tokens.get(dec.decode(f.subarray(5)));
      if (exp) {
        this.peer.exp = exp;
        this.peer.refused = 0;
      }
    }
  }
  close() {
    this.readyState = 'closed';
  }
}
class FakePC {
  iceGatheringState = 'complete';
  connectionState = 'new';
  closed = false;
  createDataChannel() {
    this.peer = { pc: this, exp: 0 };
    box.offering = this.peer; // the peer the next /offer admits
    this.dc = new FakeDC(this.peer);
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
    this.closed = true;
    this.dc.readyState = 'closed';
  }
  async getStats() {
    return new Map();
  }
}
globalThis.RTCPeerConnection = FakePC;

const json = (b, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const fakeFetch = async (input) => {
  const url = String(typeof input === 'string' ? input : input.url);
  const now = Date.now();
  if (url.endsWith('/offer')) {
    // the /offer gate: the access cookie must be live; the peer is bound to it
    const exp = box.tokens.get(box.cookie) || 0;
    if (exp <= now)
      return json({ error: 'device token required', why: 'expired', reauth: 'refresh' }, 401);
    box.offering.exp = exp;
    box.offering.offered = exp; // the token the /offer bound it to
    box.peers.push(box.offering);
    return json({ type: 'answer', sdp: `a=fingerprint:sha-256 ${FP}\r\n` });
  }
  if (url.endsWith('/api/pair/refresh')) {
    box.refreshes.push(now);
    const t = box.issue(now);
    return json({ id: 'dev_t', name: 'phone', accessToken: t, expiresIn: box.ttl / 1000 });
  }
  return json({});
};

let n = 0;
/** the page in front: timers created now belong to it (a page that leaves takes them along) */
let current = null;
function trackTimers() {
  const si = globalThis.setInterval;
  const st = globalThis.setTimeout;
  globalThis.setInterval = (...a) => {
    const h = si(...a);
    current?.timers.push(h);
    return h;
  };
  globalThis.setTimeout = (...a) => {
    const h = st(...a);
    current?.timers.push(h);
    return h;
  };
}

/** a fresh page of the app: its own pinned.ts instance (and its own window.fetch), booted */
async function page() {
  if (current) leave(current);
  const pg = { timers: [], pcs: [] };
  current = pg;
  globalThis.fetch = fakeFetch;
  const before = box.peers.length;
  pg.P = await import(`./pinned.ts?page=${++n}`);
  pg.P.bootPinned();
  await run(2_000);
  assert.equal(pg.P.pinState().state, 'pinned', 'the page pinned its channel');
  pg.peers = box.peers.slice(before);
  return pg;
}

/** the page goes (navigation, a tab Android discards): its timers and its peer connection end */
function leave(pg) {
  for (const h of pg.timers) {
    clearInterval(h);
    clearTimeout(h);
  }
  for (const p of pg.peers || []) p.pc.closed = true;
  if (current === pg) current = null;
}

/** let `ms` of mocked time pass in 100 ms steps; the bridge sweeps as it goes */
async function run(ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
    box.sweep(Date.now());
    mock.timers.tick(100);
  }
  for (let i = 0; i < 5; i++) await new Promise((ok) => setImmediate(ok));
}

function timed(f, ttl = TTL_MS) {
  return async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_796_160_000_000 });
    trackTimers();
    store.clear();
    store.set(...PIN);
    box = makeBox(ttl);
    current = null;
    try {
      await f();
    } finally {
      if (current) leave(current);
      mock.timers.reset();
    }
  };
}

const min = (m) => m * 60_000;

// ---- the cases ---------------------------------------------------------------------------------

test(
  'a page that starts with 2 min left on the token renews its peer before the token runs out (12-02 19:56:47)',
  timed(async () => {
    // an earlier page refreshed (the token in the cookie now) — through the app's own fetch — and left
    const first = await page();
    await window.fetch('/api/pair/refresh', { method: 'POST' });
    const tokenOut = box.tokens.get(box.cookie);
    leave(first);
    // 13 min after that refresh the phone loads a new page: 2 min left on the token
    await run(tokenOut - Date.now() - min(2));
    const P = (await page()).P;
    const peer = box.peers.at(-1);
    assert.equal(peer.offered, tokenOut, 'the new peer was bound to the token it found');
    await run(min(4)); // past the token's expiry and the bridge's grace
    assert.deepEqual(box.lapses, [], 'the peer never met an expired token');
    assert.ok(peer.exp > tokenOut, 'the peer was handed a fresh token');
    assert.ok(box.refreshes.at(-1) < tokenOut, 'renewed before the token ran out, not after');
    assert.equal(P.pinState().state, 'pinned');
  })
);

test(
  'a page that stays open an hour keeps its peer fresh, with about one renewal per token',
  timed(async () => {
    const { P } = await page(); // nothing known about the token yet (the first start after this change)
    await run(min(60));
    assert.deepEqual(box.lapses, [], 'the peer never met an expired token');
    assert.equal(box.peers.length, 1, 'one peer the whole hour: never severed, never reopened');
    assert.ok(box.peers[0].exp > Date.now(), 'its token is live');
    assert.ok(
      box.refreshes.length <= 7,
      `${box.refreshes.length} refreshes in an hour (tokens live 15 min)`
    );
    assert.equal(P.pinState().state, 'pinned');
  })
);

test(
  'pages that come and go every 3 minutes never let the open one lapse (12-02 20:00–20:14)',
  timed(async () => {
    await page();
    for (let i = 0; i < 10; i++) {
      await run(min(3));
      await page(); // the last page leaves, the next one starts
    }
    await run(min(3));
    assert.deepEqual(box.lapses, [], 'no open page met an expired token');
    assert.ok(box.refreshes.length <= 6, `${box.refreshes.length} refreshes in 33 min`);
  })
);

test(
  "a rig's 30 s tokens (scripts/v09-ladder.sh) are renewed in time too, not on every look",
  timed(async () => {
    await page();
    await run(min(5));
    assert.deepEqual(box.lapses, [], 'the peer never met an expired token');
    assert.equal(box.peers.length, 1, 'one peer: never severed, never reopened');
    // a fifth of the life before the expiry: every 24 s (not every 20 s look, not 3 min early)
    assert.ok(
      box.refreshes.length >= 11 && box.refreshes.length <= 14,
      `${box.refreshes.length} refreshes in 5 min`
    );
  }, 30_000)
);
