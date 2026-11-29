/** Requests that must get through a flapping channel (owner 11-29, 10:01): the pinned channel
 *  between the phone and the box drops for seconds to minutes ("503 pin-reconnecting", a peer
 *  that ends "gone", a fetch that dies "TypeError: Failed to fetch"), and when it comes back
 *  everything that waited goes out at once. A request that matters (a file's pieces, the fix-it
 *  report) is therefore not retried a fixed few times: it WAITS for the channel and goes out
 *  again when the channel is back, for as long as the page lives (bounded: `untilMs`).
 *
 *  Only a real answer ends the wait: 2xx, or a 4xx that says no. "No answer" (the fetch threw,
 *  or timed out), the channel's own 503s (pin-reconnecting), a door between lives (502/504) and
 *  a busy box (429, 503) are the channel's, not the answer. A box that answers 500 is retried
 *  only `brainTries` times — the integrator's 11-28 rule: never forever on a brain that fails.
 *
 *  No node or React imports: it runs on the phone and under `node --test`. */

export type Verdict = 'ok' | 'final' | 'channel' | 'brain';

/** what a response (or a thrown fetch) means for a request that must arrive */
export function verdictOf(r: Response | null): Verdict {
  if (!r) return 'channel'; // no answer at all
  if (r.ok) return 'ok';
  const via = r.headers.get('x-bifrost-via') || '';
  if (via === 'refused') return 'final'; // the box key did not match: waiting cannot help
  if (
    r.status === 503 ||
    r.status === 502 ||
    r.status === 504 ||
    r.status === 408 ||
    r.status === 429
  )
    return 'channel';
  if (r.status >= 500) return 'brain';
  return 'final';
}

const listeners = new Set<() => void>();
let watching = false;

/** the channel may be back: the pinned channel announced a state, the radio came back, the
 *  phone woke the page — every waiting request looks again at once */
export function channelMayBeBack(): void {
  for (const l of [...listeners]) l();
}

function watch() {
  if (watching || typeof globalThis.addEventListener !== 'function') return;
  watching = true;
  globalThis.addEventListener('bifrost-pin', (e: Event) => {
    const s = (e as CustomEvent).detail;
    if (s !== 'connecting' && s !== 'reconnecting') channelMayBeBack();
  });
  globalThis.addEventListener('online', channelMayBeBack);
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) channelMayBeBack();
    });
}

/** sleep `ms`, or less: until the channel may be back */
export function waitForChannel(ms: number): Promise<void> {
  watch();
  return new Promise((done) => {
    const wake = () => {
      clearTimeout(t);
      listeners.delete(wake);
      done();
    };
    const t = setTimeout(wake, ms);
    listeners.add(wake);
  });
}

/** requests still on their way (a file, a report): a stale-bundle reload waits for them */
let inFlight = 0;
export const wireBusy = () => inFlight > 0;
/** count a request of one's own as on its way (call the returned function when it is done) */
export function holdWire(): () => void {
  inFlight++;
  let held = true;
  return () => {
    if (held) inFlight--;
    held = false;
  };
}

export type PatientOpts = {
  /** give up after this much time without a real answer (default 10 min) */
  untilMs?: number;
  /** a box answering 5xx (not the channel's): this many tries, then its answer stands */
  brainTries?: number;
  /** one try's own time limit (default 30 s) */
  tryMs?: number;
  /** each wait, for the UI or a log: the try that failed and why */
  onWait?: (tries: number, why: string) => void;
};

const BACKOFF_FIRST = 500;
const BACKOFF_MAX = 8_000;

/** a fetch that waits out the channel: resolves with the first REAL answer (2xx, a 4xx, the
 *  brain's 5xx after `brainTries`), or — after `untilMs` of channel silence — the last thing it
 *  got (a Response, or the thrown error). `init.body` must be re-sendable (a string, a Blob, an
 *  ArrayBuffer: never a stream). */
