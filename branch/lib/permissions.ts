/** Permissions between roots + incognito, as the app reads them (the brain owns and enforces the
 *  rule: GET|PATCH /permissions, /root/<name>/permissions). Pure: the words, the parsing and what a
 *  change sends. A root's rules say what OTHER roots may do on it; the phone (the owner) may do
 *  everything except delete artifacts, which is off until turned on per root.
 *  An answer this file cannot read is never guessed at: it is an error on the screen. */

export const VERBS = ['get', 'post', 'patch', 'delete'] as const;
export type Verb = (typeof VERBS)[number];
export const KINDS = ['artifacts', 'sessions'] as const;
export type Kind = (typeof KINDS)[number];
export type Scope = 'none' | 'own' | 'all' | 'yes';
export type Cells = Record<Kind, Record<Verb, Scope>>;

export const PRESETS = ['closed', 'look', 'own', 'open'] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_WORD: Record<Preset, string> = {
  closed: 'closed',
  look: 'look only',
  own: 'its own',
  open: 'open',
};
/** what each verb is in everyday words, under its name in the table */
export const VERB_WORD: Record<Verb, string> = {
  get: 'look',
  post: 'add',
  patch: 'change',
  delete: 'delete',
};

/** the choices of one cell (artifacts · POST is only none or yes) */
export const choices = (kind: Kind, verb: Verb): Scope[] =>
  kind === 'artifacts' && verb === 'post' ? ['none', 'yes'] : ['none', 'own', 'all'];

export type Rule = { preset: Preset | null; cells: Cells };
export type PairRule = Rule & {
  id: string;
  label: string;
  home: boolean;
  /** set apart from "every other root" (on the home root: from its own default) */
  set: boolean;
  /** "artifacts.delete", …: the cells that differ */
  changed: string[];
};
export type Permissions = {
  root: string;
  label: string;
  home: boolean;
  state: 'ok' | 'unreadable';
  incognito: boolean;
  phone: { delete_artifacts: boolean };
  every: Rule;
  roots: PairRule[];
};

export type PermsAnswer =
  /** the root answered; `off`: it is off and this is the last known (read-only) */
  | { kind: 'ok'; p: Permissions; off: { seen: number } | null }
  /** off, and nothing of its rules was ever read here */
  | { kind: 'off'; seen: number }
  /** its brain is older than permissions */
  | { kind: 'unsupported' }
  | { kind: 'error'; why: string };

