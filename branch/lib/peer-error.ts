/** A transcript read the brain could not get from the other root (the proxy's home) in time:
 *  the brain answers 502/504 ("no answer from loki") within seconds now (root/src/transcript_pull.rs).
 *  The messages route passed that on as a generic 500 ("brain 502 on /session/…/message") — 12-15
 *  08:01–08:03 that was 15 of loki's 20 failed answers. The status is kept: a stalled line is a
 *  gateway failure, not an app crash, and the page's poll treats it as transient. null for any
 *  other failure (those stay what they were). */
export function peerStall(e: unknown): { status: 502 | 504; body: { error: string; code: 'peer_no_answer' } } | null {
  const s = (e as { status?: number } | null)?.status;
  if (s !== 502 && s !== 504) return null;
  const why = (e as { brainError?: string }).brainError;
  return { status: s, body: { error: why || 'no answer from the root this session lives on', code: 'peer_no_answer' } };
}

/** The header the brain puts on a transcript it served from its last copy because the root the
 *  session lives on cannot be reached (root/src/transcript_pull.rs): the copy's age in ms. */
export const OFFLINE_HEADER = 'x-peer-offline';

/** The age (ms) of an offline copy, or null when the answer is live. A present header always
 *  counts as offline, whatever its value says. */
export function offlineAge(headers: { get(name: string): string | null } | null | undefined): number | null {
  const v = headers?.get(OFFLINE_HEADER);
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** X-Run-State for a transcript that is only the last known copy. The real one (`id|completed|role`)
 *  is evidence about a run, and a copy that old is not: its last message may be the owner's prompt
 *  with the answer written after the line dropped (`|0|user`: the page's wedge guard takes that
 *  for "the runner never picked it up" and aborts a healthy run), or a step that finished since
 *  (`|0|assistant`: a busy indicator that never clears). `offline` in the role slot matches none
 *  of the page's checks; completed stays 0 so nothing reads as a finished, settled run. */
export function offlineRunState(lastId: string | undefined): string {
  return `${lastId || 'none'}|0|offline`;
}

/** "4 min" / "2 h 5 min" / "1 d 3 h": how old an offline copy is, for the line that says so. */
export function offlineAgo(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}
