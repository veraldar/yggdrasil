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
};

export type ReturnResult =
  'no-room' | 'not-connected' | 'present' | 'rearmed' | 'missing' | 'moved';

/** how long the channel may take to come back first, and the two agent waits */
export const PIN_WAIT_MS = 20_000;
export const AGENT_LOOK_MS = 1_500;
export const REARM_WAIT_MS = 10_000;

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

/** the page came back on screen: make sure its voice room has its agent */
export async function ensureAgentOnReturn<R extends RoomLike>(
  d: ReturnDeps<R>,
  ms = { pin: PIN_WAIT_MS, look: AGENT_LOOK_MS, rearm: REARM_WAIT_MS }
): Promise<ReturnResult> {
  if (!d.room()) return 'no-room';
  await settled(d.pin, ms.pin);
  const room = d.room();
  if (!room) return 'no-room';
  // a room that is not connected is its own handlers' (reconnect / Disconnected → a fresh connect
  // with a fresh token and dispatch): dispatching into it now would only race them
  if (room.state !== 'connected') return 'not-connected';
  if (await d.agentIn(room, ms.look)) return 'present';
  if (d.room() !== room) return 'moved';
  return (await d.rearm(room, ms.rearm)) ? 'rearmed' : 'missing';
}
