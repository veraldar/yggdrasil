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