export async function patientFetch(
  url: string,
  init: RequestInit = {},
  opts: PatientOpts = {}
): Promise<Response> {
  const until = Date.now() + (opts.untilMs ?? 600_000);
  const brainTries = opts.brainTries ?? 4;
  const tryMs = opts.tryMs ?? 30_000;
  let backoff = BACKOFF_FIRST;
  let brain = 0;
  let tries = 0;
  let last: Response | null = null;
  let lastErr: unknown = null;
  inFlight++;
  try {
    for (;;) {
      tries++;
      let r: Response | null = null;
      try {
        r = await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(Math.max(1_000, Math.min(tryMs, until - Date.now()))),
        });
      } catch (e) {
        lastErr = e;
      }
      const v = verdictOf(r);
      if (r) last = r;
      if (v === 'ok' || v === 'final') return r!;
      if (v === 'brain' && ++brain >= brainTries) return r!;
      if (Date.now() + backoff > until) {
        if (last) return last;
        throw lastErr instanceof Error ? lastErr : new TypeError('Failed to fetch');
      }
      opts.onWait?.(tries, r ? `${r.status}` : String(lastErr));
      await waitForChannel(backoff);
      backoff = Math.min(BACKOFF_MAX, backoff * 2);
    }
  } finally {
    inFlight--;
  }
}

/** A durable outbox (localStorage): a job is written BEFORE its first try, so a page that
 *  reloads (a stale bundle, the owner swiping it away, the phone killing it) sends it again on
 *  its next boot. Jobs carry their own idempotency key — the box takes each one once. */
export type OutboxJob = {
  key: string;
  url: string;
  body: unknown;
  /** when it was first queued (ms): a job older than a day is dropped */
  at: number;
};

const BOX = 'oz-outbox';
const DAY = 24 * 3_600_000;

function readBox(): OutboxJob[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(BOX) || '[]');
    return Array.isArray(v) ? v.filter((j) => j && typeof j.key === 'string') : [];
  } catch {
    return [];
  }
}

function writeBox(jobs: OutboxJob[]) {
  try {
    if (jobs.length) globalThis.localStorage?.setItem(BOX, JSON.stringify(jobs));
    else globalThis.localStorage?.removeItem(BOX);
  } catch {
    /* private mode / quota: the job still goes out from this page */
  }
}

export function outboxJobs(): OutboxJob[] {
  return readBox();
}

export function outboxPut(job: OutboxJob): void {
  writeBox([...readBox().filter((j) => j.key !== job.key), job]);
}

export function outboxDrop(key: string): void {
  writeBox(readBox().filter((j) => j.key !== key));
}

/** jobs this page is sending right now (a boot replay must not send them a second time) */
const sending = new Set<string>();

/** send one job until it has a real answer; it leaves the outbox only on one (a page that dies
 *  meanwhile leaves it for the next boot) */
export async function outboxSend(job: OutboxJob, opts: PatientOpts = {}): Promise<Response> {
  outboxPut(job);
  sending.add(job.key);
  try {
    const r = await patientFetch(
      job.url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(job.body),
      },
      opts
    );
    if (verdictOf(r) === 'ok' || verdictOf(r) === 'final') outboxDrop(job.key);
    return r;
  } finally {
    sending.delete(job.key);
  }
}

/** on boot: send whatever an earlier page of this phone queued and could not deliver */
export async function outboxReplay(opts: PatientOpts = {}): Promise<number> {
  const now = Date.now();
  const jobs = readBox();
  const keep = jobs.filter((j) => now - (j.at || 0) < DAY);
  if (keep.length !== jobs.length) writeBox(keep);
  let sent = 0;
  for (const j of keep) {
    if (sending.has(j.key)) continue;
    try {
      const r = await outboxSend(j, opts);
      if (r.ok) sent++;
    } catch {
      /* still queued: the next boot tries again */
    }
  }
  return sent;
}

/** a key for one job: random, url-safe */
export function newKey(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
