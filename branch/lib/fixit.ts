/** "fix this", the box's half (owner 11-29, 10:01): the fix session is born WITH its brief, in
 *  one request — never a shell first and the brief after.
 *
 *  The two-step client (create, stamp, then prompt) lost the race twice live (11-28 22:22,
 *  11-29 10:01): the create landed, the channel dropped (peer.end "gone"), and the stamp and the
 *  brief never left the phone — an empty "fix main HH:MM:SS" session the owner called
 *  unacceptable. Here the app, beside the brain, does all of it before it answers:
 *    1. a session already born for this report is used again — the one holding this report's
 *       key (an earlier try whose answer the channel ate), or an EMPTY one with exactly this
 *       title (the two-step client's shell, or a try that died between create and brief);
 *    2. else one is created, with its role;
 *    3. the brief goes in with its key (`?async=1`: the brain answers once the turn is stored;
 *       the key makes a second delivery a no-op, the brain's own law for lost answers);
 *    4. a brief the brain refuses takes its fresh shell with it: no empty session is left.
 *  The same key asked twice while the first is still on its way waits for that one.
 *
 *  Empty fix sessions from before (the two-step client's orphans) are closed by `sweepOrphans`.
 *  No Next imports: the route hands in its brain caller, the unit test a stub. */
import { type FileRef, refPart } from './file-ref';

export type Oc = (path: string, init?: RequestInit) => Promise<Response>;

/** the title "fix this" gives a fix session: `fix <slug or path> <local time>` */
export const FIX_TITLE = /^fix \S+ \d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?$/i;
export const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

export type FixReq = {
  title: string;
  agent?: string;
  text: string;
  refs?: FileRef[];
  key: string;
};
export type FixOut = { id: string; title: string; again?: boolean; adopted?: boolean };

export class FixError extends Error {
  readonly status: number;
  constructor(msg: string, status: number) {
    super(msg);
    this.status = status;
  }
}

type BrainSession = {
  id: string;
  title?: string;
  agent?: unknown;
  archived?: unknown;
  card?: { status?: unknown } | null;
  time?: { created?: number; updated?: number };
};
type BrainMessage = {
  info?: { role?: string; meta?: { key?: unknown } };
  role?: string;
};

const g = globalThis as unknown as {
  __ozFixKeys?: Map<string, Promise<FixOut>>;
  __ozFixSweepAt?: number;
};
const KEYS = (g.__ozFixKeys ??= new Map());

async function j<T>(r: Promise<Response>): Promise<T> {
  const res = await r;
  if (!res.ok) throw new FixError(`brain ${res.status}`, 502);
  return (await res.json()) as T;
}

const roleOf = (m: BrainMessage) => m.info?.role || m.role || '';
const hasUser = (msgs: BrainMessage[]) => msgs.some((m) => roleOf(m) === 'user');
const hasKey = (msgs: BrainMessage[], key: string) => msgs.some((m) => m.info?.meta?.key === key);
const isArchived = (s: BrainSession) =>
  s.archived === true || (s.card && s.card.status === 'archived');

/** sessions born for this report, newest first: same title, open, under an hour old */
async function candidates(oc: Oc, title: string): Promise<BrainSession[]> {
  const list = await j<BrainSession[]>(oc('/session'));
  const now = Date.now();
  return (Array.isArray(list) ? list : [])
    .filter((s) => s.title === title && !isArchived(s) && now - (s.time?.created || 0) < 3_600_000)
    .sort((a, b) => (b.time?.created || 0) - (a.time?.created || 0));
}

