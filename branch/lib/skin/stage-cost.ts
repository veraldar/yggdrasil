/** The two cost rules of a drawn/main stage (contract §4.1 and §5), as pure functions the stage component calls:
 *  - drawn levels go on the element the stage document marked `data-levels` (else on <html>), quantised to 1/64, and a
 *    write that would not change the quantised value is skipped;
 *  - the main layer is `visibility:hidden` whenever something covers it, so the sealed frame stops rendering. */
import { type Pose, quantiseLevel } from './snapshot';

type Levels = { v: number; m: number };

type StyleHost = { style: { setProperty(k: string, v: string): void } };
type DocLike = { querySelector(s: string): unknown; documentElement: unknown } | null | undefined;

/** where a drawn stage's levels go: its `[data-levels]` element, else <html> */
export function levelTarget(d: DocLike): StyleHost | null {
  return ((d?.querySelector('[data-levels]') ?? d?.documentElement) as StyleHost | null) ?? null;
}

/** a writer per stage: `write(doc, rawV, rawM)` quantises to 1/64 and writes `--v/--m` only when the pair moved
 *  (false = nothing written). A new document (the frame reloaded) is written afresh. */
export function levelWriter() {
  let last: Levels | null = null;
  let lastDoc: unknown = null;
  return (d: DocLike, rawV: number, rawM: number): boolean => {
    const v = quantiseLevel(rawV);
    const m = quantiseLevel(rawM);
    if (d === lastDoc && last && last.v === v && last.m === m) return false;
    const s = levelTarget(d)?.style;
    if (!s) return false;
    s.setProperty('--v', String(v));
    s.setProperty('--m', String(m));
    last = { v, m };
    lastDoc = d;
    return true;
  };
}

/** the main layer's CSS visibility */
export const mainLayerVisibility = (covered: boolean): 'hidden' | 'visible' =>
  covered ? 'hidden' : 'visible';

/** The host's level loop (contract §4: the host writes levels at the live rate, 25 Hz). A frame every 16 ms makes Blink restyle every
 *  element that runs a CSS animation, so the loop exists only while something can move: no scheduled callback at all otherwise. */
export const LEVEL_TICK_MS = 40;

export type LoopSignals = {
  ready: boolean;
  /** document.hidden */
  hidden: boolean;
  /** a sheet or another page covers this stage (its frame is not drawn) */
  covered: boolean;
  /** the snapshot's pose: 'speaking' = the reply's loudness moves, 'listening' = the mic bars move */
  pose: Pose;
  /** hands-free is on with its room up: the mic level can move whatever the pose is */
  handsFree: boolean;
  /** a caption line is being shown (the stage asks for text) */
  caption: boolean;
};

/** does the level loop run? Only for a ready, visible, uncovered stage while the mouth, the mic or the caption can move. */
export function levelLoopOn(s: LoopSignals): boolean {
  if (!s.ready || s.hidden || s.covered) return false;
  return s.pose === 'speaking' || s.pose === 'listening' || s.handsFree || s.caption;
}
