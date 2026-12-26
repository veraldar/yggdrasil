/** A session that lives on another root runs on THAT root's roles, engines and models — never
 *  home's. 12-08, the owner's screenshot: the settings of a session on loki (a Pi whose only model
 *  is Ollama qwen3.8-27b-uncensored) read "root 30% · Claude Code 84% · Antigravity", home's z.ai
 *  group with ten glm models, and "the coordinator's default: root · glm-5.3-flash" — every block
 *  was home's /api/agents, /api/engines, /api/models, /api/provider and /api/usage.
 *
 *  `remoteRoster` turns that root's GET /api/roots/<root>/settings (live, or home's snapshot when
 *  it is off) into what the settings page draws: its roles, its engines, and its root models as
 *  one group named after the root. Home's usage and providers are not that root's: none. */
import type { AgentRow, EngineRow } from './agents.ts';
import type { ProviderInfo } from './providers.ts';

/** GET /api/roots/<root>/settings, as far as the session page reads it */
export type RootSettings = {
  root?: string;
  /** the name it wears; its id can be another word (sigyn is rt_mNHY…, thor is thor-2) */
  label?: unknown;
  reachable?: boolean;
  models?: unknown;
  roles?: unknown;
  engines?: unknown;
};

/** /api/models' shape: a provider with its models */
export type ModelGroup = {
  id: string;
  name: string;
  models: { id: string; name: string; variants: string[] }[];
};

export type RemoteRoster = {
  agents: AgentRow[];
  engines: EngineRow[];
  providers: ModelGroup[];
  rootProviders: ProviderInfo[];
};

/** opencode's utility prompts are no roles (same rule as /api/agents) */
const UTILITY = new Set(['title', 'summary', 'compaction']);

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const strs = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((m) => str(m) ?? str((m as { id?: unknown })?.id)).filter((m): m is string => !!m)
    : [];

/** the env provider's id on every root: a root model with no `provider/` prefix is its */
export const ROOT_PROVIDER = 'yggdrasil';

/** One name for a model, as the brain writes it: `provider/model`. A root lists its other
 *  providers' models already routed (`omlx/qwen4-35b`), and a session on one keeps that routed id
 *  beside its provider — a second prefix made "yggdrasil/omlx/qwen4-35b" (12-26, omarchy-lab). */
export function modelName(providerID: string, modelID: string): string {
  const routed =
    modelID.startsWith(`${providerID}/`) || (providerID === ROOT_PROVIDER && modelID.includes('/'));
  return routed ? modelID : `${providerID}/${modelID}`;
}

/** The model as the brain's own lists write it: the upstream's bare, another provider's routed. */
export const listKey = (providerID: string, modelID: string): string =>
  providerID === ROOT_PROVIDER ? modelID : modelName(providerID, modelID);

/** Which entry of a list a saved model is. A root lists each model once: `omlx/qwen4` saved on a
 *  role or a session is its `qwen4` when oMLX is the root's own upstream (12-26). null = none. */
export function asListed(saved: string, keys: readonly string[]): string | null {
  if (keys.includes(saved)) return saved;
  const bare = saved.slice(saved.indexOf('/') + 1);
  return keys.includes(bare) ? bare : null;
}

/** The groups a model picker draws: each model once. A provider that only repeats the install
 *  provider goes, and the install provider wears its name ("Mac oMLX", not "upstream"). */
export function pickerProviders(all: ProviderInfo[]): ProviderInfo[] {
  const left = (p: ProviderInfo) => p.models.filter((m) => !p.twins?.includes(m));
  const same = all.find((p) => !p.env && !!p.twins?.length && !left(p).length);
  return all
    .filter((p) => p.env || !p.twins?.length || left(p).length > 0)
    .map((p) =>
      p.env ? { ...p, name: same?.name ?? p.name } : p.twins?.length ? { ...p, models: left(p) } : p
    );
}

export function remoteRoster(root: string, s: RootSettings): RemoteRoster {
  const agents: AgentRow[] = (Array.isArray(s.roles) ? s.roles : [])
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .filter((a) => {
      const name = str(a.name);
      return (
        !!name && (a.mode === undefined || a.mode === 'primary') && !UTILITY.has(name.toLowerCase())
      );
    })
    .map((a) => ({
      name: str(a.name)!,
      description: str(a.description) ?? '',
      harness: str(a.harness),
      model: str(a.model),
      fallback: a.fallback ?? null,
      pinned: a.pinned === true,
    }));
  const rows: EngineRow[] = (Array.isArray(s.engines) ? s.engines : [])
    .filter(
      (e): e is Record<string, unknown> =>
        !!e && typeof e === 'object' && !!str((e as { name?: unknown }).name)
    )
    .map((e) => ({
      name: str(e.name)!,
      label: str(e.label) ?? undefined,
      word: str(e.word),
      model: str(e.model),
      models: strs(e.models),
      labels: e.labels && typeof e.labels === 'object' ? (e.labels as Record<string, string>) : {},
      more: e.more === true,
    }));
  const name = str(s.label) ?? root;
  const listed = strs(s.models);
  const rootRow = rows.find((e) => e.name === 'root');
  const rootModels = rootRow?.models.length ? rootRow.models : listed;
  // a root that names no engines (off, never polled) still runs its own models on the root
  const engines: EngineRow[] = rootRow
    ? rows
    : [
        {
          name: 'root',
          label: 'root',
          word: null,
          model: rootModels[0] ?? null,
          models: rootModels,
          labels: {},
          more: false,
        },
        ...rows,
      ];
  const providers: ModelGroup[] = rootModels.length
    ? [
        {
          id: ROOT_PROVIDER,
          name,
          models: rootModels.map((id) => ({ id, name: id, variants: [] })),
        },
      ]
    : [];
  const rootProviders: ProviderInfo[] = rootModels.length
    ? [
        {
          id: ROOT_PROVIDER,
          name,
          type: 'openai-compatible',
          dialect: '',
          baseURL: '',
          keySource: '',
          keyResolved: null,
          models: rootModels,
          discovered: false,
          reachable: typeof s.reachable === 'boolean' ? s.reachable : null,
          latencyMs: null,
          lan: false,
          noQuota: false,
          healthStatus: null,
          healthHeadline: null,
        },
      ]
    : [];
  return { agents, engines, providers, rootProviders };
}

/** The model a session on another root runs on when it names none here: what THAT root says runs
 *  it (the brain's `runs` on the row: the card's served pair) — never home's default. 12-08: loki's
 *  MAIN, on Ollama qwen3.8-27b-uncensored, read "yggdrasil/glm-5.3-flash", home's z.ai default.
 *  null = that root has not said (shown as not reported, never guessed). */
export function remoteDefault(s: {
  runs?: { engine?: string | null; model?: string | null } | null;
}): { providerID: string; modelID: string } | null {
  const model = str(s.runs?.model);
  if (!model) return null;
  const engine = str(s.runs?.engine) ?? 'root';
  return { providerID: engine === 'root' ? ROOT_PROVIDER : engine, modelID: model };
}
