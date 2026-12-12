/**
 * Who typed a stored user turn (owner 12-08 17:31, after an "ASK from thor's claude-install build
 * session…" turn showed in MAIN as "(you)": "Not from me should not show as 'you' and not visible
 * for me").
 *
 * A turn that names no sender (`meta.from` / `meta.origin`) and is not the brain's own
 * (`meta.auto`) used to read as the owner's. It is not: a session's self-wake timer, a script, a
 * session's own curl to MAIN, another root's session posting through the root link — all post with
 * no meta at all. Since the app's first keyed send (2026-11-29 11:34Z) every turn the owner sends
 * carries the door's mark, the brain's `owner_marked` rule (root/src/main.rs, RQ eval 12-07):
 * - `meta.key`: the app's send key (the session page, fix-it, the queue, the terminal page);
 * - `modality: "voice"`: hands-free speech (voice/agent.py);
 * - `meta.person: "owner"`: a root relaying the owner's message.
 * A later user turn with none of them is a bare post — machine traffic, never the owner's words.
 * Turns from before the keys came in keep their old reading (the owner's), so no word the owner
 * typed then is lost. A copy the brain sent again after a restart (`meta.resent_of`) is read as
 * its original.
 */

/** before this, the app sent the owner's turns without a key (first keyed send: 11-29 11:34:13Z) */
export const OWNER_MARKS_SINCE = Date.UTC(2026, 10, 29, 11, 0, 0);

export type StoredInfo = {
  id?: string;
  role?: string;
  modality?: string;
  time?: { created?: number };
  meta?: Record<string, unknown> | null;
};

/** the door's mark on a turn the owner sent (main.rs `owner_marked`) */
export function ownerMarked(info: StoredInfo): boolean {
  const m = info.meta || {};
  return (
    (typeof m.key === 'string' && m.key !== '') ||
    info.modality === 'voice' ||
    m.person === 'owner'
  );
}

/** a user turn that names no sender, is not the brain's own and carries no owner mark —
 *  `original`: the turn a resent copy (`meta.resent_of`) repeats, when the transcript has it */
export function isBarePost(info: StoredInfo, original?: StoredInfo): boolean {
  if (info.role !== 'user') return false;
  const m = info.meta || {};
  if (m.from || typeof m.origin === 'string' || m.auto === true) return false;
  if (typeof m.resent_of === 'string' && m.resent_of && original) return isBarePost(original);
  if (ownerMarked(info)) return false;
  return (info.time?.created || 0) >= OWNER_MARKS_SINCE;
}
