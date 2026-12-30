/** Harness rows (Settings v2): what can run a session on ONE root — the built-in `root` and the
 *  programs Claude Code · Antigravity · Copilot · Codex · opencode — read from `GET /api/roots/<root>/harness`
 *  (the brain's `GET /harness`). A root whose brain is too old for it answers 404: the page then
 *  builds the same rows from that root's settings `engines` (no sign-in knowledge: signed_in null).
 *  User-facing words: harness / harnesses, never "engine". */

/** self-contained (the node tests run this file bare): the names lib/agents.ts harnessLabel gives */
const LABEL: Record<string, string> = {
  root: 'root',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  copilot: 'Copilot',
  codex: 'Codex',
  opencode: 'opencode',
};
export const harnessLabel = (h?: string | null) => LABEL[h || 'root'] || String(h);

export type HarnessRow = {
  /** root | claude | antigravity | copilot | codex | opencode */
  name: string;
  label: string;
  installed: boolean;
  /** null = not knowable (macOS keychain, an older brain) */
  signed_in: boolean | null;
  /** "Claude account" · "Google account" · "ChatGPT account" · "GitHub account" · "its own keys" */
  account: string | null;
  /** how to sign in again, at that root's terminal: "claude → /login" · "codex login" */
  sign_in_hint: string | null;
  models: string[];
  default_model: string | null;
  /** the id the default really starts (`opus` → claude-opus-5-6); null = an older brain */
  runs?: string | null;
  /** this root may start sessions on it (its own list; root is always on) */
  may_use: boolean;
  /** roles whose sessions start on it here */
  roles: string[];
  /** opaque id of host + user: rows with the same value share one sign-in */
  host: string | null;
  /** root only: how many providers it has */
  providers: number | null;
};

/** programs, in the order the storyboard lists them (root first) */
export const PROGRAMS = ['claude', 'antigravity', 'copilot', 'codex', 'opencode'] as const;
export const HARNESS_ORDER = ['root', ...PROGRAMS] as const;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];

export function normalizeHarnessRow(raw: unknown): HarnessRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = str(o.name);
  if (!name) return null;
  const isRoot = name === 'root';
  return {
    name,
    label: str(o.label) || harnessLabel(name),
    installed: isRoot ? true : o.installed !== false,
    signed_in: typeof o.signed_in === 'boolean' ? o.signed_in : null,
    account: str(o.account),
    sign_in_hint: str(o.sign_in_hint),
    models: strs(o.models),
    default_model: str(o.default_model) ?? str(o.model),
    runs: str(o.runs),
    may_use: isRoot ? true : o.may_use !== false,
    roles: strs(o.roles),
    host: str(o.host),
    providers: typeof o.providers === 'number' ? o.providers : null,
  };
}

/** the brain's answer (an array, or {harnesses: [...]}) as rows in the storyboard's order */
export function normalizeHarnesses(raw: unknown): HarnessRow[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { harnesses?: unknown }).harnesses)
      ? (raw as { harnesses: unknown[] }).harnesses
      : [];
  const rows = list.map(normalizeHarnessRow).filter((r): r is HarnessRow => !!r);
  const at = (n: string) => {
    const i = (HARNESS_ORDER as readonly string[]).indexOf(n);
    return i < 0 ? HARNESS_ORDER.length : i;
  };
  return rows.sort((a, b) => at(a.name) - at(b.name));
}

/** an older root (no GET /harness): the rows its settings `engines` imply. Installed = it lists
 *  the engine; sign-in is not knowable there. */
export function harnessesFromEngines(
  engines: { name: string; label?: string; model?: string | null; models?: string[] }[] | undefined,
  roles: { name: string; harness?: string | null }[] | undefined
): HarnessRow[] {
  const rows: HarnessRow[] = [];
  for (const e of engines ?? []) {
    rows.push({
      name: e.name,
      label: e.label || harnessLabel(e.name),
      installed: true,
      signed_in: null,
      account: null,
      sign_in_hint: null,
      models: e.models ?? [],
      default_model: e.model ?? null,
      may_use: true,
      roles: (roles ?? []).filter((r) => (r.harness || 'root') === e.name).map((r) => r.name),
      host: null,
      providers: null,
    });
  }
  return normalizeHarnesses(rows);
}

/** the models the harness page offers as the default. Claude Code's list carries each model again
 *  per think level (`opus-think-high`) — those are a role's choice; here only the models, plus the
 *  current default whatever it is. */
export function defaultModelChoices(name: string, models: string[], cur: string | null): string[] {
  const list = models.filter((m) => m !== 'default');
  if (name !== 'claude') return list;
  const base = list.filter((m) => !/-think-[a-z]+$/.test(m));
  return cur && base.length > 0 && !base.includes(cur) ? [cur, ...base] : base;
}

/** the roles on this harness that name a model of their own: the default does not move them */
export function rolesWithOwnModel(
  name: string,
  roles: { name: string; harness?: string | null; model?: string | null }[] | undefined
): string[] {
  return (roles ?? [])
    .filter((r) => (r.harness || 'root') === name && r.model && r.model !== 'default')
    .map((r) => `${r.name} ${r.model}`);
}

/** "signed in · Claude account" / "not signed in · claude → /login" / "not here" */
export type HarnessState =
  | { kind: 'ok'; text: string }
  | { kind: 'out'; text: string }
  | { kind: 'absent'; text: string }
  | { kind: 'unknown'; text: string };

export function harnessState(h: HarnessRow): HarnessState {
  if (!h.installed) return { kind: 'absent', text: 'not here' };
  if (h.signed_in === true)
    return { kind: 'ok', text: `signed in${h.account ? ` · ${h.account}` : ''}` };
  if (h.signed_in === false)
    return { kind: 'out', text: `not signed in${h.sign_in_hint ? ` · ${h.sign_in_hint}` : ''}` };
  return { kind: 'unknown', text: 'sign-in not checked' };
}

/** why a role on harness `name` will not start on this root — null = it starts.
 *  Rows not known (an older brain, a failed read) never raise a warning. */
export function roleWarning(
  harness: string | null | undefined,
  rows: HarnessRow[] | null,
  _root?: string
): string | null {
  const h = harness || 'root';
  if (h === 'root' || !rows) return null;
  const row = rows.find((r) => r.name === h);
  if (!row) return null;
  const label = row.label || harnessLabel(h);
  if (!row.installed) return `will not start: ${label} is not on this host`;
  if (row.signed_in === false) return `will not start: ${label} is not signed in on this host`;
  if (!row.may_use) return `will not start: ${label} · may use is off`;
  return null;
}

/** the other roots a harness shares its sign-in with: same `host`, found in their own rows */
export function sharesSignIn(
  row: HarnessRow | undefined,
  others: { root: string; rows: HarnessRow[] }[]
): string[] {
  if (!row?.host) return [];
  return others
    .filter((o) =>
      o.rows.some((r) => r.name === row.name && r.installed && r.host && r.host === row.host)
    )
    .map((o) => o.root);
}

/** absent programs in one line: "Antigravity · Codex · opencode — not installed on this host" */
export function absentLine(rows: HarnessRow[]): string {
  const gone = rows.filter((r) => r.name !== 'root' && !r.installed).map((r) => r.label);
  return gone.length ? `${gone.join(' · ')} — not installed for this account` : '';
}
