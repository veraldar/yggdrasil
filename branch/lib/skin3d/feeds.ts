/** Live mode (plan §5 L0): what the session is doing → the body's state. Pure; the hook in
 *  components/skin/use-skin-state.ts keeps the timestamps. An error wins, then a file coming in or
 *  going out, then a finished turn, then work; otherwise idle. `deleg` has no session signal yet. */
import type { SkinState } from './types';

export type SessionSignals = {
  busy: boolean;
  /** hands-free: the reply is being made */
  processing?: boolean;
  /** an error is showing (the run failed) */
  error?: boolean;
  /** ms timestamps of the last edges */
  errorAt?: number;
  doneAt?: number;
  inAt?: number;
  outAt?: number;
  now: number;
};

export const HOLD = { err: 4000, in: 2500, out: 4000, done: 2000 } as const;

export function skinStateOf(s: SessionSignals): SkinState {
  const since = (t?: number) => (t == null ? Infinity : s.now - t);
  if (s.error || since(s.errorAt) < HOLD.err) return 'err';
  if (since(s.inAt) < HOLD.in) return 'in';
  if (since(s.outAt) < HOLD.out) return 'out';
  if (s.busy || s.processing) return 'work';
  if (since(s.doneAt) < HOLD.done) return 'done';
  return 'idle';
}

/** When the state may change next without a new signal (a hold running out), or null. */
export function nextChangeIn(s: SessionSignals): number | null {
  let best: number | null = null;
  for (const [k, hold] of [
    ['errorAt', HOLD.err],
    ['inAt', HOLD.in],
    ['outAt', HOLD.out],
    ['doneAt', HOLD.done],
  ] as const) {
    const t = s[k];
    if (t == null) continue;
    const left = t + hold - s.now;
    if (left > 0 && (best == null || left < best)) best = left;
  }
  return best;
}
