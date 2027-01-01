/**
 * The pinned channel — after pairing, the phone's app traffic rides a WebRTC
 * data channel to the box, end to end, keyed by the box identity the pairing
 * QR pinned (docs/own-trunk.md, "What the server can see").
 *
 * Through the trunk the access point terminates the app's TLS: whoever runs
 * the VPS could read every API call. So once a pin exists, this module opens
 * a data channel `tun` to the box's bridge (signaling: POST /offer through the
 * ap — its answer must carry the pinned DTLS fingerprint, or the phone refuses
 * it before a byte flows), media path: ICE over TCP via the trunk's :443 (or
 * the LAN). Over it ride raw HTTP/1.1 streams — the bridge applies the same
 * law as the access point's edge (ap.rs: device gate, one request per stream,
 * websocket upgrades) with the device credential it bound at /offer.
 *
 *   - /api/* (except /api/pair/*: pairing is first contact) and /rtc/* — every
 *     fetch, EventSource, <img>/<audio>/<iframe> — reach it through the
 *     service worker (public/sw.js), which asks this page to carry them;
 *   - WebSockets to /rtc (LiveKit's signaling) through `TunnelWebSocket`: the
 *     LiveKit DTLS fingerprint then arrives over the pinned channel, so the
 *     VPS cannot swap it either.
 *
 * States (the indicator, components/pin-state.tsx): off (no pin) · connecting
 * (requests wait) · pinned · fallback (the channel cannot come up: the trunk's
 * TLS carries the app, as before) · reconnecting (this page HAD the channel and
 * lost it — the box restarting, the network blinking: requests wait, then get a
 * 503, and the channel is opened again with backoff; nothing goes to the
 * trunk's TLS — fallback is a first-contact answer only; the spoken reply alone does not wait, it
 * takes the trunk's TLS at once: public/sw.js speak) · refused (the box key
 * did not match: a man in the middle — nothing is sent, nothing falls back).
 */
import { useSyncExternalStore } from 'react';
import { HOME_DOOR, PROVE, isHomeHint, proveHome } from '@/lib/home-proof';
import { type Pin, PinMismatch, assertPinned, loadPin, normFp } from '@/lib/p2p';

export type PinState = 'off' | 'connecting' | 'pinned' | 'fallback' | 'reconnecting' | 'refused';

/** D3 alarm wording when the trunk directory's door pin changed from the one remembered on this device. */
export const PIN_CHANGED_ALARM = "this computer's key changed — the channel is blocked";
export const TRUNK_PIN_KEY = 'bifrost.trunk.pin';
export const TRUNK_PINS_KEY = 'bifrost.trunk.pins';

export type TrunkPin = {
  fp: string;
  rootId?: string;
  rootName?: string;
  savedAt: string;
  door?: boolean;
};

export function loadTrunkPins(): Record<string, TrunkPin> {
  const out: Record<string, TrunkPin> = {};
  try {
    const raw = JSON.parse(localStorage.getItem(TRUNK_PINS_KEY) || 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const p = v as Partial<TrunkPin> | null;
        if (k && p && typeof p.fp === 'string' && p.fp) {
          out[k] = {
            fp: p.fp,
            rootId: typeof p.rootId === 'string' ? p.rootId : k,
            rootName: typeof p.rootName === 'string' ? p.rootName : undefined,
            savedAt: typeof p.savedAt === 'string' ? p.savedAt : '',
            door: p.door === true ? true : undefined,
          };
        }
      }
    }
    // Migrate legacy single-entry bifrost.trunk.pin if present
    const legacy = JSON.parse(
      localStorage.getItem(TRUNK_PIN_KEY) || 'null'
    ) as Partial<TrunkPin> | null;
    if (legacy && typeof legacy.fp === 'string' && legacy.fp) {
      const key = typeof legacy.rootId === 'string' && legacy.rootId ? legacy.rootId : '_door';
      if (!out[key]) {
        out[key] = {
          fp: legacy.fp,
          rootId: legacy.rootId,
          rootName: legacy.rootName,
          savedAt: typeof legacy.savedAt === 'string' ? legacy.savedAt : '',
          door: true,
        };
      }
      localStorage.setItem(TRUNK_PINS_KEY, JSON.stringify(out));
      localStorage.removeItem(TRUNK_PIN_KEY);
    }
  } catch {
    /* private mode or corrupt storage */
  }
  return out;
}

export function saveTrunkPins(pins: Record<string, TrunkPin>): void {
  try {
    localStorage.setItem(TRUNK_PINS_KEY, JSON.stringify(pins));
  } catch {
    /* private mode */
  }
}

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;
const AUTH = 5;
const CHUNK = 16 * 1024;
const CONNECT_MS = 8_000;
/** after a lost channel: the first retry, and the most it waits between two */
const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 8_000;
/** The bridge binds a peer to the access token its /offer carried (tokens live 15 min,
 *  lib/devices.ts): from that token's expiry it refuses the peer's requests (401 expired), 30 s
 *  later it severs the peer. So the page renews RENEW_LEAD_MS (or a fifth of the token's life,
 *  when shorter) before the token its peer holds runs out — a timer set for that moment, and a
 *  look every RENEW_CHECK_MS besides. Not "every 12 min from the page's start" (live 12-02: the
 *  phone loads a new page every few minutes, each went out with the token it found, and one that
 *  started with 2 min left met the expiry first — its requests refused, then a refresh). */
const RENEW_LEAD_MS = 3 * 60_000;
const RENEW_CHECK_MS = 20_000;
/** after a refused or failed refresh: the next try (the app's own 401 → /pair path decides) */
const RENEW_RETRY_MS = 60_000;
const REFRESH_EVERY_MS = 12 * 60_000; // access tokens live 15 min (lib/devices.ts)
/** when the access token in the cookie is due for renewal (this phone's clock, ms) — every page
 *  of the app reads it: the cookie is httpOnly, only pairing and refresh answers say (`expiresIn`) */
const RENEW_KEY = 'bifrost.access-renew-at';
/** A channel can stall and still say "open": live 12-01 21:22:56–21:23:16Z it carried nothing
 *  back for ~20 s before Chrome closed it (ICE consent takes ~20–30 s). Every request meanwhile
 *  waited out the service worker's 4 s and took the trunk's TLS; the voice signal has no such
 *  detour. So the page watches it: a request that waits STALL_MS for its first byte while
 *  nothing at all moves on the channel (no byte in, our own send queue not draining) sends one
 *  small PROBE; when that gets nothing back in PROBE_MS either, the channel is ended and opened
 *  again. An idle channel is never probed; a slow answer on a live one is answered around by
 *  the probe; a big upload drains its queue, which counts as moving. */
const STALL_MS = 3_000;
const PROBE_MS = 3_000;
const WATCH_MS = 500;
const PROBE_PATH = '/api/build'; // the app's cheapest answer (a build id), no brain behind it
/** One reconnect attempt as a whole (offer, answer, the channel opening) ends within OPEN_MS.
 *  Only its /offer fetch was bounded: a peer whose createOffer / setRemoteDescription never
 *  settles held `opening` — and with it every later retry — for good. */
