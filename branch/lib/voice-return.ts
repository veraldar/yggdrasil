/** Back on screen with a voice room: its agent must be there before the owner speaks.
 *
 *  Live 12-07 18:48:49–18:50:52Z (the hub root's MAIN): the phone held the page in the background
 *  88 s, the pinned channel was lost, the voice agent left the empty room. On screen again the
 *  page re-pinned (18:50:27), its room came back — but nothing brought the agent back until a
 *  hold re-armed it 22 s later (18:50:50). The owner had started speaking at 18:50:38: every word
 *  before the agent joined went nowhere; it heard only the closing "over" ("turn was only the
 *  keyword, skipping"). So on coming back on screen the page now waits for its channel, then
 *  checks the room and re-arms the dispatch at once when the agent is missing.
 *
 *  Live probe 12-07 21:03 (release 2103): after an 80 s background the pin was back in 0.4 s, but the
 *  room was still RECONNECTING — LiveKit's own backoff, which cannot win (the server dropped the
 *  phone long ago), ran ~21 s before it gave up and the page connected fresh (new token + dispatch).
 *  A room still reconnecting a short grace after the channel is back is now dropped at once: the
 *  page's own Disconnected path then connects fresh, ~20 s sooner. A room that is CONNECTING (a fresh
 *  connect already on its way) is left alone.
 *
 *  No imports (livekit stays out): it runs on the phone and under `node --test`. */

/** the pinned channel as lib/pinned.ts `pinSource` gives it */
export type PinSource = {
  state: () => string;
  on: (f: (s: string) => void) => () => void;
};

/** what of a livekit Room this needs */
export type RoomLike = { state: string };

export type ReturnDeps<R extends RoomLike> = {
  pin: PinSource;
  /** the page's current voice room (null: no voice on this page now) */
  room: () => R | null;
  /** resolves truthy when an agent is (or comes) into the room within `ms` (lib/voice-room agentInRoom) */
  agentIn: (room: R, ms: number) => Promise<unknown>;
  /** asks for the agent again (POST /api/dispatch) and waits `ms` for it (page.tsx rearmAgent) */
  rearm: (room: R, ms: number) => Promise<unknown>;
  /** drops a room stuck reconnecting: the page's own Disconnected path connects a fresh one */
  refresh: (room: R) => Promise<unknown>;
};

export type ReturnResult =
  'no-room' | 'not-connected' | 'present' | 'rearmed' | 'missing' | 'moved' | 'refreshed';

/** how long the channel may take to come back first, and the two agent waits */
export const PIN_WAIT_MS = 20_000;
export const AGENT_LOOK_MS = 1_500;
export const REARM_WAIT_MS = 10_000;
/** how long a room still reconnecting may take to come back by itself once the channel is back */
export const ROOM_GRACE_MS = 3_000;
const POLL_MS = 200;

/** a channel on its way (first open, or back after a loss) — anything else is settled */
const opening = (s: string) => s === 'connecting' || s === 'reconnecting';

function settled(pin: PinSource, ms: number): Promise<void> {
  if (!opening(pin.state())) return Promise.resolve();
  return new Promise((done) => {
    let off = () => {};
    const t = setTimeout(() => {
      off();
      done();
    }, ms);
    off = pin.on((s) => {
      if (!opening(s)) {
        clearTimeout(t);
        off();
        done();
      }
    });
  });
}

/** livekit ConnectionState values of a room trying to get its old connection back */
const recovering = (s: string) => s === 'reconnecting' || s === 'signalReconnecting';

function until(ok: () => boolean, ms: number): Promise<void> {
  return new Promise((done) => {
    const end = Date.now() + ms;
    const look = () => (ok() || Date.now() >= end ? done() : void setTimeout(look, POLL_MS));
    look();
  });
}

/** the page came back on screen: make sure its voice room has its agent */
export async function ensureAgentOnReturn<R extends RoomLike>(
  d: ReturnDeps<R>,
  ms = { pin: PIN_WAIT_MS, look: AGENT_LOOK_MS, rearm: REARM_WAIT_MS, grace: ROOM_GRACE_MS }
): Promise<ReturnResult> {
  if (!d.room()) return 'no-room';
  await settled(d.pin, ms.pin);
  const room = d.room();
  if (!room) return 'no-room';
  if (recovering(room.state)) {
    // a short background: the room comes back by itself once the channel is back
    await until(() => !recovering(room.state) || d.room() !== room, ms.grace ?? ROOM_GRACE_MS);
    if (d.room() !== room) return 'moved';
    if (recovering(room.state)) {
      await d.refresh(room); // a long one: its backoff cannot win — a fresh connect now
      return 'refreshed';
    }
  }
  // a room connecting (or gone) is its own handlers' (a fresh connect with a fresh token and
  // dispatch is on its way): dispatching into it now would only race them
  if (room.state !== 'connected') return 'not-connected';
  if (await d.agentIn(room, ms.look)) return 'present';
  if (d.room() !== room) return 'moved';
  return (await d.rearm(room, ms.rearm)) ? 'rearmed' : 'missing';
}