async function run(oc: Oc, req: FixReq): Promise<FixOut> {
  // 1. a session already born for this report
  let target: BrainSession | null = null;
  let adopted = false;
  for (const s of await candidates(oc, req.title)) {
    const msgs = await j<BrainMessage[]>(oc(`/session/${s.id}/message`));
    if (hasKey(msgs, req.key)) return { id: s.id, title: s.title || req.title, again: true };
    if (!target && !hasUser(msgs)) {
      target = s;
      adopted = true;
    }
  }
  // 2. else a new one, with its role
  if (!target) {
    const r = await oc('/session', {
      method: 'POST',
      body: JSON.stringify({ title: req.title, ...(req.agent ? { agent: req.agent } : {}) }),
    });
    const d = (await r.json().catch(() => ({}))) as BrainSession & { error?: string };
    if (!r.ok || !d.id)
      throw new FixError(
        d.error || `brain ${r.status} on /session`,
        r.status < 500 ? r.status : 502
      );
    target = d;
  } else if (req.agent && target.agent !== req.agent) {
    // an adopted shell never got its role (the stamp died with the brief)
    await oc(`/session/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ agent: req.agent }),
    }).catch(() => null);
  }
  // 3. the brief, stored before this answers; its key makes a second delivery a no-op
  const parts = [{ type: 'text', text: req.text }, ...(req.refs || []).map(refPart)];
  let pr: Response | null = null;
  try {
    pr = await oc(`/session/${target.id}/message?async=1`, {
      method: 'POST',
      body: JSON.stringify({ parts, meta: { key: req.key } }),
    });
  } catch {
    pr = null;
  }
  if (pr?.ok)
    return { id: target.id, title: target.title || req.title, ...(adopted ? { adopted } : {}) };
  // the brain's answer was lost, or it refused: is the brief in there anyway?
  const msgs = await j<BrainMessage[]>(oc(`/session/${target.id}/message`)).catch(() => null);
  if (msgs && hasKey(msgs, req.key))
    return { id: target.id, title: target.title || req.title, ...(adopted ? { adopted } : {}) };
  // 4. not delivered: a shell born here goes with it (an adopted one stays for the next try)
  if (!adopted && msgs && !hasUser(msgs))
    await oc(`/session/${target.id}`, { method: 'DELETE' }).catch(() => null);
  const why = pr
    ? ((await pr.json().catch(() => ({}))) as { error?: string }).error || `brain ${pr.status}`
    : 'the brain did not answer';
  throw new FixError(
    `the bug report could not be delivered: ${why}`,
    pr && pr.status < 500 ? pr.status : 502
  );
}

const g2 = globalThis as unknown as { __ozFixTitles?: Map<string, Promise<unknown>> };
const TITLES = (g2.__ozFixTitles ??= new Map());

/** one fix session with its brief, whatever the channel did to earlier tries of the same key.
 *  Two reports with one title (two taps in the same second) go one after the other, so the
 *  second never adopts the first's shell while its brief is still on the way. */
export function createBriefed(oc: Oc, req: FixReq): Promise<FixOut> {
  const have = KEYS.get(req.key);
  if (have) return have;
  const before = TITLES.get(req.title) || Promise.resolve();
  const p = before
    .catch(() => null)
    .then(() => run(oc, req))
    .catch((e: unknown) => {
      KEYS.delete(req.key); // a failure is not remembered: the next try goes again
      throw e;
    });
  KEYS.set(req.key, p);
  const tail = p.catch(() => null);
  TITLES.set(req.title, tail);
  void tail.then(() => {
    if (TITLES.get(req.title) === tail) TITLES.delete(req.title);
  });
  if (KEYS.size > 500) KEYS.delete(KEYS.keys().next().value as string);
  return p;
}

/** an empty fix session this old has lost its brief for good */
export const ORPHAN_AFTER_MS = Number(process.env.YGG_FIX_ORPHAN_MS ?? 10 * 60_000);
/** (YGG_FIX_SWEEP_MS: the specs sweep on every list) */
const SWEEP_EVERY_MS = Number(process.env.YGG_FIX_SWEEP_MS ?? 10 * 60_000);

/** Close the empty fix sessions the two-step client left behind (11-28 22:22, 11-29 10:01): a
 *  title "fix <x> HH:MM:SS", open, older than ten minutes, NOT ONE user message. Closing is the
 *  brain's archive — reversible, nothing is deleted. At most once every ten minutes per app
 *  (`force` for the tests). Answers the ids it closed. */
export async function sweepOrphans(oc: Oc, force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && now - (g.__ozFixSweepAt || 0) < SWEEP_EVERY_MS) return [];
  g.__ozFixSweepAt = now;
  const closed: string[] = [];
  try {
    const list = await j<BrainSession[]>(oc('/session'));
    for (const s of Array.isArray(list) ? list : []) {
      const age = now - (s.time?.created || now);
      if (!FIX_TITLE.test(s.title || '') || isArchived(s) || age < ORPHAN_AFTER_MS) continue;
      const msgs = await j<BrainMessage[]>(oc(`/session/${s.id}/message`)).catch(() => null);
      if (!msgs || msgs.length) continue; // only a session with nothing at all in it
      const r = await oc(`/session/${s.id}/close`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'an empty fix session: its bug report never arrived' }),
      }).catch(() => null);
      if (r?.ok) closed.push(s.id);
    }
  } catch {
    /* the brain is busy: the next sweep */
  }
  return closed;
}
