/** Vanta 3D (lazy skin): shared types. Pure: no DOM, no three — the unit tests import these files. */
import type { Emo } from '../mood-tags';

/** The body layer (L0): what the session is doing. `in`/`out` = a file comes in / goes out. */
export const SKIN_STATES = ['idle', 'work', 'deleg', 'done', 'err', 'in', 'out'] as const;
export type SkinState = (typeof SKIN_STATES)[number];

/** One chain step: a state, an emotion and how long to hold once both have arrived. */
export type Step = { state: SkinState; emo: Emo; holdMs: number };
export type Chain = { steps: Step[]; loop: boolean };

export const DEFAULT_HOLD_MS = 1500;
/** the mood queue's cross-fade (lib/skin/mood-queue.ts DEFAULT_MS): a chain fades faces the same way */
export const FADE_MS = 250;
/** in a transfer A → B, B's enter clip starts when A's exit is this far along (plan §5) */
export const ENTER_AT = 0.6;
