/**
 * Slice 2 of the conversation spec — ON HOLD (architect verdict 12-24). The code is kept; nothing here runs by default:
 *   W3  the agent's `send_offer` shows "send? N words" on the card (silently)
 *   O4  a turn closed after a talk-over carries `then`: "answer" drops the rest of the old reply (▶ "rest" on its bubble)
 *   T2  one soft two-note tone when a reply has been held ≥ 20 s and he pauses ≥ 2 s (lib/tone.ts)
 * It is not behind "new" (lib/conv.ts): a phone on "new" gets none of it. It runs only when this device has
 * localStorage `oz-slice2` = '1' (the rigs; nothing in the app sets it) AND the agent runs with DUPLEX_SLICE2=1.
 * W5 (the question wait) was dropped.
 */
export const SLICE2_KEY = 'oz-slice2';
export const TONE_HOLD_MS = 20_000;
export const TONE_PAUSE_MS = 2_000;

export function slice2On(): boolean {
  try {
    return localStorage.getItem(SLICE2_KEY) === '1';
  } catch {
    return false;
  }
}

/** the rig shortens the hold through localStorage (oz-tone-hold-ms); nothing in the app sets it */
export function toneHoldMs(): number {
  try {
    const v = Number(localStorage.getItem('oz-tone-hold-ms'));
    return v > 0 ? v : TONE_HOLD_MS;
  } catch {
    return TONE_HOLD_MS;
  }
}
