/** One stage's readiness (addendum 22 C8). The word kept here decides, at once: React's state only follows it. It used to live in a ref
 *  refreshed on render, so after a page stall a stage's `ready` and its late 3 s timer both ran before that render, both read "loading",
 *  and the last one won: a stage that had said `ready` once was dropped. */
export type StageState = 'loading' | 'ready' | 'failed';

export type StageGate = {
  readonly state: StageState;
  /** the stage is up; ignored once it is up, and after it failed (a failed stage does not come back) */
  ready(): void;
  /** the stage is off */
  fail(why: string): void;
  /** off unless ready within `ms` (the last call's limit is the one that runs). A page that stalled fires this late, with the stage's
   *  message maybe already waiting in the queue: what is waiting is handled first, the verdict is one task later — and behind
   *  `waiting`, for a message that has a longer way to go (a live stage's passes its envelope: lib/skin/envelope.ts behindRelay). */
  within(ms: number, why: string, waiting?: (then: () => void) => void): void;
  /** no verdict any more (the stage left the page) */
  stop(): void;
};

export function stageGate(changed: (state: StageState, why: string) => void): StageGate {
  let state: StageState = 'loading';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let limit = 0; // the limit that runs: a verdict of an earlier one, still on its way, does not count
  const to = (next: StageState, why: string) => {
    state = next;
    changed(next, why);
  };
  const fail = (why: string) => {
    if (state !== 'failed') to('failed', why);
  };
  const stop = () => {
    limit++;
    clearTimeout(timer);
  };
  return {
    get state() {
      return state;
    },
    ready() {
      if (state === 'loading') to('ready', '');
    },
    fail,
    within(ms, why, waiting = (then) => then()) {
      stop();
      const mine = limit;
      const verdict = () => {
        if (mine === limit && state === 'loading') fail(why);
      };
      timer = setTimeout(() => {
        timer = setTimeout(() => waiting(verdict), 0);
      }, ms);
    },
    stop,
  };
}
