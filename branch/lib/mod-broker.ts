/** The broker on the phone (APPS-BUILD, spec §11.4). An app page holds no address, token or cookie: it asks, and only the
 *  home brain judges (POST /api/mods/{id}/call). This end passes the calls on, opens bifrost's own sheet when one comes back
 *  denied, keeps the "allow once" tickets of this opening, and answers `ui.open` itself. No DOM here: the page's own window,
 *  the sheet and the network are handed in (lib/mod-broker.test.mjs drives it with none of them). */

export type BrainAnswer = { ok: boolean; data?: unknown; error?: string; perm?: string };
export type Answer = 'once' | 'always' | 'no';
export type BrokerDeps = {
  app: { id: string; wants: string[]; sites: string[] };
  root: string;
  call: (b: { root: string; call: string; args: unknown; ticket?: string }) => Promise<BrainAnswer>;
  /** "allow once": a ticket for this permission, or null */
  ticket: (perm: string) => Promise<string | null>;
  endTicket: (ticket: string) => void;
  /** "always": write the grant */
  grant: (perm: string) => Promise<boolean>;
  /** bifrost's first-use sheet */
  ask: (perm: string) => Promise<Answer>;
  /** was this permission granted before and since removed? Then no sheet: bifrost's bar offers it (D8B) */
  removed: (perm: string) => boolean;
  onRemoved: (perm: string) => void;
  onReady: () => void;
  /** open a session the app was given */
  open: (root: string, id: string, title: string) => void;
  /** open a release note the app was given */
  openNote: (name: string) => void;
  send: (msg: Record<string, unknown>) => void;
  now?: () => number;
};

export const CALLS_PER_SECOND = 20;
export const MAX_ANSWER = 1 << 20;

const SITE = 'net.read:';
/** a file of the artifacts folder, never a path */
const NOTE = /^[A-Za-z0-9][\w.-]*\.(html|md)$/;
const PERM_OF: Record<string, (a: Record<string, unknown>) => string | null> = {
  'sessions.list': () => 'sessions.read',
  'roots.sessions': () => 'sessions.read.all',
  'usage.get': () => 'usage.read',
  'releases.get': () => 'releases.read',
  'releases.choose': () => 'releases.choose',
  'releases.run': () => 'releases.choose',
  'net.get': (a) => (typeof a.site === 'string' ? SITE + a.site : null),
};

