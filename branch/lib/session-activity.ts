/**
 * MAIN's transcript is the owner's conversation with the coordinator (owner 12-02, after the
 * 19:04 "(← ljoolq friction forensics) INTERIM — retry is ready…" turn showed up in it): a turn
 * another session wrote (`from`, tagged "(← title)", here or on another root) or one the brain
 * relayed itself (`auto`: ASYNC-DONE, a wake-up) is work traffic between the sessions and the
 * coordinator. The page keeps it out of the transcript; the full log (the log key) shows it
 * (owner 12-03: "this is part of the logs for me"); storage keeps every turn. The coordinator's
 * replies — to the owner or to a session — always stay: the reply is the prose the owner reads.
 * The owner's own turns (no sender) always stay.
 */

type Turn = { role: string; from?: unknown; auto?: boolean };

/** a turn that is session activity, not the owner's conversation */
export function isSessionActivity(m: Turn): boolean {
  return m.role === 'user' && (!!m.from || !!m.auto);
}

/** what the transcript shows: everything, or (activity hidden) all but the session activity */
export function shownTurns<T extends Turn>(list: T[], hideActivity: boolean): T[] {
  return hideActivity ? list.filter((m) => !isSessionActivity(m)) : list;
}