const OPEN_MS = 2 * CONNECT_MS + 2_000;
/** A lost channel that a VISIBLE page cannot get back gets one reload: live 12-07 14:49–15:09Z
 *  the owner's phone sat 20 min in "pin-reconnecting" (every request 503, the voice token hung
 *  136 s, "my spoken message did not go through") until they killed the page and refreshed —
 *  then it was pinned again within 2 s. The page now does that itself: lost for STUCK_MS, the
 *  page visible for VISIBLE_GRACE_MS (back from the background, it first gets its own try), at
 *  most once per RELOAD_EVERY_MS, never with unsent text in a box, never offline. A reloaded
 *  page that finds no channel falls back (lib/pinned.ts connect), so this cannot loop. */
const STUCK_MS = 45_000;
const VISIBLE_GRACE_MS = 15_000;
const RELOAD_EVERY_MS = 10 * 60_000;
const STUCK_CHECK_MS = 5_000;
/** Back on screen while an attempt is in flight that is older than this: it was most likely started
 *  while the phone held the page in the background (its /offer stuck behind a frozen network), so it
 *  is given up and a fresh one goes at once. Live 12-07 18:50:13Z: on screen again, the page waited
 *  for such an attempt to time out — re-pinned only 14 s later, the voice room meanwhile dead. */
const KICK_STALE_MS = 1_500;
/** the last self-reload ({at, why}): its guard, and the next page says it in the diagnostics */
export const RELOAD_KEY = 'bifrost.pin-reload';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** paths that ride the pinned channel (everything else is the app shell or first contact) */
export function tunnelled(path: string): boolean {
  return (
    (path.startsWith('/api/') &&
      !path.startsWith('/api/pair') &&
      path !== PROVE &&
      path !== HOME_DOOR) ||
    path === '/rtc' ||
    path.startsWith('/rtc/')
  );
}

function frame(kind: number, id: number, payload?: Uint8Array): Uint8Array {
  const f = new Uint8Array(5 + (payload?.length || 0));
  f[0] = kind;
  new DataView(f.buffer).setUint32(1, id);
  if (payload) f.set(payload, 5);
  return f;
}

type Sink = { data: (b: Uint8Array) => void; close: () => void };

class Link {
  private streams = new Map<number, Sink>();
  private next = 1;
  onClose: (why: string) => void = () => {};
  /** streams still waiting for their first byte from the box → when they went out */
  private waiting = new Map<number, number>();
  /** the last time the channel showed life: a byte in, or our send queue draining */
  moved = Date.now();
  /** the last byte that came IN: the only proof the box is there (our queue drains into a dead
   *  radio too, which can hold the stall watch back for 10 s and more: rig 12-25) */
  heard = Date.now();
  private buffered = 0;
  /** when the probe went out (0: none in flight) */
  private probedAt = 0;
  private watch: ReturnType<typeof setInterval>;

  constructor(
    readonly pc: RTCPeerConnection,
    private dc: RTCDataChannel,
    /** when the token this peer is bound to is due for renewal (0: not known — at once) */
    public renewAt: number
  ) {
    dc.binaryType = 'arraybuffer';
    dc.onmessage = (e) => {
      this.moved = this.heard = Date.now();
      const b = new Uint8Array(e.data as ArrayBuffer);
      if (b.length < 5) return;
      const id = new DataView(b.buffer, b.byteOffset).getUint32(1);
      this.waiting.delete(id);
      const s = this.streams.get(id);
      if (!s) return;
      if (b[0] === DATA) s.data(b.subarray(5));
      else if (b[0] === CLOSE) {
        this.streams.delete(id);
        s.close();
        this.send(frame(CLOSE, id)); // the box's side of the stream ends too
      }
    };
    dc.onclose = () => this.end('channel closed');
    pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.end(`peer ${pc.connectionState}`);
    });
    this.watch = setInterval(() => this.check(), WATCH_MS);
  }

  get up() {
    return this.dc.readyState === 'open';
  }

  /** the stall watch (STALL_MS above): runs every WATCH_MS while the link lives */
  private check() {
    if (this.ended) return;
    const now = Date.now();
    const b = this.dc.bufferedAmount;
    if (b < this.buffered) this.moved = now; // our own bytes are leaving: the channel moves
    this.buffered = b;
    let oldest = Infinity;
    for (const t of this.waiting.values()) oldest = Math.min(oldest, t);
    const stalled = now - oldest >= STALL_MS && now - this.moved >= STALL_MS;
    if (!stalled) {
      this.probedAt = 0;
      return;
    }
    if (!this.probedAt) {
      this.probedAt = now;
      const head = headOf({ method: 'GET', url: PROBE_PATH, headers: [], body: null });
      this.stream(head, { data: () => {}, close: () => {} });
    } else if (now - this.probedAt >= PROBE_MS && this.moved < this.probedAt) {
      this.end(`stalled: no answer for ${Math.round((now - oldest) / 1000)} s`);
    }
  }

  private ended = false;
  private end(why: string) {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.watch);
    this.waiting.clear();
    for (const s of this.streams.values()) s.close();
    this.streams.clear();
    // a stalled peer still says connected: close it, or it goes on (ICE consent, a peer the
    // bridge keeps) beside the new one
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.onClose(why);
  }

  send(b: Uint8Array) {
    if (this.dc.readyState === 'open') this.dc.send(b as Uint8Array<ArrayBuffer>);
  }

  /** a new stream: its head now, then `write` / `abort`; answers to `sink` */
  stream(head: Uint8Array, sink: Sink) {
    const id = this.next++;
    this.streams.set(id, sink);
    this.waiting.set(id, Date.now());
    this.send(frame(OPEN, id, head));
    return {
      write: (b: Uint8Array) => {
        for (let o = 0; o < b.length; o += CHUNK)
          this.send(frame(DATA, id, b.subarray(o, o + CHUNK)));
      },
      abort: () => {
        this.waiting.delete(id);
        if (this.streams.delete(id)) this.send(frame(CLOSE, id));
      },
    };
  }

  /** rebind the box's peer to a fresh token (due for renewal at `renewAt`) */
  auth(token: string, renewAt: number) {
    if (this.dc.readyState !== 'open') return;
    this.send(frame(AUTH, 0, enc.encode(token)));
    this.renewAt = renewAt;
  }

  close() {
    this.pc.close();
  }
}

// ---- the state machine --------------------------------------------------------------------

let state: PinState = 'off';
let why = '';
let link: Link | null = null;
let opening: Promise<void> | null = null;
/** this page had the channel up once: a later failure is a loss (reconnecting), never a fallback */
let wasPinned = false;
/** an answer to this page's /offer carried the pinned key (assertPinned) */
let keyOk = false;
let retryMs = RETRY_FIRST_MS;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** when this page lost its channel (0: not lost now), and when it last became visible */
let lostAt = 0;
let visibleAt = 0;
/** the attempt in flight (openLink): when it started, how to give it up; a kick retries at once */
let attemptAt = 0;
let attemptAbort: ((why: string) => void) | null = null;
let kickNow = false;
/** attempts since the channel was lost (for the "pinned again" line) */
let attempts = 0;
const waiting = () => state === 'connecting' || state === 'reconnecting';
const listeners = new Set<(s: PinState, why: string) => void>();
const waiters: Array<() => void> = [];
let origFetch: typeof fetch | null = null;

