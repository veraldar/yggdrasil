/** The two cost rules of a drawn/main stage (contract §4.1 and §5), as pure functions the stage component calls:
 *  - drawn levels go on the element the stage document marked `data-levels` (else on <html>), quantised to 1/64, and a
 *    write that would not change the quantised value is skipped;
 *  - the main layer is `visibility:hidden` whenever something covers it, so the sealed frame stops rendering. */
import { quantiseLevel } from './snapshot';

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
