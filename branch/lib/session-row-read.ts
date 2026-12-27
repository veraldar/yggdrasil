/** What a row of the session list reads of a transcript: its newest messages, not all of it.
 *
 *  12-26 07:00Z, the phone's root list hung on "…": every build of the list read the whole
 *  transcript of each of its sessions (57 MB, 28 of them MAIN's) for an 80-character preview, and
 *  the brain writes a transcript out while every other request waits for its sessions — GET /root,
 *  the root list, among them.
 *
 *  The answer is the one the whole transcript gives. Read whole after all: a tail without a word
 *  in it (a long run of tool steps), and a proxy's tail without a message of the owner's (the
 *  brain's `time.user` knows the owner's newest message of its own sessions, not of another
 *  root's). A brain that does not know `last` answers whole, as before.
 *
 *  No imports of its own (the fetch is handed in): it runs under `node --test`. */

/** newest messages asked for: a run's tool steps are messages too */
export const ROW_TAIL = 30;
/** how many messages stand before the first one of the answer (root/src/main.rs list_messages) */
const AT_HEADER = 'x-transcript-at';

export type RowMsg = {
  role?: string;
  info?: {
    role?: string;
    summary?: boolean;
    time?: { created?: number; completed?: number };
    meta?: { auto?: boolean; internal?: boolean; origin?: string; switch_line?: boolean };
  };
  parts?: Array<{ type?: string; text?: string }>;
};
type Fetch = (path: string) => Promise<{ data: unknown; headers: Headers }>;

export function textOf(parts: RowMsg['parts']) {
  return (parts || [])
    .filter((p) => p.type === 'text')
    .map((p) => p.text || '')
    .join(' ')
    .trim();
}

/** the owner's own message: no report, no wake, no other session's (the brain's owner_at) */
export const isOwners = (m: RowMsg) =>
  m.info?.role === 'user' &&
  !m.info?.meta?.auto &&
  !m.info?.meta?.internal &&
  !m.info?.meta?.origin &&
  !(m.parts || []).some((p) => p.type === 'compaction');

/** the line said at a voice switch (C3) is no reply */
export const isSwitchLine = (m: RowMsg) => m.info?.meta?.switch_line === true;

/** the request for a roll-up and the roll-up itself: the model's memory, nothing anyone said (the chat hides it too) */
const isRolling = (m: RowMsg) => m.info?.summary === true || (m.parts || []).some((p) => p.type === 'compaction');

/** what a row never previews, counts as a reply or reads the run's state from */
export const isAside = (m: RowMsg) => isSwitchLine(m) || isRolling(m);

/** the newest messages of `sid` that a row needs, and how many the transcript holds */
export async function readRow(
  fetch: Fetch,
  sid: string,
  proxy: boolean
): Promise<{ all: RowMsg[]; total: number }> {
  const path = `/session/${sid}/message`;
  const r = await fetch(`${path}?last=${ROW_TAIL}`);
  const tail = r.data as RowMsg[];
  const at = Number(r.headers.get(AT_HEADER)) || 0;
  const said = tail.some((m) => !isAside(m) && textOf(m.parts));
  const enough = said && (!proxy || tail.some((m) => !isAside(m) && isOwners(m)));
  if (at === 0 || enough) return { all: tail, total: at + tail.length };
  const all = (await fetch(path)).data as RowMsg[];
  return { all, total: all.length };
}

/** how long the list waits for the transcript of a session that lives on another root */
export const REMOTE_ROW_WAIT_MS = 1_500;

/** readRow, but another root's transcript is waited for only so long: the whole list waits for its
 *  slowest row, and a mirror of a session on a root that is away, with no copy here yet, took the
 *  brain's full 8 s on every build (12-26, an old rollout session on loki). Past the wait it throws
 *  (the list shows the brain's own row); the read is NOT aborted, so a slow root's answer still
 *  lands in the brain's copy for the next build. Own sessions are always waited for. */
export async function readRowInTime(
  fetch: Fetch,
  sid: string,
  proxy: boolean,
  wait = REMOTE_ROW_WAIT_MS
): Promise<{ all: RowMsg[]; total: number }> {
  const read = readRow(fetch, sid, proxy);
  if (!proxy) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no transcript of ${sid} in ${wait} ms`)), wait);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}
