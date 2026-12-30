/**
 * What a user branch (a signed-in phone, tablet or browser that is not an admin) may do on each root.
 * An admin saves the rules on the trunk (trunk/src/v1/roles.rs); they come here signed, in the bridge's
 * trunk-state.json (`roles`), and this root's app holds them: the trunk only sees that a device is signed in.
 *
 *   no `roles` in the state      → no limit (no admin saved the page yet, or not behind a trunk)
 *   an admin branch              → no limit
 *   a rule that cannot be read   → everything off
 *
 * Pure (no app alias, no I/O): lib/branch-rules.test.mjs loads this very file. What a request asks for is
 * decided in lib/branch-limits.ts.
 */
import { resolveRoot } from './root-names';

export const VERBS = ['get', 'post', 'patch', 'delete'] as const;
export type Verb = (typeof VERBS)[number];
export type Cells = Record<Verb, boolean>;

export type Limits = {
  every: Cells;
  /** root id → its four cells, where they differ from `every` */
  roots: Record<string, Cells>;
  /** this root's trunk id */
  self: string;
  /** the trunk's directory: what a name means */
  known: Array<{ id: string; name?: string }>;
};

const OFF: Cells = { get: false, post: false, patch: false, delete: false };

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** four plain booleans, or everything off; a root that is not seen is not changed either */
function cellsOf(v: unknown): Cells {
  if (!object(v) || VERBS.some((k) => typeof v[k] !== 'boolean') || !v.get) return OFF;
  return { get: true, post: v.post === true, patch: v.patch === true, delete: v.delete === true };
}

/** The rules device `did` is held to, or null. `role`: its token's (up to 15 minutes old: the trunk's own
 *  list of user branches wins). null = a device known by its id alone (a phone notification). */
export function limitsFor(state: unknown, did: string, role: string | null): Limits | null {
  const s = object(state) ? state : {};
  if (s.roles === undefined || s.roles === null) return null;
  const roles = object(s.roles) ? s.roles : {};
  const users = Array.isArray(roles.users) ? roles.users : null;
  // by its id alone: a device the trunk does not list as a user is an admin, one with no id is not
  const admin = role === null ? !!did : role === 'admin';
  if (users && !users.includes(did) && admin) return null;
  const user = object(roles.user) ? roles.user : {};
  const dir = object(s.directory) && Array.isArray(s.directory.roots) ? s.directory.roots : [];
  return {
    every: cellsOf(user.every),
    roots: Object.fromEntries(
      Object.entries(object(user.roots) ? user.roots : {}).map(([id, c]) => [id, cellsOf(c)])
    ),
    self: object(s.root) && typeof s.root.id === 'string' ? s.root.id : '',
    known: dir
      .filter((r): r is { id: string; name?: string } => object(r) && typeof r.id === 'string')
      .map((r) => ({ id: r.id, name: typeof r.name === 'string' ? r.name : undefined })),
  };
}

/** The cells on `root` (an id or a name; empty = this one). A root the trunk does not list could be any of
 *  them under another name: only what every rule allows. */
export function cellsOn(l: Limits, root?: string | null): Cells {
  const id = root ? resolveRoot(root, l.known) : l.self;
  if (id && l.known.some((r) => r.id === id)) return l.roots[id] ?? l.every;
  if (!root) return id ? (l.roots[id] ?? l.every) : l.every;
  const all = [l.every, ...Object.values(l.roots)];
  return Object.fromEntries(VERBS.map((v) => [v, all.every((c) => c[v])])) as Cells;
}

export const may = (l: Limits | null, verb: Verb, root?: string | null): boolean =>
  !l || cellsOn(l, root)[verb];

/** every root is seen: pages and lists that cannot be split by root */
export const seesAll = (l: Limits | null): boolean =>
  !l || (l.every.get && Object.values(l.roots).every((c) => c.get));

export const rootName = (l: Limits, root?: string | null): string => {
  const id = root ? resolveRoot(root, l.known) : l.self;
  return l.known.find((r) => r.id === id)?.name || root || 'this root';
};

/** the plain line a refused call answers with */
export function refusal(l: Limits, verb: Verb, root?: string | null): string {
  // a root that is hidden is not named
  if (!may(l, 'get', root)) return 'This branch does not see that root (trunk permissions).';
  const deed = { get: 'see', post: 'add to', patch: 'change', delete: 'remove things on' }[verb];
  return `This branch may not ${deed} ${rootName(l, root)} (trunk permissions).`;
}

// ── what a call asks for ─────────────────────────────────────────────────────────────────────────

/** Which root a call is about:
 *    here     this root
 *    path     the root named in the address (/api/roots/<root>/…)
 *    query    ?root=, else this one
 *    session  the root of the session in the address
 *    slug     the root of ?slug=
 *    file     the root an artifact belongs to (?root=, ?name= or the address)
 *    route    named in the body, or a list of several roots: the route itself asks (lib/branch-limits.ts)
 *    own      the device's own things, or nothing of a root: no rule */