/** `missed`: a try failed and this page never had the channel: its requests take the trunk's TLS until
 *  it opens (public/sw.js) */
type PinSnap = { state: PinState; why: string; missed: boolean };
const OFF: PinSnap = { state: 'off', why: '', missed: false };
/** the current state as one object, replaced on every change (a stable snapshot for React) */
let snap: PinSnap = OFF;

// ---- keeping the peer's credential fresh (RENEW_LEAD_MS above) -----------------------------

/** a pairing or refresh answer: when its access token is due for renewal, for every page */
function noteToken(body: unknown): number {
  // v0.9's refresh says expiresIn (seconds left); a v1 trunk's /t/auth/refresh says exp (unix seconds)
  const o = body as { expiresIn?: unknown; exp?: unknown } | null;
  const s =
    typeof o?.expiresIn === 'number'
      ? o.expiresIn
      : typeof o?.exp === 'number'
        ? o.exp - Date.now() / 1000
        : NaN;
  if (typeof s !== 'number' || !(s > 0)) return 0;
  const life = s * 1000;
  const at = Date.now() + life - Math.min(RENEW_LEAD_MS, life / 5);
  try {
    localStorage.setItem(RENEW_KEY, String(at));
  } catch {
    /* no storage: this page still knows */
  }
  return at;
}

let renewing: Promise<void> | null = null;
let renewAfter = 0;
let renewTimer: ReturnType<typeof setTimeout> | undefined;

/** one refresh at a time; its fresh token → this page's peer */
function renew(): Promise<void> {
  renewing ??= (async () => {
    try {
      // a v1 trunk's door has no /api/pair/refresh (404 on every page load): its refresh is /t/auth/refresh
      const r = await origFetch!(trunkPage() ? '/t/auth/refresh' : '/api/pair/refresh', {
        method: 'POST',
      });
      const b = r.ok ? await r.json().catch(() => null) : null;
      const at = noteToken(b);
      const t = b?.accessToken ?? b?.access_token;
      if (typeof t === 'string' && at) link?.auth(t, at);
      else renewAfter = Date.now() + RENEW_RETRY_MS;
    } catch {
      renewAfter = Date.now() + RENEW_RETRY_MS;
    } finally {
      renewing = null;
      scheduleRenew();
    }
  })();
  return renewing;
}

/** renew when this page's peer needs it (its timer, the RENEW_CHECK_MS look, the channel up) */
function keepFresh() {
  const now = Date.now();
  if (state === 'pinned' && link?.up && !renewing && now >= renewAfter && now >= link.renewAt)
    void renew();
}

/** the timer for the moment this page's peer is due (a page the phone froze runs it when back) */
function scheduleRenew() {
  clearTimeout(renewTimer);
  if (!link) return;
  const wait = Math.max(0, link.renewAt - Date.now(), renewAfter - Date.now());
  renewTimer = setTimeout(keepFresh, wait);
}

function storedRenewAt(): number {
  try {
    return Number(localStorage.getItem(RENEW_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** when this page came to its state: the worker lets the newest key check speak (public/sw.js) */
let stateAt = 0;
function setState(s: PinState, w = '') {
  // P11: `refused` is terminal for this page — nothing moves it (a retry timer of an earlier loss,
  // a held boot letting its requests go): the page sends the box's data nowhere from then on
  if (state === 'refused' && s !== 'refused') return;
  if (s === 'reconnecting') lostAt ||= Date.now();
  else lostAt = 0;
  if (s !== state) stateAt = Date.now();
  state = s;
  why = w;
  snap = { state, why, missed: !wasPinned && (s === 'reconnecting' || (s === 'connecting' && snap.missed)) };
  for (const l of listeners) l(s, w);
  if (s !== 'connecting' && s !== 'reconnecting') waiters.splice(0).forEach((f) => f());
  tellWorker();
  // requests waiting out a loss (lib/wire.ts) go again the moment the channel is back
  try {
    window.dispatchEvent(new CustomEvent('bifrost-pin', { detail: s }));
  } catch {
    /* no window (tests) */
  }
}

/** the same object until the state changes */
export const pinState = (): PinSnap => snap;
export function onPinState(f: (s: PinState, why: string) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
/** the channel as voice watches it through a connect (lib/voice-channel.ts) */
export const pinSource = {
  state: () => state as string,
  on: (f: (s: string) => void) => onPinState(f),
  answers,
};

/** does the channel answer? One PROBE_PATH request: true with its answer, false after `ms` */
async function answers(ms: number): Promise<boolean> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const silence = new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new Error('no answer')), ms);
    });
    const r = tunnelFetch({ method: 'GET', url: PROBE_PATH, headers: [], body: null }, ac.signal);
    await Promise.race([r, silence]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    ac.abort(); // the answer's body is nobody's
  }
}

const subscribePin = (cb: () => void) => {
  const off = onPinState(() => cb());
  return () => {
    off();
  };
};
const serverPin = (): PinSnap => OFF;
/** the pinned channel's state in a component. useState(pinState()) + a subscribing effect loses a
 *  change that lands between the render and the effect (the D3 alarm stayed "pinning…" while the
 *  page was already refused: G3.6 S13); useSyncExternalStore re-reads the store once subscribed,
 *  and hydrates with the server's `off` (no hydration mismatch) */
export function usePinState(): PinSnap {
  return useSyncExternalStore(subscribePin, pinState, serverPin);
}

function tellWorker() {
  try {
    // `opened`: had this page the channel, ever? `keyOk`: the box's answer carried the right key — what
    // the worker needs to know of a channel that never opens (public/sw.js)
    navigator.serviceWorker?.controller?.postMessage({ bifrostPin: state, at: stateAt, opened: wasPinned, keyOk });
  } catch {
    /* no worker: nothing to tell */
  }
}

/** wait until the state is no longer `connecting` / `reconnecting` (bounded) */
function settled(): Promise<void> {
  if (!waiting()) return Promise.resolve();
  return new Promise((done) => {
    waiters.push(done);
    setTimeout(done, CONNECT_MS + 2_000);
  });
}

function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  return new Promise((done) => {
    if (pc.iceGatheringState === 'complete') return done();
    const t = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        done();
      }
    });
  });
}

/** the box itself said no (a revoked or unknown device): an answer, not a loss — the app's own
 *  requests then meet the same 401 and send the phone back to pairing */
class BoxRefused extends Error {}

