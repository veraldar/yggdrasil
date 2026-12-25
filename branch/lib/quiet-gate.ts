/**
 * S2 — a reply the page starts never steps on the tail of the owner's last word: it waits until 0.4 s after
 * the owner's last sound (the mic bars' reading). lib/speech.ts asks the gate when a reply wants to start, and
 * again while he goes on speaking (setQuietGate).
 * Holds in every conversation (brief5b): not a switch.
 */
export const QUIET_MS = 400;
/** the longest a reply waits for him to stop, from the first time it wanted to start (DX-27d) */
export const QUIET_CAP_MS = 15_000;
/** the bars' floor: anything the mic picks up (the S2 gate waits on it) */
export const SOUND_LEVEL = 0.3;
/** his voice, on the bars' scale (0 … 2.2) — what a talk-over is judged on. Speech fills the scale (93 % of its frames
 *  even at -48 dBFS); room noise and what leaks of the phone's own reply stay under it up to about -45 dBFS */
export const VOICE_LEVEL = 1.5;
let lastSound = 0;
let lastVoice = 0;

/** the mic heard the owner (a rig says it: a sound is his voice unless it says how loud) */
export function noteSound(at: number = Date.now(), level: number = Infinity): void {
  if (at > lastSound) lastSound = at;
  if (level > VOICE_LEVEL && at > lastVoice) lastVoice = at;
}

/** when the mic last heard him speak (0 = never: no reading) */
export function voiceAt(): number {
  return lastVoice;
}

/** the bars' own reading of the mic. A rig's fake capture device beeps all the time: the rig sets
 *  `window.__ozQuietIgnoreMic` before the page loads and says itself (window.__ozQuiet.noteSound) when it is quiet. */
export function noteMic(level: number, at: number = Date.now()): void {
  if (typeof window !== 'undefined' && (window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic) return;
  if (level > SOUND_LEVEL) noteSound(at, level);
}

/** ms a reply that wants to start now must still wait for the owner's last sound to be QUIET_MS old */
export function quietWait(now: number = Date.now()): number {
  return Math.max(0, lastSound + QUIET_MS - now);
}

/** asked again while a reply waits: only his VOICE keeps it waiting — a room's noise never starves a reply */
export function voiceWait(now: number = Date.now()): number {
  return Math.max(0, lastVoice + QUIET_MS - now);
}

/** ms since the owner's last sound */
export function quietFor(now: number = Date.now()): number {
  return lastSound ? now - lastSound : Infinity;
}

/** rig hook (e2e/turn-fixes.spec.ts): a sound the mic "heard" without a voice in the room — harmless in the app */
if (typeof window !== 'undefined') {
  (window as unknown as { __ozQuiet?: { noteSound: (at?: number) => void; quietFor: () => number } }).__ozQuiet = {
    noteSound,
    quietFor: () => quietFor(),
  };
}
