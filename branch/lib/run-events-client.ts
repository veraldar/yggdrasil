/** The page's half of /api/run-events: one subscription that stays alive.
 *
 *  An EventSource only retries by itself after a NETWORK error. Any answer that is not
 *  `200 text/event-stream` "fails the connection" for good (readyState CLOSED, no retry).
 *  On the public door every /api/* request rides the pinned channel (public/sw.js), and while
 *  that channel is coming back the worker answers `503 {"error":"pin-reconnecting"}` — so one
 *  channel drop longer than the worker's wait (2 × 10 s) killed the stream for the rest of the
 *  page's life (owner 11-30 15:23→15:39: no heartbeat, no idle, every hands-free wait ended
 *  "run-events stream dead 35s — mic back unspeaked" while the coordinator was still working).
 *  Here a CLOSED source is replaced after a short, growing pause; a source that opens resets it. */

type Src = {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
};
type SrcCtor = new (url: string) => Src;

export type RunEventsOpts = {
  /** EventSource implementation (tests); default: the browser's */
  ES?: SrcCtor;
  /** first pause before a closed stream is opened again (ms); doubles up to maxMs */
  minMs?: number;
  maxMs?: number;
  /** told each time a dead stream is opened again (diagnostics) */
  onReopen?: (attempt: number, waitMs: number) => void;
};

const CLOSED = 2;

export function runEventsUrl(slug: string): string {
  return `/api/run-events?slug=${encodeURIComponent(slug)}`;
}

/** Subscribe to the run-events of a session; `onData` gets each frame's data
 *  ('hb' | 'idle' | 'step' | 'error|…'). Returns the unsubscribe. */
export function openRunEvents(
  slug: string,
  onData: (data: string) => void,
  opts: RunEventsOpts = {}
): { close(): void } {
  const ES = opts.ES ?? (globalThis as unknown as { EventSource?: SrcCtor }).EventSource;
  const minMs = opts.minMs ?? 1_000;
  const maxMs = opts.maxMs ?? 15_000;
  let es: Src | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = minMs;
  let attempt = 0;
  let closed = false;
  if (!ES) return { close() {} };

  const open = () => {
    timer = null;
    if (closed) return;
    const src = new ES(runEventsUrl(slug));
    es = src;
    src.onopen = () => {
      wait = minMs; // a stream that opened is healthy: the next loss starts short again
      attempt = 0;
    };
    src.onmessage = (ev) => onData(ev.data);
    src.onerror = () => {
      // CONNECTING = the browser retries by itself (network error): leave it alone
      if (src.readyState !== CLOSED || closed || es !== src) return;
      src.close();
      es = null;
      attempt += 1;
      opts.onReopen?.(attempt, wait);
      timer = setTimeout(open, wait);
      wait = Math.min(maxMs, wait * 2);
    };
  };
  open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      es?.close();
      es = null;
    },
  };
}