async function openLink(pin: Pin, opts?: { trunk?: boolean }): Promise<Link> {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const dc = pc.createDataChannel('tun', { ordered: true });
  // the signaling is bounded too: an offer sent into a connection that never answers (rig 12-02:
  // 28 s, then "Failed to fetch"; a mobile network can hold one for minutes) stopped every retry
  const ac = new AbortController();
  const bound = setTimeout(() => ac.abort(new Error('the offer got no answer')), CONNECT_MS);
  // and the attempt as a whole (OPEN_MS above): whatever step never settles, the retry goes on
  let late = false;
  let hard: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, fail) => {
    hard = setTimeout(() => {
      late = true;
      fail(new Error(`the pinned channel did not open in ${OPEN_MS / 1000} s`));
    }, OPEN_MS);
  });
  const kicked = new Promise<never>((_, fail) => {
    attemptAbort = (why) => {
      late = true;
      fail(new Error(why));
    };
  });
  attemptAt = Date.now();
  attempts++;
  const attempt = openLinkSteps(pin, pc, dc, ac, () => late, opts);
  attempt.catch(() => {}); // after the limit, its own end is nobody's
  try {
    return await Promise.race([attempt, limit, kicked]);
  } catch (e) {
    ac.abort();
    pc.close();
    throw e;
  } finally {
    clearTimeout(bound);
    clearTimeout(hard);
    attemptAbort = null;
  }
}

async function openLinkSteps(
  pin: Pin,
  pc: RTCPeerConnection,
  dc: RTCDataChannel,
  ac: AbortController,
  late: () => boolean,
  opts?: { trunk?: boolean }
): Promise<Link> {
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, 1_500);
    const post = () =>
      origFetch!('/offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pc.localDescription),
        credentials: 'same-origin',
        signal: ac.signal,
      });
    let r = await post();
    let hint = r.status === 401 ? await r.json().catch(() => ({})) : null;
    if (hint && !isHomeHint(hint)) {
      // an expired access cookie: one refresh (first contact), then once more
      if (hint?.reauth !== 'refresh')
        throw new BoxRefused(`the box refused this phone (${hint?.why || 401})`);
      const f = await origFetch!(opts?.trunk ? '/t/auth/refresh' : '/api/pair/refresh', {
        method: 'POST',
        signal: ac.signal,
      });
      if (!f.ok) throw new BoxRefused('the box refused this phone (refresh)');
      noteToken(await f.json().catch(() => null));
      r = await post();
      hint = r.status === 401 ? await r.json().catch(() => ({})) : null;
    }
    // home's own list (lib/home-proof.ts): this browser's key opens it, for 15 minutes
    if (isHomeHint(hint) && (await proveHome(origFetch!))) r = await post();
    if (r.status === 401) throw new BoxRefused('the box refused this phone');
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) {
      throw new Error(`no pinned channel here (${r.status})`);
    }
    const answer = (await r.json()) as RTCSessionDescriptionInit;
    assertPinned(answer.sdp || '', pin); // a swapped key ends it HERE: PinMismatch
    if (!keyOk) {
      keyOk = true;
      tellWorker();
    }
    await pc.setRemoteDescription(answer);
    await new Promise<void>((done, fail) => {
      if (dc.readyState === 'open') return done();
      const t = setTimeout(() => fail(new Error('the pinned channel did not open')), CONNECT_MS);
      dc.onopen = () => {
        clearTimeout(t);
        done();
      };
    });
    if (late()) throw new Error('opened after the attempt was given up');
    // the peer is bound to the token the /offer carried: the one in the cookie now
    return new Link(pc, dc, storedRenewAt());
  } catch (e) {
    pc.close();
    throw e;
  }
}

function connect(pin: Pin, opts?: { trunk?: boolean }): Promise<void> {
  opening ??= (async () => {
    setState(wasPinned ? 'reconnecting' : 'connecting', why);
    try {
      const l = await openLink(pin, opts);
      link = l;
      l.onClose = (w) => {
        if (link !== l) return;
        link = null;
        // the box hung up (it restarts, the network blinked — or a revoked device, whose next
        // offer is refused): open it again; meanwhile nothing goes to the trunk's TLS
        setState('reconnecting', w);
        retryMs = RETRY_FIRST_MS;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void connect(pin, opts), retryMs);
      };
      const back = lostAt
        ? `again after ${attempts} attempt(s), ${Math.round((Date.now() - lostAt) / 1000)} s`
        : '';
      wasPinned = true;
      retryMs = RETRY_FIRST_MS;
      attempts = 0;
      setState('pinned', back);
      scheduleRenew(); // a page that starts with little left on the token renews at once
    } catch (e) {
      link = null;
      const w = e instanceof Error ? e.message : String(e);
      if (e instanceof PinMismatch) setState('refused', String(e.message));
      else if ((wasPinned || opts?.trunk) && !(e instanceof BoxRefused)) {
        // a loss, not a blocking network (or X11/B25: a known directory pin on first contact):
        // keep trying (backoff), keep the trunk's TLS out of it
        setState('reconnecting', w);
        retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void connect(pin, opts), kickNow ? 0 : retryMs);
        kickNow = false;
      } else setState('fallback', w);
    } finally {
      opening = null;
    }
  })();
  return opening;
}

// ---- HTTP over a stream ------------------------------------------------------------------

export type TunnelRequest = {
  method: string;
  url: string; // path + query
  headers: Array<[string, string]>;
  body: ArrayBuffer | null;
  /** the worker waits for this answer as long as the channel lives, and wants proof that it does */
  beats?: boolean;
  /** a piece of a file going up: the worker waits for it while it moves */
  piece?: boolean;
};

const SKIP = new Set([
  'host',
  'connection',
  'content-length',
  'cookie',
  'transfer-encoding',
  'keep-alive',
]);

function headOf(r: TunnelRequest, extra: Array<[string, string]> = []): Uint8Array {
  let h = `${r.method} ${r.url} HTTP/1.1\r\nHost: ${location.host}\r\n`;
  for (const [k, v] of [...r.headers, ...extra]) {
    if (!SKIP.has(k.toLowerCase()) && !/[\r\n]/.test(k + v)) h += `${k}: ${v}\r\n`;
  }
  if (r.body && r.body.byteLength) h += `Content-Length: ${r.body.byteLength}\r\n`;
  return enc.encode(h + '\r\n');
}

type Head = { status: number; statusText: string; headers: Array<[string, string]> };

function parseHead(b: Uint8Array): Head {
  const lines = dec.decode(b).split('\r\n');
  const m = /^HTTP\/1\.[01] (\d{3}) ?(.*)$/.exec(lines[0] || '');
  const headers: Array<[string, string]> = [];
  for (const l of lines.slice(1)) {
    const i = l.indexOf(':');
    if (i > 0) headers.push([l.slice(0, i).trim(), l.slice(i + 1).trim()]);
  }
  return { status: m ? Number(m[1]) : 502, statusText: m?.[2] || '', headers };
}

