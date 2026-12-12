/** Hands-free speaks every answer (L16) — one after another, oldest first. The page used to say only
 *  the NEWEST finished reply: when several landed in one wait (a queued turn and an inbox wake, 11-30
 *  15:36–15:38), the older ones fell under the heard watermark and were never said (4 of 10 replies). */
type Reply = { role: string; text: string; time: number; done?: boolean };

/** the oldest finished reply with words, newer than `after` (the heard watermark / what was played) */
export function nextUnheard<T extends Reply>(msgs: T[], after: number): T | undefined {
  return msgs.find((m) => m.role === 'assistant' && m.done !== false && m.time > after && !!m.text.trim());
}

/** the newest finished reply's time — a stop (said or tapped) marks the whole backlog heard */
export function newestReplyTime(msgs: Reply[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'assistant' && m.done !== false && m.text.trim()) return m.time;
  }
  return 0;
}

/** At most this many backlog replies are said in a row (MAIN 11-30: a long absence must not turn
 *  hands-free into a 10-minute readout) — the older ones are named, never silently dropped. */
export const BACKLOG_CAP = 5;

/** The unheard finished replies above `after`, oldest first: `say` = at most the `cap` most recent,
 *  `skipped` = the older ones (they wait for "catch up"). */
export function planBacklog<T extends Reply>(msgs: T[], after: number, cap = BACKLOG_CAP): { say: T[]; skipped: T[] } {
  const all = msgs.filter((m) => m.role === 'assistant' && m.done !== false && m.time > after && !!m.text.trim());
  return all.length > cap ? { say: all.slice(-cap), skipped: all.slice(0, all.length - cap) } : { say: all, skipped: [] };
}

/** what hands-free says after a capped backlog */
export function skippedLine(n: number): string {
  return `${n} older ${n === 1 ? 'reply' : 'replies'} skipped — say 'catch up' to hear all`;
}
