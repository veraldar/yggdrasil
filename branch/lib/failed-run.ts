/** The owner's own turn that ended without an answer: the id of its failed message, or ''. A turn that was typed raises the page's
 *  error itself (its POST says so); one that was SPOKEN reaches the brain through the voice agent, its failed message has no text and is
 *  not in the transcript, so the page took it for a finished run. A stopped turn is not a failure, and a machine's turn is not the
 *  owner's. Only the last message counts: whatever comes after it (his next words, a retry) is newer than the failure. */
type Raw = {
  role?: string;
  info?: { id?: string; role?: string; parentID?: string; error?: { name?: string } | null };
};

export function failedRun(msgs: readonly Raw[], ownerTurns: ReadonlySet<string | undefined>): string {
  const last = msgs[msgs.length - 1];
  if ((last?.info?.role || last?.role) !== 'assistant') return '';
  const e = last?.info?.error;
  if (!e || e.name === 'MessageAbortedError') return '';
  return ownerTurns.has(last?.info?.parentID) ? last?.info?.id || '' : '';
}