const find = (b: Uint8Array, seq: number[], from = 0) => {
  outer: for (let i = from; i <= b.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) if (b[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
};
const CRLF = [13, 10];
const CRLF2 = [13, 10, 13, 10];
const cat = (a: Uint8Array, b: Uint8Array) => {
  const c = new Uint8Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
};

/** a de-chunker for Transfer-Encoding: chunked (push bytes, get body bytes) */
function dechunker() {
  let buf: Uint8Array = new Uint8Array(0);
  let need = -1; // bytes left of the current chunk (+2 for its CRLF); -1 = reading a size line
  let done = false;
  return {
    push(b: Uint8Array): Uint8Array[] {
      buf = cat(buf, b);
      const out: Uint8Array[] = [];
      while (!done) {
        if (need < 0) {
          const e = find(buf, CRLF);
          if (e < 0) break;
          const size = parseInt(dec.decode(buf.subarray(0, e)).split(';')[0].trim(), 16);
          buf = buf.subarray(e + 2);
          if (!size) {
            done = true;
            break;
          }
          need = size + 2;
        } else {
          if (buf.length < need) {
            if (buf.length > 2 && need - 2 > 0) {
              const take = Math.min(buf.length, need - 2);
              out.push(buf.slice(0, take));
              buf = buf.subarray(take);
              need -= take;
            }
            break;
          }
          if (need > 2) out.push(buf.slice(0, need - 2));
          buf = buf.subarray(need);
          need = -1;
        }
      }
      return out;
    },
    get done() {
      return done;
    },
  };
}

/** one HTTP request over the pinned channel → a streaming Response */
export function tunnelFetch(r: TunnelRequest, signal?: AbortSignal): Promise<Response> {
  const l = link;
  if (!l || !l.up) return Promise.reject(new Error('no pinned channel'));
  return new Promise((resolve, reject) => {
    let head: Uint8Array | null = new Uint8Array(0);
    let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
    let chunked: ReturnType<typeof dechunker> | null = null;
    let left = -1; // content-length still to come (-1 = until close)
    const early: Uint8Array[] = [];
    const deliver = (b: Uint8Array) => {
      if (!b.length) return;
      if (ctl) ctl.enqueue(b);
      else early.push(b);
    };
    const finish = () => {
      try {
        ctl?.close();
      } catch {
        /* already closed */
      }
    };
    const body = (b: Uint8Array) => {
      if (chunked) {
        for (const x of chunked.push(b)) deliver(x);
        if (chunked.done) finish();
      } else if (left >= 0) {
        const take = b.subarray(0, left);
        left -= take.length;
        deliver(take);
        if (left === 0) finish();
      } else deliver(b);
    };
    const canGunzip = typeof DecompressionStream === 'function';
    const extra: Array<[string, string]> = [];
    // Fetch API strips Accept-Encoding from SW e.request.headers — advertise
    // gzip on tunnelled GETs so HTML/MD/JSON artifacts shrink 55–85% over the
    // single ordered SCTP DataChannel, then decompress transparently below.
    if (
      canGunzip &&
      r.method === 'GET' &&
      !r.headers.some(([k]) => k.toLowerCase() === 'accept-encoding')
    ) {
      extra.push(['Accept-Encoding', 'gzip']);
    }
    const onHead = (h: Head, rest: Uint8Array) => {
      const hv = (k: string) => h.headers.find(([n]) => n.toLowerCase() === k)?.[1] || '';
      if (/chunked/i.test(hv('transfer-encoding'))) chunked = dechunker();
      else if (hv('content-length')) left = Number(hv('content-length'));
      const nullBody = [101, 204, 205, 304].includes(h.status) || r.method === 'HEAD';
      const stream = nullBody
        ? null
        : new ReadableStream<Uint8Array>({
            start(c) {
              ctl = c;
              early.splice(0).forEach((x) => c.enqueue(x));
            },
            cancel() {
              s.abort();
            },
          });
      const gzipped =
        canGunzip && !nullBody && hv('content-encoding').toLowerCase().trim() === 'gzip';
      const outStream =
        stream && gzipped
          ? stream.pipeThrough(
              new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>
            )
          : stream;
      const headers = new Headers();
      for (const [k, v] of h.headers) {
        const lk = k.toLowerCase();
        if (
          ['transfer-encoding', 'connection', 'content-length', 'set-cookie'].includes(lk) ||
          (gzipped && lk === 'content-encoding')
        )
          continue;
        headers.append(k, v);
      }
      headers.set('x-bifrost-via', 'pinned');
      resolve(new Response(outStream, { status: h.status, statusText: h.statusText, headers }));
      if (rest.length) body(rest);
      if (left === 0 || nullBody) finish();
    };
    const s = l.stream(headOf(r, extra), {
      data: (b) => {
        if (!head) return body(b);
        head = cat(head, b);
        const e = find(head, CRLF2);
        if (e < 0) return;
        const h = parseHead(head.subarray(0, e));
        const rest = head.subarray(e + 4);
        head = null;
        onHead(h, rest);
      },
      close: () => {
        if (head) reject(new Error('the box closed the stream before answering'));
        finish();
      },
    });
    if (r.body && r.body.byteLength) s.write(new Uint8Array(r.body));
    const drop = () => {
      s.abort();
      const e = new DOMException('aborted', 'AbortError');
      reject(e); // nothing more comes on this stream: who waits for its head is told
      try {
        ctl?.error(e);
      } catch {
        /* already closed */
      }
    };
    if (signal?.aborted) drop();
    else signal?.addEventListener('abort', drop, { once: true });
  });
}

// ---- WebSocket over a stream (LiveKit's signaling) -----------------------------------------

const RealWS =
  typeof window !== 'undefined' ? window.WebSocket : (undefined as unknown as typeof WebSocket);

/** A WebSocket whose bytes ride the pinned channel (RFC 6455 framing done here). */
export class TunnelWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = 'blob';
  protocol = '';
  extensions = '';
  bufferedAmount = 0;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private s: { write: (b: Uint8Array) => void; abort: () => void } | null = null;
  private buf: Uint8Array = new Uint8Array(0);
  private head: Uint8Array | null = new Uint8Array(0);
  private frag: Uint8Array[] = [];
  private fragOp = 0;
  private closeSent = false;

  constructor(
    readonly url: string,
    protocols?: string | string[]
  ) {
    super();
    const u = new URL(url);
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    const extra: Array<[string, string]> = [
      ['Upgrade', 'websocket'],
      ['Connection', 'Upgrade'],
      ['Sec-WebSocket-Key', key],
      ['Sec-WebSocket-Version', '13'],
    ];
    const ps = typeof protocols === 'string' ? [protocols] : protocols || [];
    if (ps.length) extra.push(['Sec-WebSocket-Protocol', ps.join(', ')]);
    const start = () => {
      const l = link;
      if (this.readyState === 3) return;
      if (!l || !l.up) return this.fail(1006, 'no pinned channel');
      const req: TunnelRequest = {
        method: 'GET',
        url: u.pathname + u.search,
        headers: [],
        body: null,
      };
      // Connection: Upgrade must survive headOf's filter: written by hand
      let h = dec.decode(headOf(req)).replace(/\r\n$/, '');
      for (const [k, v] of extra) h += `${k}: ${v}\r\n`;
      this.s = l.stream(enc.encode(h + '\r\n'), {
        data: (b) => this.data(b),
        close: () => this.fail(1006, 'stream closed'),
      });
    };
    // the channel is being (re)opened: wait for it (bounded) — this socket never takes the
    // trunk's TLS instead (LiveKit's own retry comes back once the channel is up)
    if (link?.up) start();
    else if (waiting()) void settled().then(start);
    else setTimeout(() => this.fail(1006, 'no pinned channel'), 0);
  }

  private emit(type: string, e: Event) {
    const h = (this as unknown as Record<string, ((e: Event) => void) | null>)[`on${type}`];
    h?.call(this, e);
    this.dispatchEvent(e);
  }

  private fail(code: number, reason: string) {
    if (this.readyState === 3) return;
    const wasOpen = this.readyState === 1;
    this.readyState = 3;
    if (!wasOpen || code !== 1000) this.emit('error', new Event('error'));
    this.emit('close', new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
    this.s?.abort();
  }

  private data(b: Uint8Array) {
    if (this.head) {
      this.head = cat(this.head, b);
      const e = find(this.head, CRLF2);
      if (e < 0) return;
      const h = parseHead(this.head.subarray(0, e));
      const rest = this.head.subarray(e + 4);
      this.head = null;
      if (h.status !== 101) return this.fail(1006, `upgrade refused (${h.status})`);
      this.protocol =
        h.headers.find(([k]) => k.toLowerCase() === 'sec-websocket-protocol')?.[1] || '';
      this.readyState = 1;
      this.emit('open', new Event('open'));
      if (rest.length) this.data(rest);
      return;
    }
    this.buf = cat(this.buf, b);
    for (;;) {
      const f = this.buf;
      if (f.length < 2) return;
      let n = f[1] & 0x7f;
      let p = 2;
      if (n === 126) {
        if (f.length < 4) return;
        n = (f[2] << 8) | f[3];
        p = 4;
      } else if (n === 127) {
        if (f.length < 10) return;
        n = Number(new DataView(f.buffer, f.byteOffset + 2, 8).getBigUint64(0));
        p = 10;
      }
      const masked = (f[1] & 0x80) !== 0;
      const mk = masked ? f.subarray(p, p + 4) : null;
      if (masked) p += 4;
      if (f.length < p + n) return;
      let payload = f.slice(p, p + n);
      if (mk) payload = payload.map((x, i) => x ^ mk[i % 4]);
      this.buf = f.subarray(p + n);
      const fin = (f[0] & 0x80) !== 0;
      const op = f[0] & 0x0f;
      if (op === 0x8) {
        const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
        if (!this.closeSent) this.sendFrame(0x8, payload.subarray(0, 2));
        this.readyState = 3;
        this.emit(
          'close',
          new CloseEvent('close', { code, reason: dec.decode(payload.subarray(2)), wasClean: true })
        );
        this.s?.abort();
        return;
      }
      if (op === 0x9) {
        this.sendFrame(0xa, payload);
        continue;
      }
      if (op === 0xa) continue;
      if (op !== 0) {
        this.fragOp = op;
        this.frag = [];
      }
      this.frag.push(payload);
      if (!fin) continue;
      const whole = this.frag.length === 1 ? this.frag[0] : this.frag.reduce(cat);
      this.frag = [];
      const data =
        this.fragOp === 1
          ? dec.decode(whole)
          : this.binaryType === 'arraybuffer'
            ? whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.byteLength)
            : new Blob([whole as Uint8Array<ArrayBuffer>]);
      this.emit('message', new MessageEvent('message', { data }));
    }
  }

  private sendFrame(op: number, payload: Uint8Array) {
    const n = payload.length;
    const hdr = n < 126 ? 2 : n < 65536 ? 4 : 10;
    const f = new Uint8Array(hdr + 4 + n);
    f[0] = 0x80 | op;
    if (n < 126) f[1] = 0x80 | n;
    else if (n < 65536) {
      f[1] = 0x80 | 126;
      f[2] = n >> 8;
      f[3] = n & 0xff;
    } else {
      f[1] = 0x80 | 127;
      new DataView(f.buffer).setBigUint64(2, BigInt(n));
    }
    const mk = crypto.getRandomValues(new Uint8Array(4));
    f.set(mk, hdr);
    for (let i = 0; i < n; i++) f[hdr + 4 + i] = payload[i] ^ mk[i % 4];
    this.s?.write(f);
  }

  send(d: string | ArrayBufferLike | ArrayBufferView | Blob) {
    if (this.readyState !== 1) throw new DOMException('not open', 'InvalidStateError');
    if (typeof d === 'string') return this.sendFrame(0x1, enc.encode(d));
    if (d instanceof Blob) {
      void d.arrayBuffer().then((b) => this.sendFrame(0x2, new Uint8Array(b)));
      return;
    }
    const u = ArrayBuffer.isView(d)
      ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
      : new Uint8Array(d as ArrayBuffer);
    this.sendFrame(0x2, u);
  }

  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    const p = cat(new Uint8Array([code >> 8, code & 0xff]), enc.encode(reason));
    this.closeSent = true;
    this.sendFrame(0x8, p);
    setTimeout(() => {
      if (this.readyState !== 3) {
        this.readyState = 3;
        this.emit('close', new CloseEvent('close', { code, reason, wasClean: true }));
        this.s?.abort();
      }
    }, 1_000);
  }
}

