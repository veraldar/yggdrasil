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
