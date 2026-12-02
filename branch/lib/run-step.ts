import { PENDING_TTL_MS } from './pending-ttl';

/** The message whose state the messages route reports as X-Run-State (`id|completed|role`).
 *
 *  The last RAW message lies when a prompt stacks on top of a run still in flight: the brain
 *  stores the new user message at once and runs it after the current turn, so the last raw
 *  message is that prompt (`|0|user`) and the page's wedge guard reads "the runner never picked
 *  it up" and aborts the LIVE run. So scan back for the last assistant message: un-completed, it
 *  is the run in progress and its state is the true one (`|0|assistant`).
 *
 *  An un-completed step older than PENDING_TTL_MS used to count as debris (a crashed opencode
 *  leaves them). But a turn can run longer than that: 12-02 a lead's turn (started 18:52 CET)
 *  was still running at 19:59 with MAIN's prompt stacked on top; its 67-minute-old step was
 *  skipped, the route said `|0|user`, and the owner's open page aborted the turn. While the brain
 *  itself says the session is busy (`brainBusy`, its /session/status), the step is the run,
 *  whatever its age; the age gate stays only for a session the brain is not running. */
export function runStepMessage<M extends RunMsg>(
  msgs: M[],
  brainBusy: boolean,
  now = Date.now()
): M | undefined {
  let stateMsg = msgs[msgs.length - 1];
  for (let i = msgs.length - 1; i >= 0 && i >= msgs.length - 8; i--) {
    const m = msgs[i];
    if ((m.info?.role || m.role || '') !== 'assistant') continue;
    const done = m.info?.time?.completed || 0;
    if (!done && (brainBusy || (m.info?.time?.created || 0) > now - PENDING_TTL_MS)) {
      stateMsg = m;
    }
    break; // the LAST assistant message decides — older ones are history
  }
  return stateMsg;
}

export type RunMsg = {
  role?: string;
  id?: string;
  info?: { id?: string; role?: string; time?: { created?: number; completed?: number } };
};