// ---- boot ------------------------------------------------------------------------------------

/** While the spoken reply is waited for: tell the worker the channel LIVES — a byte came in within
 *  BEAT_MS; when none did, ask for one (the probe). No word means no proof: the worker then takes
 *  its other road (public/sw.js CARRIER_MS). Ends with the link, the first sound, or PULSE_MAX_MS. */
const BEAT_MS = 1_000;
const PULSE_MAX_MS = 120_000;
/** `sending`: a piece of a file — our own queue draining is life too: on a slow line nothing comes
 *  back until the piece is through, and a probe would wait behind it */
function pulse(l: Link, port: MessagePort, sending = false): () => void {
  const t0 = Date.now();
  let asking = false;
  const t = setInterval(() => {
    if (link !== l || Date.now() - t0 > PULSE_MAX_MS) return clearInterval(t);
    const alive = sending ? Math.max(l.heard, l.moved) : l.heard;
    if (Date.now() - alive < BEAT_MS) return port.postMessage({ beat: true });
    if (asking) return;
    asking = true;
    tunnelFetch({ method: 'GET', url: PROBE_PATH, headers: [], body: null })
      .then((r) => r.body?.cancel())
      .catch(() => {})
      .finally(() => (asking = false));
  }, BEAT_MS / 2);
  return () => clearInterval(t);
}

/** the page's half of the service worker's tunnel: carry one request, stream the answer back.
 *  On the same port the worker cancels it (`bifrostTunnelDrop`, before or after the head) and says
 *  it needs no more beats (`bifrostTunnelHeard`). */
async function carry(e: MessageEvent) {
  const req = (e.data as { bifrostTunnel?: TunnelRequest }).bifrostTunnel;
  const port = e.ports[0];
  if (!req || !port) return;
  const ac = new AbortController();
  let still = () => {};
  port.onmessage = (m) => {
    const d = m.data as { bifrostTunnelDrop?: boolean; bifrostTunnelHeard?: boolean } | null;
    if (d?.bifrostTunnelDrop || d?.bifrostTunnelHeard) still();
    if (d?.bifrostTunnelDrop) ac.abort();
  };
  // a speech does not wait for a lost channel: the worker has another road for it (public/sw.js)
  if (!req.beats) await settled();
  if (state !== 'pinned' || !link) {
    port.postMessage({ state });
    return;
  }
  if (req.beats || req.piece) still = pulse(link, port, !!req.piece);
  try {
    const res = await tunnelFetch(req, ac.signal);
    if (req.piece) still();
    const headers: Array<[string, string]> = [];
    res.headers.forEach((v, k) => headers.push([k, v]));
    const body = res.body;
    port.postMessage(
      { status: res.status, statusText: res.statusText, headers, body },
      body ? [body as unknown as Transferable] : []
    );
  } catch (err) {
    still();
    port.postMessage({ state, error: String(err) });
  }
}

