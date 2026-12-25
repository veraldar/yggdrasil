/** The phone's own sounds that are not speech: soft notes, below the level of the voice. Hands-free the phone is often in a
 *  pocket — a card alone is never seen.
 *   playTone      T2 (slice 2, on hold — lib/slice2.ts): a reply has waited for him ≥ 20 s and he paused ≥ 2 s
 *   playTick      E1: his turn was sent ("over" or a tap) — one short tick, ≤ 80 ms
 *   playLineDrop  E2: the voice line dropped (> 2 s) — two notes going down
 *   playLineBack  E2: the line is back — the same two notes in reverse
 *  Whether to play at all (oz-cues=0, debounce) is lib/cues.ts's call. */
type Note = { hz: number; at: number; len: number; gain: number };

function play(notes: Note[], closeMs: number): void {
  try {
    const AC: typeof AudioContext | undefined = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    void ctx.resume();
    const t0 = ctx.currentTime + 0.02;
    for (const n of notes) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = n.hz;
      const a = t0 + n.at;
      g.gain.setValueAtTime(0.0001, a);
      g.gain.exponentialRampToValueAtTime(n.gain, a + Math.min(0.012, n.len / 3));
      g.gain.exponentialRampToValueAtTime(0.0001, a + n.len - 0.005);
      o.connect(g).connect(ctx.destination);
      o.start(a);
      o.stop(a + n.len);
    }
    setTimeout(() => void ctx.close().catch(() => {}), closeMs);
  } catch {
    /* no audio context: the card says it */
  }
}

export function playTone(): void {
  play(
    [660, 880].map((hz, i) => ({ hz, at: i * 0.18, len: 0.18, gain: 0.06 })),
    800
  );
}

/** E1: 60 ms of a 1.1 kHz sine, gain 0.04 — a click on the table, not a beep */
export const TICK_MS = 60;
export function playTick(): void {
  play([{ hz: 1100, at: 0, len: TICK_MS / 1000, gain: 0.04 }], 400);
}

/** E2: two notes of 150 ms (gain 0.05), down on the drop, up when it is back */
export const LINE_NOTES = [784, 523];
export function playLineDrop(): void {
  play(
    LINE_NOTES.map((hz, i) => ({ hz, at: i * 0.17, len: 0.15, gain: 0.05 })),
    800
  );
}
export function playLineBack(): void {
  play(
    [...LINE_NOTES].reverse().map((hz, i) => ({ hz, at: i * 0.17, len: 0.15, gain: 0.05 })),
    800
  );
}