export function createBroker(d: BrokerDeps) {
  const now = d.now ?? Date.now;
  const named = new Set([...d.app.wants, ...d.app.sites.map((s) => SITE + s)]);
  const sessionsApp = d.app.wants.some((w) => w === 'sessions.read' || w === 'sessions.read.all');
  const tickets = new Map<string, string>();
  const refused = new Set<string>();
  const asking = new Map<string, Promise<boolean>>();
  /** how often each permission was newly allowed: a denial judged before the last yes is only tried again */
  const allowed = new Map<string, number>();
  const yes = (perm: string) => allowed.set(perm, (allowed.get(perm) ?? 0) + 1);
  /** the sessions this opening was given: `root\u0000id` → title */
  const known = new Map<string, string>();
  /** the release notes this opening was given, by file name */
  const notes = new Set<string>();
  let recent: number[] = [];
  let gone = false;

  const reply = (re: number | string, a: BrainAnswer) => {
    if (gone) return;
    if (!a.ok) return d.send({ ygg: 'mod/1', re, ok: false, error: a.error || 'offline' });
    if (a.data !== undefined && JSON.stringify(a.data).length > MAX_ANSWER)
      return d.send({ ygg: 'mod/1', re, ok: false, error: 'limit' });
    d.send({ ygg: 'mod/1', re, ok: true, data: a.data ?? null });
  };

  const note = (call: string, data: unknown) => {
    const add = (root: string, rows: unknown) => {
      if (!Array.isArray(rows)) return;
      for (const s of rows as Array<{ id?: unknown; title?: unknown }>)
        if (s && typeof s.id === 'string') known.set(`${root}\u0000${s.id}`, typeof s.title === 'string' ? s.title : '');
    };
    if (call === 'releases.get') {
      const plan = data as { items?: unknown; shipped?: unknown } | null;
      for (const rows of [plan?.items, plan?.shipped])
        if (Array.isArray(rows))
          for (const x of rows as Array<{ note?: unknown }>) if (typeof x?.note === 'string' && NOTE.test(x.note)) notes.add(x.note);
    }
    if (call === 'sessions.list') add(d.root, data);
    if (call === 'roots.sessions' && Array.isArray(data))
      for (const r of data as Array<{ root?: unknown; sessions?: unknown }>)
        if (r && typeof r.root === 'string') add(r.root, r.sessions);
  };

  const run = async (call: string, args: Record<string, unknown>): Promise<BrainAnswer> => {
    const perm = PERM_OF[call]?.(args) ?? null;
    const ticket = perm ? tickets.get(perm) : undefined;
    try {
      return await d.call({ root: d.root, call, args, ...(ticket ? { ticket } : {}) });
    } catch {
      return { ok: false, error: 'offline' };
    }
  };

  /** the owner's answer for `perm`, one sheet however many calls wait; true = try the call again */
  const decide = (perm: string): Promise<boolean> => {
    let p = asking.get(perm);
    if (p) return p;
    p = (async () => {
      const a = await d.ask(perm);
      if (gone) return false;
      if (a === 'once') {
        const t = await d.ticket(perm).catch(() => null);
        if (!t) return false;
        if (gone) {
          d.endTicket(t);
          return false;
        }
        tickets.set(perm, t);
        yes(perm);
        return true;
      }
      if (a === 'always') {
        const ok = await d.grant(perm).catch(() => false);
        if (ok) yes(perm);
        return ok;
      }
      refused.add(perm);
      return false;
    })().finally(() => asking.delete(perm));
    asking.set(perm, p);
    return p;
  };

  const answer = async (re: number | string, call: string, args: Record<string, unknown>) => {
    const need = PERM_OF[call]?.(args) ?? null;
    const before = need ? (allowed.get(need) ?? 0) : 0;
    let a = await run(call, args);
    if (!a.ok && a.error === 'denied' && a.perm && named.has(a.perm) && !gone) {
      const perm = a.perm;
      if ((allowed.get(perm) ?? 0) > before) a = await run(call, args);
      else {
        // a ticket that no longer counts (an hour passed) is dropped
        tickets.delete(perm);
        if (!refused.has(perm)) {
          if (!asking.has(perm) && d.removed(perm)) d.onRemoved(perm);
          else if (await decide(perm)) a = await run(call, args);
        }
      }
    }
    if (a.ok) note(call, a.data);
    reply(re, a);
  };

  return {
    handle(m: unknown) {
      if (gone || !m || typeof m !== 'object') return;
      const x = m as Record<string, unknown>;
      if (x.ygg !== 'mod/1') return;
      if (x.kind === 'ready') return d.onReady();
      const { id, call } = x;
      if ((typeof id !== 'number' && typeof id !== 'string') || typeof call !== 'string') return;
      const t = now();
      recent = recent.filter((at) => t - at < 1000);
      if (recent.length >= CALLS_PER_SECOND) return reply(id, { ok: false, error: 'limit' });
      recent.push(t);
      const args = x.args && typeof x.args === 'object' && !Array.isArray(x.args) ? (x.args as Record<string, unknown>) : {};
      if (call === 'ui.open') {
        if (!sessionsApp) return reply(id, { ok: false, error: 'denied' });
        const key = `${String(args.root)}\u0000${String(args.id)}`;
        const title = known.get(key);
        if (title === undefined) return reply(id, { ok: false, error: 'bad_args' });
        reply(id, { ok: true });
        return d.open(String(args.root), String(args.id), title);
      }
      if (call === 'ui.note') {
        const name = String(args.name);
        if (!notes.has(name)) return reply(id, { ok: false, error: named.has('releases.read') ? 'bad_args' : 'denied' });
        reply(id, { ok: true });
        return d.openNote(name);
      }
      void answer(id, call, args);
    },
    /** the owner tapped "allow again" (D8B): the same sheet, whatever was answered before; true = allowed */
    again(perm: string): Promise<boolean> {
      if (gone || !named.has(perm)) return Promise.resolve(false);
      refused.delete(perm);
      return decide(perm);
    },
    /** the page closed: the tickets end with it */
    dispose() {
      gone = true;
      for (const t of tickets.values()) d.endTicket(t);
      tickets.clear();
    },
  };
}
