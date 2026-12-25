/**
 * S2 — a reply the page starts never steps on the tail of the owner's last word: it waits until 0.4 s after
 * the owner's last sound (the mic bars' reading). lib/speech.ts asks the gate once per reply start (setQuietGate).
 * Holds in every conversation (brief5b): not a switch.
 */
export const QUIET_MS = 400;
let lastSound = 0;

/** the mic heard the owner (any sound above the bars' floor) */
export function noteSound(at: number = Date.now()): void {
  if (at > lastSound) lastSound = at;
}

/** the bars' own reading of the mic. A rig's fake capture device beeps all the time: the rig sets
 *  `window.__ozQuietIgnoreMic` before the page loads and says itself (window.__ozQuiet.noteSound) when it is quiet. */
export function noteMic(at: number = Date.now()): void {
  if (typeof window !== 'undefined' && (window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic) return;
  noteSound(at);
}

/** ms a reply that wants to start now must still wait for the owner's last sound to be QUIET_MS old */
export function quietWait(now: number = Date.now()): number {
  return Math.max(0, lastSound + QUIET_MS - now);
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