export type About =
  | 'here' | 'path' | 'query' | 'session' | 'slug' | 'file' | 'route' | 'own';

type Row = [methods: string, path: RegExp, about: About, verb?: Verb];

/** Read from the top, the first row that fits. A call no row names is refused to a limited branch
 *  (lib/branch-rules.test.mjs keeps every route of app/api in here). No verb: from the method
 *  (GET see, POST add, PUT/PATCH change, DELETE remove). */
export const CALLS: Row[] = [
  // the device itself: is the app up, its line, its notifications, its voice out, looks
  ['GET', /^\/api\/(build|ping|ice|push|skins|skins\/registry|voices|brain-dialect)$/, 'own'],
  ['GET', /^\/api\/(skin|mod)\/[^/]+\/.+$/, 'own'],
  ['POST DELETE', /^\/api\/push$/, 'own'],
  ['POST', /^\/api\/(diag|tts|tts\/stream)$/, 'own'],
  ['DELETE', /^\/api\/tts\/stream$/, 'own'],
  // answered 404 behind a trunk (lib/gate.ts TRUNK_API)
  ['GET POST DELETE', /^\/api\/pair(\/|$)/, 'own'],
  ['GET POST', /^\/api\/roots\/(join|invite)(\/|$)/, 'own'],

  // lists over several roots: each route leaves out what is not seen
  ['GET', /^\/api\/(session|session\/closed|tree|asks|search|roots|artifacts|mods|mods\/offers)$/, 'route', 'get'],

  // sessions
  ['POST', /^\/api\/session$/, 'route', 'post'],
  ['POST', /^\/api\/session\/[^/]+\/(messages|abort|switch-line)$/, 'session', 'post'],
  ['POST', /^\/api\/session\/[^/]+\/close$/, 'session', 'patch'],
  ['GET', /^\/api\/session\/[^/]+(\/(messages|context))?$/, 'session'],
  ['PATCH DELETE', /^\/api\/session\/[^/]+$/, 'session'],
  ['GET', /^\/api\/(run-events|notify)$/, 'slug'],
  ['PUT', /^\/api\/notify$/, 'own'],
  ['POST', /^\/api\/asks\/[^/]+$/, 'here', 'patch'],
  ['GET', /^\/api\/token$/, 'here'],
  ['POST', /^\/api\/(token|dispatch)$/, 'route', 'post'],

  // files
  ['GET', /^\/api\/artifact$/, 'here'],
  ['GET', /^\/api\/artifact\/[^/]+$/, 'file'],
  ['GET', /^\/api\/artifact-comments$/, 'file'],
  ['PUT', /^\/api\/artifact-comments$/, 'file', 'post'],
  ['GET', /^\/api\/file\/[^/]+$/, 'query'],
  ['POST PUT GET', /^\/api\/file\/upload(\/[^/]+)?$/, 'here', 'post'],

  // one root's own pages
  ['POST', /^\/api\/roots\/[^/]+\/remove$/, 'path', 'delete'],
  ['POST', /^\/api\/roots\/[^/]+\/(adopt|tokens)$/, 'path', 'patch'],
  ['GET PUT PATCH DELETE', /^\/api\/roots\/[^/]+\/.+$/, 'path'],

  // apps: a call acts on the root in its body
  ['POST', /^\/api\/mods\/[^/]+\/(call|ticket)$/, 'route', 'post'],
  ['PUT', /^\/api\/mods\/offers\/[^/]+$/, 'here'],
  ['DELETE', /^\/api\/mods\/ticket\/[^/]+$/, 'own'],

  // this root's settings and helpers
  ['POST', /^\/api\/skins\/install$/, 'here', 'patch'],
  ['DELETE', /^\/api\/defaults\/role\/[^/]+$/, 'here', 'patch'],
  ['GET POST', /^\/api\/(onboard|cc-live\/.+)$/, 'here'],
  ['GET', /^\/api\/(diag|usage|models|profiles|profiles\/[^/]+|harness\/claude\/sessions|defaults\/roles)$/, 'here'],
  ['GET PUT DELETE', /^\/api\/(agents|agents\/[^/]+|engines|engines\/[^/]+|provider|shared-prompt|defaults\/role\/[^/]+)$/, 'here'],
];

const BY_METHOD: Record<string, Verb> = {
  GET: 'get', HEAD: 'get', OPTIONS: 'get', POST: 'post', PUT: 'patch', PATCH: 'patch', DELETE: 'delete',
};

/** null = no row names it */
export function callOf(method: string, path: string): { about: About; verb: Verb } | null {
  const m = method.toUpperCase();
  const as = m === 'HEAD' || m === 'OPTIONS' ? 'GET' : m;
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const row = CALLS.find(([ms, re]) => ms.split(' ').includes(as) && re.test(p));
  return row ? { about: row[2], verb: row[3] ?? BY_METHOD[as] ?? 'delete' } : null;
}
