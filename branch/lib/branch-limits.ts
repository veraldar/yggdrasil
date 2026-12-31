/**
 * The trunk's permissions, held at this root's door (lib/branch-rules.ts has the rules and the list of calls).
 *
 *   limitsOf(req)              the rules this request's branch is held to; null = none (an admin, the box's
 *                              console, no trunk, nothing saved yet)
 *   branchGate(req, claims)    run by lib/gate.ts in front of every /api call: null = go on, else the 403
 *   mayNot(req, verb, root)    the same question from a route, for a root named in the body
 *   seen(req, rows, …)         a list without what the branch does not see
 */
import { NextResponse } from 'next/server';
import { here } from '@/lib/artifact-owners';
import { type Limits, type Verb, callOf, limitsFor, may, refusal, seesAll } from '@/lib/branch-rules';
import { regionOfReq } from '@/lib/region';
import { type SessionRoots, rootsOfSession, sessionRoots } from '@/lib/session-roots';
import { type Claims, checkTrunkAccess, trunkState } from '@/lib/trunk-auth';

const cookie = (req: Request) =>
  /(?:^|;\s*)bifrost_device=([^;]*)/.exec(req.headers.get('cookie') || '')?.[1] ?? '';

export function limitsOf(req: Request): Limits | null {
  if (process.env.BIFROST_AUTH !== 'trunk') return null;
  // the same credential, read the same way, as the gate in front of this route
  const raw = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || cookie(req);
  const v = checkTrunkAccess(raw, regionOfReq(req));
  // no signed-in device: the box's own console or the admin token, the only others the gate lets in
  return v.ok ? limitsFor(trunkState(), v.claims.did, v.claims.role) : null;
}

export const refused = (l: Limits, verb: Verb, root?: string | null) =>
  NextResponse.json(
    { error: refusal(l, verb, root), why: 'role', verb },
    { status: 403, headers: { 'Cache-Control': 'no-store' } }
  );

export function mayNot(req: Request, verb: Verb, root?: string | null): NextResponse | null {
  const l = limitsOf(req);
  return !l || may(l, verb, root) ? null : refused(l, verb, root);
}

/** work one root placed on another is hidden with either of the two */
const sessionSeen = (l: Limits, s: SessionRoots) => may(l, 'get', s.root) && (!s.by || may(l, 'get', s.by));

async function sessionRefusal(l: Limits, verb: Verb, name: string): Promise<NextResponse | null> {
  const s = await rootsOfSession(name);
  // no such session: a new one here (a voice room), or the route's own "gone"
  if (!s) return may(l, verb) ? null : refused(l, verb);
  if (!sessionSeen(l, s)) return refused(l, 'get', may(l, 'get', s.root) ? s.by : s.root);
  return may(l, verb, s.root) ? null : refused(l, verb, s.root);
}

/** the same as `mayNot`, for the session a body names */
export async function mayNotSession(req: Request, verb: Verb, name: string): Promise<NextResponse | null> {
  const l = limitsOf(req);
  return l ? sessionRefusal(l, verb, name) : null;
}

/** may device `did` read of this session in a notification? Known by its id alone; '' = not known, held to
 *  the rules of a user branch */
export async function deviceSees(did: string, session: string): Promise<boolean> {
  if (process.env.BIFROST_AUTH !== 'trunk') return true;
  const l = limitsFor(trunkState(), did, null);
  if (!l || seesAll(l)) return true;
  return (await sessionRefusal(l, 'get', session).catch(() => refused(l, 'get'))) === null;
}

/** the rows of sessions on roots this branch sees; `idsOf` names every session a row speaks of */
export async function seenSessions<T>(req: Request, rows: T[], idsOf: (row: T) => Array<string | null | undefined>): Promise<T[]> {
  const l = limitsOf(req);
  if (!l || seesAll(l)) return rows;
  const roots = await sessionRoots();
  return rows.filter((row) =>
    idsOf(row).every((id) => {
      if (!id) return true;
      const s = roots.get(id);
      return !!s && sessionSeen(l, s);
    })
  );
}

export const seen = <T>(req: Request, rows: T[], rootOf: (row: T) => string | null | undefined): T[] => {
  const l = limitsOf(req);
  return l ? rows.filter((r) => may(l, 'get', rootOf(r))) : rows;
};

const segment = (s: string | undefined) => {
  try {
    return decodeURIComponent(s ?? '');
  } catch {
    return '';
  }
};

/** the root whose file `name` is: this one's, or the one it is a copy of */
async function rootOfFile(name: string): Promise<string | null> {
  const h = await here();
  return h && Object.hasOwn(h.copies, name) ? h.copies[name] : null;
}

/** null = go on */
export async function branchGate(req: Request, claims: Claims): Promise<NextResponse | null> {
  const l = limitsFor(trunkState(), claims.did, claims.role);
  if (!l) return null;
  const { pathname, searchParams: q } = new URL(req.url);
  const call = callOf(req.method, pathname);
  if (!call) return refused(l, 'patch');
  const { about, verb } = call;
  const part = pathname.split('/');
  const on = (root?: string | null) => (may(l, verb, root) ? null : refused(l, verb, root));
  try {
    switch (about) {
      case 'own':
      case 'route':
        return null;
      case 'here':
        return on();
      case 'path':
        return on(segment(part[3]));
      case 'query':
        return on(q.get('root'));
      case 'file': {
        const root = q.get('root');
        const name = pathname === '/api/artifact-comments' ? q.get('name') : segment(part[3]);
        return on(root || (await rootOfFile(name || '')));
      }
      case 'slug':
        return await sessionRefusal(l, verb, q.get('slug') || '');
      case 'session': {
        // a page pins the session it opened, and the pin wins over the name (lib/oc resolveId): both are asked
        const pin = req.headers.get('x-session-pin');
        const no = pin ? await sessionRefusal(l, verb, pin) : null;
        return no ?? (await sessionRefusal(l, verb, segment(part[3])));
      }
    }
  } catch {
    // whose it is cannot be told while the brain is away: only what holds on every root
    return on('?');
  }
}

/** /layer draws every root on one page: only for a branch that sees them all */
export const layerShut = (claims: Claims): boolean =>
  !seesAll(limitsFor(trunkState(), claims.did, claims.role));
