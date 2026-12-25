/** Voice's signal rides the pinned channel. On the trunk, LiveKit's /rtc WebSocket is a
 *  TunnelWebSocket (lib/pinned.ts), so a channel that stalls takes the signal with it. Fetches
 *  survive a stall: the service worker gives up on the channel after 4 s and takes the trunk's
 *  TLS. The signal has no such detour. Live 12-01 21:22:55: the channel carried nothing for
 *  ~20 s. The MAIN page's voice warm-up waited out its 12 s ("voice connect failed: signal
 *  timeout (12s)"), the page found the channel lost 3 s later and had it pinned again 4 s after
 *  that, and nothing connected voice again.
 *
 *  So a signal that failed on the pinned channel is the channel's, the way lib/wire.ts treats a
 *  fetch: wait for the channel to come back, then connect once more. Only two failures are
 *  waited for: a channel that was lost during the connect, or a signal that got no answer at all
 *  (a stall nobody has noticed yet still says "pinned"). An answer that says no (a refused
 *  upgrade, a bad token) on a channel that stayed up is voice's own and fails at once, as before.
 *
 *  A channel can also be slow without ever being lost. Live 12-25 14:39:30: the phone's link
 *  brought LiveKit's 101 and then nothing more of it. LiveKit gave up by itself after 5 s ("timed
 *  out while waiting for the first message"), which counted as an answer that says no, and voice
 *  stayed off although the channel's answers came in 4 s later. So LiveKit's
 *  own timeout is silence too, and on a channel that stays "pinned" one small request tells when
 *  it answers again.
 *
 *  No imports (livekit stays out): it runs on the phone and under `node --test`. */

/** the pinned channel's state and its changes (lib/pinned.ts `pinSource`) */
export type PinSource = {
  state: () => string;
  on: (f: (s: string) => void) => () => void;
  /** one small request over the channel: true once it is answered, false when nothing came
   *  within `ms` (or the channel went) */
  answers?: (ms: number) => Promise<boolean>;
};

/** the signal rides the channel (or waits for it on its way: first open, or back after a
 *  loss). Off, fallback and refused never wait. */
const rides = (s: string) => s === 'pinned' || s === 'connecting' || s === 'reconnecting';
/** a LOSS is `reconnecting` (lib/pinned.ts: the page had the channel and lost it). `connecting`
 *  is the first open of a page that just loaded, where the warm-up starts, and is no loss. */
const LOST = 'reconnecting';

/** how long a failed signal waits for the channel, counted from the failure. A signal with no
 *  answer on a channel that still says "pinned" gives the page STALL_MS to find the loss (on
 *  12-01 it took 3 s; Chrome can take ~30 s from the first silence). A channel that is visibly
 *  away (reconnecting) is followed for AWAY_MS. The trunk-rtc rig once saw the bridge answer
 *  nothing for 30+ s after a reconnect. */
export const STALL_MS = 20_000;
export const AWAY_MS = 60_000;
export const SIGNAL_MS = 12_000;

/** the signal step of a voice connect failed. `silent`: no answer at all within the bound. */
export class SignalFailed extends Error {
  readonly silent: boolean;
  constructor(cause: unknown, silent: boolean) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'SignalFailed';
    this.silent = silent;
  }
}

/** LiveKit's own timeout: ConnectionErrorReason.Timeout. Its Room copies the cause's `reason` onto
 *  the error it throws but keeps that error's name for it (`reasonName`), so the number is read. */
const LK_TIMEOUT = 5;
const timedOut = (e: unknown) =>
  e instanceof Error &&
  e.name === 'ConnectionError' &&
  (e as { reason?: unknown }).reason === LK_TIMEOUT;

type Joinable = {
  connect: (url: string, token: string) => Promise<unknown>;
  disconnect: () => Promise<unknown>;
};

/** connect `room` (the signal step), bounded by `ms`. A room whose signal failed is dropped at
 *  once. Its connect is still running after a timeout, and it would otherwise join later: a
 *  room nobody holds, with an agent dispatched into it. */
export async function signal(room: Joinable, url: string, token: string, ms = SIGNAL_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new SignalFailed(`signal timeout (${ms / 1000}s)`, true)), ms);
  });
  try {
    await Promise.race([room.connect(url, token), timeout]);
  } catch (e) {
    room.disconnect().catch(() => {});
    throw e instanceof SignalFailed ? e : new SignalFailed(e, timedOut(e));
  } finally {
    clearTimeout(timer);
  }
}

/** watch the pinned channel through one voice connect. Start it before the token is minted. */
export function watchChannel(pin: PinSource) {
  let lost = pin.state() === LOST;
  let wake: (() => void) | null = null;
  const off = pin.on((s) => {
    if (s === LOST) lost = true;
    wake?.();
  });
  return {
    /** the signal failed (a SignalFailed): was it the channel's? Resolves true once the channel
     *  is pinned again after a loss, or once a channel that was never lost answers again after
     *  a silence; the caller then connects once more. Resolves false when the failure is
     *  voice's own, when neither shows within `stallMs`, or when a lost channel is not back
     *  within `awayMs`. */
    async back(e: unknown, stallMs = STALL_MS, awayMs = AWAY_MS): Promise<boolean> {
      try {
        if (!(e instanceof SignalFailed) || !rides(pin.state())) return false;
        if (!lost && !e.silent) return false;
        const failedAt = Date.now();
        let answered = false;
        if (!lost && pin.state() === 'pinned')
          void pin.answers?.(stallMs).then(
            (ok) => {
              answered = ok;
              if (ok) wake?.();
            },
            () => {}
          );
        while (!(pin.state() === 'pinned' && (lost || answered))) {
          const left = failedAt + (lost ? awayMs : stallMs) - Date.now();
          if (left <= 0 || !rides(pin.state())) return false;
          await new Promise<void>((done) => {
            const t = setTimeout(done, left);
            wake = () => {
              clearTimeout(t);
              done();
            };
          });
          wake = null;
        }
        return true;
      } finally {
        off();
      }
    },
    /** the connect is over (its signal is up, or it failed for good) */
    stop: () => {
      off();
    },
  };
}
