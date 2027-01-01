/** Why a root's tile says something (GET <brain>/root → `why`, on the home root and on each of `roots`): it is slow
 *  (its machine is over its limit) or stale (it stopped answering). The brain writes the whole line; null: all is well,
 *  or an older brain. Pure; the brain's answer is untrusted text. */
export type RootWhy = {
  kind: 'slow' | 'stale';
  line: string;
  /** since when (ms since epoch; null: not said) */
  since: number | null;
};

export function readRootWhy(v: unknown): RootWhy | null {
  const o = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!o || (o.kind !== 'slow' && o.kind !== 'stale')) return null;
  const line = typeof o.line === 'string' ? o.line.trim().slice(0, 400) : '';
  if (!line) return null;
  const n = typeof o.since === 'number' && Number.isFinite(o.since) && o.since > 0 ? o.since : null;
  return { kind: o.kind, line, since: n && n < 1e12 ? n * 1000 : n };
}