/** a fetch the service worker is not (yet) in charge of: carried here, the same law */
async function inPage(orig: typeof fetch, input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  await settled();
  if (state === 'refused')
    return new Response(JSON.stringify({ error: 'pin-refused', why }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'x-bifrost-via': 'refused' },
    });
  if (state === 'reconnecting')
    return new Response(JSON.stringify({ error: 'pin-reconnecting', why }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'x-bifrost-via': 'reconnecting' },
    });
  if (state !== 'pinned' || !link) return orig(req);
  const headers: Array<[string, string]> = [];
  req.headers.forEach((v, k) => headers.push([k, v]));
  const u = new URL(req.url);
  const body = ['GET', 'HEAD'].includes(req.method) ? null : await req.arrayBuffer();
  return tunnelFetch({ method: req.method, url: u.pathname + u.search, headers, body }, req.signal);
}

/** learn every renewed access token (pairing and refresh answer with it) → the box's peer */
function watchTokens(orig: typeof fetch): typeof fetch {
  return async (input, init) => {
    const target = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      location.href
    );
    if (
      state !== 'off' &&
      target.origin === location.origin &&
      tunnelled(target.pathname) &&
      !navigator.serviceWorker?.controller
    ) {
      return inPage(orig, input, init);
    }
    const res = await orig(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const p = new URL(url, location.href).pathname;
      if (
        res.ok &&
        (p === '/api/pair/refresh' || p === '/api/pair/claim' || p === '/t/auth/refresh')
      ) {
        const b = await res.clone().json();
        const at = noteToken(b);
        const t = b?.access_token ?? b?.accessToken;
        if (typeof t === 'string' && link) {
          link.auth(t, at);
          scheduleRenew();
        }
      }
    } catch {
      /* not ours to read */
    }
    return res;
  };
}

/** beacons (lib/diag.ts flushes with one) do not pass a service worker: carried here too */
function patchBeacon() {
  const beacon = navigator.sendBeacon?.bind(navigator);
  if (beacon) {
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      const u = new URL(String(url), location.href);
      if (u.origin !== location.origin || !tunnelled(u.pathname) || state === 'off')
        return beacon(url, data);
      if (state === 'refused') return true; // dropped: nothing to an attacked trunk
      if (state !== 'pinned') return state === 'fallback' ? beacon(url, data) : true;
      void new Response(data ?? null)
        .arrayBuffer()
        .then((body) =>
          tunnelFetch({
            method: 'POST',
            url: u.pathname + u.search,
            headers: [['content-type', 'application/json']],
            body,
          })
        )
        .catch(() => {});
      return true;
    };
  }
}

/** pairing just saved a pin (app/pair): from now on this page sends the box's data nowhere but
 *  the pinned channel — what it still has to say on the way out waits, and the service worker
 *  holds the next page's requests until that page's channel is up */
export function pinSaved(): void {
  if (state === 'off') setState('connecting', 'paired — opening the pinned channel');
}

// ---- a lost channel the page cannot get back (STUCK_MS above) -------------------------------

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** typed words the reload would lose */
function unsentText(): boolean {
  if (typeof document === 'undefined') return false;
  for (const el of Array.from(document.querySelectorAll('textarea, input[type="text"]'))) {
    if ((el as HTMLTextAreaElement | HTMLInputElement).value.trim()) return true;
  }
  return false;
}

/** the page's way out (tests replace `reload`) */
export const pinRecovery = {
  reload: (_why: string) => location.reload(),
};

function lastReload(): number {
  try {
    return Number(JSON.parse(localStorage.getItem(RELOAD_KEY) || '{}').at) || 0;
  } catch {
    return 0;
  }
}

/** back on screen: a page that lost its channel tries again NOW — the backoff timer it set before
 *  the phone froze it may still be minutes away */
function onVisible(pin: Pin) {
  visibleAt = Date.now();
  if (state !== 'reconnecting') return;
  if (!opening) {
    clearTimeout(retryTimer);
    retryMs = RETRY_FIRST_MS;
    void connect(pin);
  } else if (attemptAbort && Date.now() - attemptAt > KICK_STALE_MS) {
    // an attempt from the background (its offer behind a frozen network): a fresh one, now
    kickNow = true;
    retryMs = RETRY_FIRST_MS;
    attemptAbort('back on screen: a fresh attempt');
  }
}

/** lost for STUCK_MS while on screen: reload once (the owner's own fix, done for them) */
function checkStuck() {
  if (state !== 'reconnecting' || !lostAt || !visible()) return;
  const now = Date.now();
  if (now - lostAt < STUCK_MS || now - visibleAt < VISIBLE_GRACE_MS) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (now - lastReload() < RELOAD_EVERY_MS || unsentText()) return;
  const w = `the pinned channel was lost ${Math.round((now - lostAt) / 1000)} s ago (${why || 'no reason'})`;
  try {
    localStorage.setItem(RELOAD_KEY, JSON.stringify({ at: now, why: w }));
  } catch {
    /* no storage: the 10 min guard is this page's own then */
  }
  pinRecovery.reload(w);
}

let booted = false;
let hooksWired = false;

/** going away (close, navigate): the worker must stop counting this page as a pinned client at once —
 *  a document open it can no longer carry must fall through to the browser's own navigation (which
 *  carries the cookie; the owner's 11-28 artifact hang), and a read it still has under way is nobody's
 *  (12-31: a page behind a trunk never said it, and its last read went to the trunk's TLS). */
function sayWhenLeft() {
  window.addEventListener?.('pagehide', () => {
    try {
      navigator.serviceWorker?.controller?.postMessage({ bifrostPinGone: true });
    } catch {
      /* the worker is gone too */
    }
  });
}

