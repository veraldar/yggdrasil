/** In-process run-completion fanout. The watchdog's opencode SSE sees every
 *  run finish (session.idle / a message.updated with time.completed set);
 *  HTTP handlers subscribe here to push "run done" to connected phone pages.
 *
 *  Next 15 bundles each route as its own module graph — a plain module-level
 *  Set would give every route its own disconnected registry. The subscriber
 *  set lives on globalThis so the watchdog's emits reach the SSE route. */
/** Why a run signal fired:
 *  - 'idle'  — opencode session.idle: the WHOLE run finished (all steps);
 *              the only signal the hands-free auto-listen may speak on.
 *  - 'step'  — one assistant step message completed mid-run. Refresh-only:
 *              speaking here restarts the deck on every step of a multi-step
 *              run (req 09-28: audio restarted from the start 10-20s in). */
export type RunDoneReason = 'idle' | 'step';
type Cb = (sid: string, reason: RunDoneReason) => void;

const g = globalThis as unknown as { __ozRunDoneSubs?: Set<Cb>; __ozRunErrSubs?: Set<ErrCb> };
const subs: Set<Cb> = (g.__ozRunDoneSubs ??= new Set<Cb>());

export function onRunDone(cb: Cb): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

export function emitRunDone(sid: string, reason: RunDoneReason): void {
  for (const cb of subs) {
    try {
      cb(sid, reason);
    } catch {
      /* a dead subscriber must not kill the event stream */
    }
  }
}

/** Run FAILED — prompt never ran (opencode 500/down) or the watchdog killed
 *  a stalled run. The phone shows this at once instead of holding "working…"
 *  until poll heuristics notice (2026-09-30: 15 minutes of silence). */
type ErrCb = (sid: string, message: string) => void;
const errSubs: Set<ErrCb> = (g.__ozRunErrSubs ??= new Set<ErrCb>());

export function onRunError(cb: ErrCb): () => void {
  errSubs.add(cb);
  return () => {
    errSubs.delete(cb);
  };
}

export function emitRunError(sid: string, message: string): void {
  for (const cb of errSubs) {
    try {
      cb(sid, message);
    } catch {
      /* a dead subscriber must not kill the event stream */
    }
  }
}

/** A line the brain says on the run-events stream of one session (`run.line` on its /event bus, root/src/run_lines.rs):
 *  `tree|{…}`, `file|in|<name>`, `file|out|<name>`, `error|<why>`. The route writes it as `data: <line>`.
 *  The page ignores a line it does not know (lib/skin/run-lines.ts). */
type LineCb = (sid: string, line: string) => void;
const lineSubs: Set<LineCb> = ((
  globalThis as unknown as { __ozRunLineSubs?: Set<LineCb> }
).__ozRunLineSubs ??= new Set<LineCb>());

export function onRunLine(cb: LineCb): () => void {
  lineSubs.add(cb);
  return () => {
    lineSubs.delete(cb);
  };
}

export function emitRunLine(sid: string, line: string): void {
  for (const cb of lineSubs) {
    try {
      cb(sid, line);
    } catch {
      /* a dead subscriber must not kill the event stream */
    }
  }
}