/** one change (PATCH): only what it names changes; `null` for a pair = back to the default */
export type RuleChange = {
  preset?: Preset;
  cells?: Partial<Record<Kind, Partial<Record<Verb, Scope>>>>;
};
export type PermsChange = {
  incognito?: boolean;
  phone?: { delete_artifacts: boolean };
  every?: RuleChange;
  roots?: Record<string, RuleChange | null>;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function cellsOf(v: unknown): Cells | null {
  const o = obj(v);
  if (!o) return null;
  const out = {} as Cells;
  for (const k of KINDS) {
    const row = obj(o[k]);
    if (!row) return null;
    out[k] = {} as Record<Verb, Scope>;
    for (const verb of VERBS) {
      const x = row[verb];
      if (!choices(k, verb).includes(x as Scope)) return null;
      out[k][verb] = x as Scope;
    }
  }
  return out;
}

function ruleOf(v: unknown): Rule | null {
  const o = obj(v);
  const cells = cellsOf(o?.cells);
  if (!o || !cells) return null;
  const preset = (PRESETS as readonly string[]).includes(str(o.preset))
    ? (o.preset as Preset)
    : null;
  return { preset, cells };
}

function permissionsOf(o: Obj): Permissions | null {
  const every = ruleOf(o.every);
  const root = str(o.root);
  if (!every || !root || !Array.isArray(o.roots)) return null;
  if (o.state !== 'ok' && o.state !== 'unreadable') return null;
  if (typeof o.incognito !== 'boolean') return null;
  const roots: PairRule[] = [];
  for (const x of o.roots) {
    const r = obj(x);
    const rule = ruleOf(r);
    const id = str(r?.id);
    if (!r || !rule || !id) return null;
    roots.push({
      ...rule,
      id,
      label: str(r.label) || id,
      home: r.home === true,
      set: r.set === true,
      changed: Array.isArray(r.changed) ? r.changed.map(str).filter(Boolean) : [],
    });
  }
  return {
    root,
    label: str(o.label) || root,
    home: o.home === true,
    state: o.state,
    incognito: o.incognito,
    phone: { delete_artifacts: obj(o.phone)?.delete_artifacts === true },
    every,
    roots,
  };
}

/** what GET /api/roots/<root>/permissions answered */
export function readAnswer(status: number, body: unknown): PermsAnswer {
  const o = obj(body) ?? {};
  if (o.unsupported === true) return { kind: 'unsupported' };
  const offline = o.offline === true;
  const seen = typeof o.seen_ms === 'number' && o.seen_ms > 0 ? o.seen_ms : 0;
  if (status >= 200 && status < 300) {
    const p = permissionsOf(o);
    if (p) return { kind: 'ok', p, off: offline ? { seen } : null };
    if (offline) return { kind: 'off', seen };
    return { kind: 'error', why: 'its answer cannot be read' };
  }
  if (offline) return { kind: 'off', seen };
  return { kind: 'error', why: str(o.error) || `no answer (${status})` };
}

/** the change, as a test or a fake brain applies it: true when `p` already holds what `c` asked */
export function holds(p: Permissions, c: PermsChange): boolean {
  const cellsHold = (rule: Rule, r: RuleChange) =>
    (r.preset === undefined || rule.preset === r.preset) &&
    KINDS.every((k) =>
      VERBS.every((v) => r.cells?.[k]?.[v] === undefined || rule.cells[k][v] === r.cells[k]![v])
    );
  if (c.incognito !== undefined && p.incognito !== c.incognito) return false;
  if (c.phone && p.phone.delete_artifacts !== c.phone.delete_artifacts) return false;
  if (c.every && !cellsHold(p.every, c.every)) return false;
  for (const [id, r] of Object.entries(c.roots ?? {})) {
    const row = p.roots.find((x) => x.id === id);
    if (!row) return false;
    if (r === null ? row.set : !cellsHold(row, r)) return false;
  }
  return true;
}

/** the rule in force, in the settings row's few words */
export function ruleWord(a: PermsAnswer | null): string {
  if (!a) return '…';
  if (a.kind === 'unsupported') return 'needs an update';
  if (a.kind === 'off') return 'off';
  if (a.kind === 'error') return 'no answer';
  const { p } = a;
  const word =
    p.state === 'unreadable'
      ? 'unreadable · closed'
      : p.incognito
        ? 'incognito'
        : p.every.preset
          ? PRESET_WORD[p.every.preset]
          : 'custom';
  return a.off ? `${word} · off` : word;
}

/** a pair's row in "one by one": "as above", or what is set for it */
export function pairWord(row: PairRule): string {
  // the home root starts wider than the others, so it always says what it has
  if (!row.set && !row.home) return 'as above';
  const word = row.preset ? PRESET_WORD[row.preset] : 'custom';
  return row.home && row.cells.artifacts.delete === 'none'
    ? `${word} · deletes no artifacts`
    : word;
}

/** the home root's default for itself on another root: open, artifacts never deleted */
export const HOME_DEFAULT: Cells = {
  artifacts: { get: 'all', post: 'yes', patch: 'all', delete: 'none' },
  sessions: { get: 'all', post: 'all', patch: 'all', delete: 'all' },
};

/** the line under an open cell: what the chosen value lets `who` do on `root` */
export function cellMeans(kind: Kind, value: Scope, verb: Verb, who: string, root: string): string {
  const things = kind === 'artifacts' ? 'files' : 'sessions';
  // "look" takes "at" in a sentence; adding is not something done to what is already there
  const does = verb === 'get' ? 'look at' : VERB_WORD[verb];
  if (value === 'none') {
    if (verb !== 'post') return `none: ${who} cannot ${does} any of ${root}’s ${things}.`;
    return kind === 'artifacts'
      ? `none: ${who} cannot add files to ${root}.`
      : `none: ${who} cannot start work on ${root}, or write to any session there.`;
  }
  if (value === 'yes') return `yes: ${who} can add new files to ${root}.`;
  if (verb === 'post')
    return value === 'own'
      ? `own: ${who} can start work on ${root}, and write to what it started.`
      : `all: ${who} can write to any session on ${root}.`;
  if (value === 'own')
    return verb === 'get'
      ? `own: ${who} can look only at what it made on ${root}.`
      : `own: ${who} can ${does} only what it made on ${root}.`;
  const many = `any of ${root}’s ${things}`;
  return verb === 'delete'
    ? `all: ${who} could delete ${many}, for good.`
    : `all: ${who} can ${does} ${many}.`;
}

/** what other roots may do with ONE file `root` made (so "own" of theirs never applies to it) */
export function othersMay(p: Permissions): string {
  if (p.incognito) return 'Other roots: nothing. It is incognito.';
  if (p.state === 'unreadable') return 'Other roots: nothing.';
  const may = (c: Cells) =>
    [
      c.artifacts.get === 'all' ? 'look' : '',
      c.artifacts.patch === 'all' ? 'change' : '',
      c.artifacts.delete === 'all' ? 'delete' : '',
    ]
      .filter(Boolean)
      .join(', ') || 'nothing';
  const all = may(p.every.cells);
  const apart = p.roots.some((r) => r.set && may(r.cells) !== all);
  return `Other roots: ${all}.${apart ? ' Some are set apart.' : ''}`;
}

/** "2 h ago" for a root that is off */
export function seenAgo(seen: number, now = Date.now()): string {
  if (!seen) return '';
  const s = Math.max(0, (now - seen) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** what became of a write. `off`: the root was off and nothing was sent to it, so nothing changed.
 *  `unknown`: it may have reached the root and the answer is lost — never said as "nothing changed".
 *  `refused`: something said no. `done`: a 2xx. */
export type WriteOutcome = 'done' | 'off' | 'unknown' | 'refused';

/** `status` null = no answer at all (the request failed, or took too long) */
export function writeOutcome(status: number | null, body: unknown): WriteOutcome {
  if (status === null) return 'unknown';
  const o = obj(body) ?? {};
  if (o.unknown === true) return 'unknown';
  // only this says for certain that nothing was sent
  if (status === 503 && o.offline === true) return 'off';
  if (status === 502 || status === 504) return 'unknown';
  return status >= 200 && status < 300 ? 'done' : 'refused';
}

/** why a save did not happen, or that nobody can say, in the sentence on the screen. `now`: the
 *  answer read back after the failure (null: that read failed too) */
export function saveFailed(
  root: string,
  change: PermsChange,
  why: string,
  now: PermsAnswer | null,
  outcome: Exclude<WriteOutcome, 'done'> = 'refused'
): string {
  const incognito = change.incognito;
  if (outcome === 'off') return `${root} is off — nothing was saved.`;
  const live = now?.kind === 'ok' && !now.off ? now.p : null;
  if (outcome === 'unknown') {
    // the root's last known copy says nothing about a change that may just have landed
    const cannot = `${root} did not answer — cannot tell if it was saved.`;
    if (incognito === undefined || !live) return cannot;
    return live.incognito
      ? `${cannot} Read just now: it is incognito.`
      : `${cannot} Read just now: it is NOT incognito, other roots can still see it.`;
  }
  if (!now || now.kind === 'error') {
    return incognito === undefined
      ? `${root} did not answer — cannot tell if it was saved.`
      : `${root} did not answer — cannot tell if it is incognito.`;
  }
  if (!live) return `${root} is off — nothing was saved.`;
  if (incognito !== undefined) {
    return live.incognito
      ? `Not saved: ${root} is still incognito. ${why}`.trim()
      : `Not saved: ${root} is NOT incognito, other roots can still see it. ${why}`.trim();
  }
  return `${root} did not save it. ${why}`.trim();
}