function wireChannelHooks() {
  if (hooksWired) return;
  hooksWired = true;
  // LiveKit's signaling (and any websocket to the box) rides the channel when it is up
  const Real = RealWS;
  const Patched = function (url: string | URL, protocols?: string | string[]) {
    const u = new URL(String(url), location.href);
    // pinned — or the channel on its way (first open, or back after a loss): the tunnel's socket
    // waits for it; only a page in fallback (first contact found no channel) takes the TLS
    if (u.host === location.host && tunnelled(u.pathname) && (state === 'pinned' || waiting())) {
      return new TunnelWebSocket(u.href, protocols);
    }
    return new Real(url, protocols);
  } as unknown as typeof WebSocket;
  Object.assign(Patched, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  Patched.prototype = Real.prototype;
  window.WebSocket = Patched;
  navigator.serviceWorker?.addEventListener('message', (e) => void carry(e));
  navigator.serviceWorker?.addEventListener('controllerchange', tellWorker);
}

type MeRoot = { id?: string; name?: string; dtls_fp?: string; door?: boolean };

/** this page came through a trunk-mode door (lib/gate.ts TRUNK_MODE_COOKIE), read synchronously */
function trunkPage(): boolean {
  try {
    return /(?:^|;\s*)bifrost_mode=trunk(?:;|$)/.test(document.cookie);
  } catch {
    return false;
  }
}

/** a channel can be pinned here: a secure context (or loopback) with WebRTC */
function pinnable(): boolean {
  const secureOrLoopback =
    location.protocol === 'https:' ||
    location.hostname === '127.0.0.1' ||
    location.hostname === 'localhost';
  return secureOrLoopback && 'RTCPeerConnection' in window;
}

/** Only on a page the door marked as trunk (bootPinned): the hooks are wired and the page's requests
 *  are held (state connecting) — every way out of here that opens no channel lets them go (off). */
async function bootTrunkPinned(): Promise<void> {
  const release = () => {
    if (state === 'connecting') setState('off');
  };
  const remembered = loadTrunkPins();
  let list: MeRoot[] | null = null;
  try {
    const r = await origFetch!('/t/me/roots', { credentials: 'same-origin', cache: 'no-store' });
    if (r.ok) {
      const parsed = (await r.json().catch(() => null)) as MeRoot[] | null;
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {
    /* offline or transient: fall back to remembered door pin if we have one */
  }
  let door: MeRoot | undefined;
  if (list) {
    // Check EVERY root entry with an id + dtls_fp against what this device remembered for that rootId.
    // A changed key on ANY remembered root refuses the channel (never overwrite, never fallback).
    // A door failover to a different rootId with its own key never false-alarms.
    for (const entry of list) {
      const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
      const fp = typeof entry?.dtls_fp === 'string' ? entry.dtls_fp.trim() : '';
      if (!fp) continue;
      if (id && remembered[id]?.fp && normFp(fp) !== normFp(remembered[id].fp)) {
        wireChannelHooks();
        setState('refused', PIN_CHANGED_ALARM);
        return;
      }
      if (
        !id &&
        entry.door === true &&
        remembered._door?.fp &&
        normFp(fp) !== normFp(remembered._door.fp)
      ) {
        wireChannelHooks();
        setState('refused', PIN_CHANGED_ALARM);
        return;
      }
      if (entry.door === true && !door) door = entry;
    }
    // No key changed: remember every root's dtls_fp keyed by rootId and mark the current door
    let dirty = false;
    const now = new Date().toISOString();
    for (const entry of list) {
      const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
      const fp = typeof entry?.dtls_fp === 'string' ? entry.dtls_fp.trim() : '';
      if (!fp) continue;
      const key = id || (entry.door === true ? '_door' : '');
      if (!key) continue;
      const isDoor = entry.door === true ? true : undefined;
      const prev = remembered[key];
      if (!prev || prev.door !== isDoor || (entry.name && prev.rootName !== entry.name)) {
        remembered[key] = {
          fp: prev?.fp || fp,
          rootId: id || prev?.rootId,
          rootName: entry.name || prev?.rootName,
          savedAt: prev?.savedAt || now,
          door: isDoor,
        };
        dirty = true;
      }
    }
    if (dirty) saveTrunkPins(remembered);
  }
  const rememberedDoor =
    (door?.id ? remembered[door.id] : undefined) ||
    Object.values(remembered).find((p) => p.door) ||
    Object.values(remembered)[0];
  const fp = door?.dtls_fp?.trim() || rememberedDoor?.fp || '';
  if (!fp) return release();
  wireChannelHooks();
  const trunkPin: Pin = {
    fp,
    bridge: '',
    box: door?.name || rememberedDoor?.rootName || '',
    deviceId: '',
    pairedAt: rememberedDoor?.savedAt || '',
  };
  void connect(trunkPin, { trunk: true });
  // B26: keep the box's peer credential fresh via /t/auth/refresh (AUTH kind 5 carries the PASETO)
  setInterval(() => {
    if (state === 'pinned')
      void origFetch!('/t/auth/refresh', { method: 'POST' }).then(async (r) => {
        const d = r.ok ? await r.json().catch(() => null) : null;
        const at = noteToken(d);
        const t = d?.access_token ?? d?.accessToken;
        if (typeof t === 'string' && link) link.auth(t, at);
      });
  }, REFRESH_EVERY_MS);
}

/** start the pinned channel for this page (idempotent): called by the root layout */
export function bootPinned(): void {
  if (booted || typeof window === 'undefined') return;
  booted = true;
  origFetch = window.fetch.bind(window);
  window.fetch = watchTokens(origFetch);
  patchBeacon();
  const pin = loadPin();
  if (!pin?.fp) {
    // v1: a page its door served behind a trunk (lib/gate.ts marks it) learns the root's key from
    // the trunk's directory — a round trip. Until then the page's /api and /rtc wait (P11: nothing
    // of the box's data to the trunk's TLS at boot); no key known at all → off, and they go as before.
    if (trunkPage() && pinnable()) {
      wireChannelHooks();
      sayWhenLeft();
      setState('connecting', "asking the trunk for this computer's key");
      void bootTrunkPinned().catch(() => {
        if (state === 'connecting') setState('off');
      });
      return;
    }
    // tailnet / devices (no pin) — and a trunk page that cannot pin: off, exactly as before v1
    setState('off');
    return;
  }
  if (location.protocol !== 'https:' || !('RTCPeerConnection' in window)) {
    setState('off');
    return;
  }
  wireChannelHooks();
  sayWhenLeft();
  visibleAt = Date.now();
  // a page this one's self-reload made (checkStuck) HAD the channel: it never falls back to the
  // trunk's TLS (the box down for minutes must not turn "nothing sent" into "sent via the VPS")
  if (Date.now() - lastReload() < 60_000) wasPinned = true;
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') onVisible(pin);
    });
  } catch {
    /* no document (tests): onVisible is driven directly */
  }
  setInterval(checkStuck, STUCK_CHECK_MS);
  void connect(pin);
  // keep the box's peer credential fresh (the bridge refuses, then severs, a lapsed one): the
  // timer scheduleRenew() sets, and a look every RENEW_CHECK_MS in case a clock jumped
  setInterval(keepFresh, RENEW_CHECK_MS);
}

/** tests: the page came back on screen (a document fires visibilitychange instead) */
export function _visibleForTests(): void {
  const pin = loadPin();
  if (pin) onVisible(pin);
}

/** what the pinned peer connection selected (the indicator's detail; tests) */
export async function pinnedPath(): Promise<string> {
  if (!link) return '';
  const st = await link.pc.getStats();
  let out = '';
  st.forEach((s) => {
    if (s.type === 'transport' && s.selectedCandidatePairId) {
      const pair = st.get(s.selectedCandidatePairId);
      const r = pair && st.get(pair.remoteCandidateId);
      if (r) out = `${r.protocol} ${r.address}:${r.port}`;
    }
  });
  return out;
}
