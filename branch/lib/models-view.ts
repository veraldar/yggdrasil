/** The words of /roots/[root]/models: what `GET /api/roots/<root>/models` says (root/src/models.rs), as lines to read.
 *  Self-contained: the node test runs this file bare. */

export type Model = {
  id: string;
  alias?: string | null;
  /** null: this server does not say */
  loaded: boolean | null;
  loading?: boolean;
  /** this root's own sessions run on it */
  used?: boolean;
  size?: number | null;
  type?: string | null;
  context?: number | null;
  last_used?: number | null;
  /** seconds a load takes, worked out from the server's measured loads */
  load_s?: number | null;
  /** now: beside what is loaded · room: once others have left · no: larger than the limit */
  fits?: 'now' | 'room' | 'no' | null;
};

export type ModelServer = {
  kind: 'omlx' | 'ollama' | 'list' | 'hosted' | null;
  host: string;
  place: 'local' | 'lan' | 'remote';
  names: string[];
  default?: boolean;
  error?: string | null;
  models: Model[];
  memory?: { used?: number | null; max?: number | null } | null;
  speed?: {
    read_tps?: number | null;
    write_tps?: number | null;
    requests?: number | null;
    since_s?: number | null;
    loads?: number | null;
  } | null;
  busy?: { active?: number | null; waiting?: number | null } | null;
};

export function normalizeServers(raw: unknown): ModelServer[] {
  const list = (raw as { servers?: unknown } | null)?.servers;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({
      ...(s as unknown as ModelServer),
      host: typeof s.host === 'string' ? s.host : '',
      names: Array.isArray(s.names) ? s.names.filter((n): n is string => typeof n === 'string') : [],
      models: Array.isArray(s.models) ? (s.models as Model[]).filter((m) => m && typeof m.id === 'string') : [],
    }));
}

/** How long the coordinator's model may think before it answers (root/src/think.rs): a setting of its own, whatever the
 *  model is. `settable` false: that model's server takes no level. */
export type Thinking = {
  level: string;
  settable: boolean;
  levels: { id: string; tokens?: number | null }[];
};

/** null: this root's brain is older than the setting */
export function normalizeThinking(raw: unknown): Thinking | null {
  const t = (raw as { thinking?: Partial<Thinking> } | null)?.thinking;
  if (!t || typeof t.level !== 'string' || !Array.isArray(t.levels)) return null;
  const levels = t.levels.filter((l) => l && typeof l.id === 'string');
  return { level: t.level, settable: t.settable === true, levels };
}

const THINK_WORD: Record<string, string> = { off: 'off', low: 'short', medium: 'medium', high: 'long', auto: 'auto' };
export const thinkWord = (id: string) => THINK_WORD[id] ?? id;

/** the order on the page: the shortest first, `auto` (a first look, then medium) last */
export const thinkOrder = (levels: Thinking['levels']) => [...levels.filter((l) => l.id !== 'auto').reverse(), ...levels.filter((l) => l.id === 'auto')];

/** what the chosen level does, in one line */
export function thinkNote(t: Thinking): string {
  if (!t.settable) return 'the server of its model takes no thinking level: it thinks as long as it wants';
  if (t.level === 'off') return 'it answers at once: the fastest, and its answers are worse';
  if (t.level === 'auto') return 'medium, after a quick first look at each message: answer it, hand it over, or, when it is not clear what you mean, ask and start nothing';
  const n = t.levels.find((l) => l.id === t.level)?.tokens;
  return n ? `it thinks for up to ${n.toLocaleString('en-US')} tokens, then it answers` : 'no limit: it can think for minutes before it answers';
}

/** 21474836480 → "20 GB", 1610612736 → "1.5 GB" */
export function gb(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const n = bytes / 2 ** 30;
  if (n < 0.1) return `${Math.max(1, Math.round(bytes / 2 ** 20))} MB`;
  return `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;
}

/** "34 of 55 GB in use": what is in memory, of what the server allows now */
export function memoryLine(m: ModelServer['memory']): string {
  const { used, max } = m ?? {};
  if (used == null || (!used && !max)) return '';
  const u = gb(used) || '0 GB';
  if (!max) return `${u} in use`;
  return `${u.replace(/ GB$/, '')} of ${gb(max)} in use`;
}

const secs = (s: number) =>
  s < 1 ? 'under 1 s' : s < 90 ? `about ${Math.round(s)} s` : `about ${Math.round(s / 60)} min`;

function span(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 172_800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} days`;
}

/** where the server runs, seen from this root */
export function placeLine(s: ModelServer, root: string): string {
  if (s.place === 'local') return `on ${root} itself`;
  return s.place === 'lan' ? 'another computer on this network' : 'a service on the internet';
}

/** the name a request uses, first */
export const modelName = (m: Model) => m.alias || m.id;

export type Split = { loaded: Model[]; could: Model[]; rest: Model[] };
/** in memory now · could be loaded · nobody says (a hosted model, a server that only lists names) */
export function split(s: ModelServer): Split {
  return {
    loaded: s.models.filter((m) => m.loaded === true || m.loading),
    could: s.models.filter((m) => m.loaded === false && !m.loading),
    rest: s.models.filter((m) => m.loaded == null && !m.loading),
  };
}

/** the line under a model's name */
export function modelLine(m: Model): string {
  const n = Math.round((m.context ?? 0) / 1024);
  const k = n >= 1024 ? `${Math.round(n / 102.4) / 10}M context` : n ? `${n}k context` : '';
  const load = m.load_s != null && m.fits !== 'no' ? `loads in ${secs(m.load_s)}` : '';
  return [m.type, gb(m.size), k, m.loading ? 'loading now' : load].filter(Boolean).join(' · ');
}

export function fitsWord(m: Model): string {
  if (m.fits === 'now') return 'fits now';
  if (m.fits === 'room') return 'needs room';
  return m.fits === 'no' ? 'too large' : '';
}

/** [label, value] rows: memory, speed, load, now */
export function perfRows(s: ModelServer): [string, string][] {
  const out: [string, string][] = [];
  const { used, max } = s.memory ?? {};
  if (used != null && (used > 0 || max)) out.push(['memory', max ? `${gb(used) || '0 GB'} of ${gb(max)}` : gb(used)]);
  const sp = s.speed ?? {};
  if (sp.write_tps) out.push(['writes', `${Math.round(sp.write_tps)} tokens/s`]);
  if (sp.read_tps) out.push(['reads', `${Math.round(sp.read_tps)} tokens/s`]);
  if (s.busy?.active != null) {
    const w = s.busy.waiting ? ` · ${s.busy.waiting} waiting` : '';
    out.push(['now', s.busy.active || w ? `${s.busy.active} running${w}` : 'idle']);
  }
  return out;
}

/** what the averages stand for; '' when the server gives none */
export function perfNote(s: ModelServer): string {
  const sp = s.speed;
  if (!sp || (!sp.write_tps && !sp.read_tps && !sp.loads)) return '';
  const since = sp.since_s ? ` in the last ${span(sp.since_s)}` : '';
  const loads = sp.loads ? `; load times are worked out from ${sp.loads} measured load${sp.loads === 1 ? '' : 's'}` : '; no load measured yet';
  return `speed is the average of all its models${since}${sp.requests ? ` (${sp.requests} calls)` : ''}${loads}`;
}
