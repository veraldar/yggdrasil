/** Skins phase 0: the per-frame numbers a skin reads (never sent as events, read each frame).
 *  mic: the owner's mic level 0..1 — the session page's equalizer writes it while its bars run.
 *  mouth: the reply's loudness 0..1 — lib/speech.ts `mouthLevel()`. */
let mic = 0;
let micAt = 0;

export function setMicLevel(bars: number[]): void {
  let sum = 0;
  for (const b of bars) sum += Math.min(1, b);
  mic = bars.length ? sum / bars.length : 0;
  micAt = Date.now();
}

/** 0 once the bars stop (unmounted, no mic) for 300 ms */
export function micLevel(): number {
  return Date.now() - micAt > 300 ? 0 : mic;
}
