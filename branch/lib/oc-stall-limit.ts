/** How long a live run may stay silent before the stall watchdog aborts it (oc-watchdog.ts).
 *
 *  12-14 friction 6804: a session another root started (it reports there: `report_to`) waits for
 *  its engine's quota reset INSIDE its turn, and that wait streams no events. The home app's
 *  10-minute watchdog read it as a wedge and aborted it twice (#6735, #6743). A silent wait for a
 *  reset is not a wedge, so the ordinary limit applies to ordinary runs only.
 *  Pure, no imports: node --test runs it (lib/oc-stall-limit.test.mjs). */

/** 10min, not less: opencode emits NO events during a long silent tool call
 *  (verified: `sleep 45` shows quiet growing to ~30s+), so renders/builds
 *  look like stalls. 10min tolerates those; the real 2h hang this guards
 *  against was silent from its first second. Env-tunable for tuning. */
export const STALL_MS = Number(process.env.OC_STALL_MS) || 10 * 60_000;

/** The proxy of a session on another root: that root's own turn may wait for a reset for up to
 *  the brain's fallback-wait cap (6 h, `YGG_FALLBACK_WAIT_MAX_MIN`) with no event reaching us;
 *  past it the run is a wedge after all. */
export const REMOTE_HOLD_MS = 6 * 60 * 60_000 + STALL_MS;

type Info = {
  report_to?: { root?: unknown } | null;
  remote?: { root?: unknown } | null;
  paused?: { until?: unknown } | null;
} | null;

/** The quiet time after which a run of this session (the brain's `GET /session/:id`) is aborted. */
export function stallLimitMs(info: Info | undefined, now: number): number {
  if (!info) return STALL_MS;
  // started by a peer root: it reports elsewhere and its quota wait is the brain's to end
  if (typeof info.report_to?.root === 'string' && info.report_to.root) return Infinity;
  // held for a quota reset that has not come yet
  if (typeof info.paused?.until === 'number' && info.paused.until > now) return Infinity;
  // the proxy of another root's session
  if (typeof info.remote?.root === 'string' && info.remote.root) return Math.max(REMOTE_HOLD_MS, STALL_MS);
  return STALL_MS;
}
