/** "My defaults" (Settings v2): the roles and prompts kept at home and copied to every root —
 *  `GET /api/defaults/roles` → {roles: {<role>: {harness, model, variant, fallback, prompt}}, seeded_from}.
 *  A role on a root says `default` when its value equals my default, `set here` when that root
 *  changed it. Pure helpers (no React) so the node tests run them. */

export type RoleDefault = {
  harness?: string | null;
  model?: string | null;
  variant?: string | null;
  /** ["agy/gemini-4-neon-medium"] or "none" */
  fallback?: string[] | string | null;
  prompt?: string | null;
};

export type DefaultsResp = { roles: Record<string, RoleDefault>; seeded_from?: string };

/** the fields a block of the editor / a row of the list compares */
export const DEFAULT_FIELDS = ['harness', 'model', 'variant', 'fallback', 'prompt'] as const;
export type DefaultField = (typeof DEFAULT_FIELDS)[number];

export function normalizeDefaults(raw: unknown): DefaultsResp | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = (raw as { roles?: unknown }).roles;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const roles: Record<string, RoleDefault> = {};
  for (const [k, v] of Object.entries(r as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) roles[k] = v as RoleDefault;
  }
  const seeded = (raw as { seeded_from?: unknown }).seeded_from;
  return { roles, ...(typeof seeded === 'string' ? { seeded_from: seeded } : {}) };
}

const ENGINE_ALIAS: Record<string, string> = {
  agy: 'antigravity',
  'claude-code': 'claude',
  'claude code': 'claude',
};
const engineKey = (s: string) => {
  const t = s.trim().toLowerCase();
  return ENGINE_ALIAS[t] || t;
};

/** one chain in a comparable form: steps as "engine/model", "none" for never-falls-back, "" for automatic */
export function chainKey(raw: unknown): string {
  if (raw === 'none' || raw === 'off') return 'none';
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  for (const it of items) {
    let eng = '';
    let model = '';
    if (typeof it === 'string') {
      const i = it.indexOf('/');
      eng = engineKey(i < 0 ? it : it.slice(0, i));
      model = i < 0 ? '' : it.slice(i + 1).trim();
    } else if (it && typeof it === 'object') {
      const o = it as { engine?: unknown; harness?: unknown; model?: unknown };
      eng = engineKey(String(o.engine ?? o.harness ?? ''));
      model = typeof o.model === 'string' ? o.model.trim() : '';
    }
    if (!eng || eng === 'none' || eng === 'off') continue;
    out.push(model && model !== 'default' ? `${eng}/${model}` : eng);
  }
  return out.join('|');
}

const norm = (f: DefaultField, v: unknown): string => {
  if (f === 'fallback') return chainKey(v);
  if (f === 'harness') return typeof v === 'string' && v ? engineKey(v) : 'root';
  if (f === 'prompt') return typeof v === 'string' ? v.trim() : '';
  return typeof v === 'string' && v && v !== 'default' ? v : '';
};

/** one field, role vs default: `null` when there is no default to compare with */
export function fieldState(
  field: DefaultField,
  role: Partial<Record<DefaultField, unknown>> | null | undefined,
  def: RoleDefault | null | undefined
): 'default' | 'set here' | null {
  if (!role || !def) return null;
  return norm(field, role[field]) === norm(field, def[field]) ? 'default' : 'set here';
}

/** a role row: `set here` as soon as any field the row carries differs, else `default`.
 *  (The list rows carry harness, model and fallback; the editor compares all five.) */
export function roleState(
  role: Partial<Record<DefaultField, unknown>> | null | undefined,
  def: RoleDefault | null | undefined,
  fields: readonly DefaultField[] = DEFAULT_FIELDS
): 'default' | 'set here' | null {
  if (!role || !def) return null;
  for (const f of fields) {
    if (!(f in role)) continue;
    if (fieldState(f, role, def) === 'set here') return 'set here';
  }
  return 'default';
}

/** the PUT /agent body that puts `fields` back to my default */
export function resetBody(def: RoleDefault, fields: readonly DefaultField[] = DEFAULT_FIELDS) {
  const body: Record<string, unknown> = {};
  for (const f of fields) {
    if (f === 'harness') body.harness = def.harness || 'root';
    else if (f === 'fallback') body.fallback = def.fallback ?? [];
    else if (f === 'prompt') body.prompt = def.prompt ?? '';
    else body[f] = def[f] ?? null;
  }
  return body;
}

/** the PUT /defaults/role body that makes the edited role my default (and applies it) */
export function makeDefaultBody(role: {
  harness: string;
  model: string | null;
  variant: string | null;
  /** already formatted "agy/gemini-…" strings; empty + `none` = never falls back */
  fallback: string[];
  fallbackNone: boolean;
  prompt: string;
}) {
  return {
    harness: role.harness || 'root',
    model: role.model,
    variant: role.variant,
    fallback: role.fallbackNone && role.fallback.length === 0 ? 'none' : role.fallback,
    prompt: role.prompt,
    apply: true,
  };
}

/** what `make default` answered (`self` = the root it was pressed on): {"<root>": "ok" | "set here" | "<error>"} → the one line the editor shows */
export function appliedLine(
  applied: Record<string, string> | undefined | null,
  self?: string
): string {
  const e = Object.entries(applied ?? {});
  if (!e.length) return 'saved in my defaults';
  // the root the owner pressed `make default` on already holds the value: it is never "set here" now
  const took = e.filter(([k, v]) => v === 'ok' || (k === self && v === 'set here')).map(([k]) => k);
  const kept = e.filter(([k, v]) => v === 'set here' && k !== self).map(([k]) => k);
  const bad = e.filter(([, v]) => v !== 'ok' && v !== 'set here');
  const parts: string[] = [];
  parts.push(took.length ? `now the default on ${took.join(' · ')}` : 'saved in my defaults');
  if (kept.length)
    parts.push(
      kept.length === 1
        ? `${kept[0]} keeps its own (set here)`
        : `${kept.join(' · ')} keep their own (set here)`
    );
  if (bad.length) parts.push(`not reached: ${bad.map(([k, v]) => `${k} (${v})`).join(' · ')}`);
  return parts.join(' · ');
}

/** the roles my defaults carry that this root has no role for yet */
export function missingRoles(
  defaults: Record<string, RoleDefault> | null | undefined,
  have: { name: string }[]
): string[] {
  if (!defaults) return [];
  const names = new Set(have.map((r) => r.name));
  return Object.keys(defaults).filter((n) => !names.has(n));
}
