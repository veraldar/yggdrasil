/** The add / edit provider form of Settings v2 (storyboard A4/A5): start-from chips, a name, the
 *  API type (openai | anthropic), a base url and a key. The brain keeps six provider types
 *  (root/src/provider.rs TYPES: zai · openai-compatible · ollama · lmstudio · vllm · openrouter),
 *  so the two API types map onto them:
 *    openai    → openai-compatible (openrouter for the OpenRouter chip; an edited local type stays)
 *    anthropic → zai             (the one type on the anthropic wire; api.anthropic.com rides it)
 *  Pure (no React) so the node tests run it. */

export type ApiType = 'openai' | 'anthropic';

export type Preset = {
  id: string;
  label: string;
  name: string;
  api: ApiType;
  url: string;
  /** the brain's own type for this preset when the API type stays as the preset says */
  type: string;
};

export const PRESETS: Preset[] = [
  {
    id: 'zai',
    label: 'z.ai',
    name: 'z.ai',
    api: 'anthropic',
    url: 'https://api.z.ai/api/anthropic',
    type: 'zai',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    name: 'openrouter',
    api: 'openai',
    url: 'https://openrouter.ai/api/v1',
    type: 'openrouter',
  },
  {
    id: 'openai',
    label: 'api.openai.com',
    name: 'openai',
    api: 'openai',
    url: 'https://api.openai.com/v1',
    type: 'openai-compatible',
  },
  {
    id: 'anthropic',
    label: 'api.anthropic.com',
    name: 'anthropic',
    api: 'anthropic',
    url: 'https://api.anthropic.com',
    type: 'zai',
  },
  { id: 'other', label: 'other', name: '', api: 'openai', url: '', type: 'openai-compatible' },
];

export const API_NOTE: Record<ApiType, string> = {
  openai: '/v1/chat/completions',
  anthropic: '/v1/messages',
};

/** the API type a stored provider speaks (its dialect; the z.ai type is anthropic-wire) */
export function apiOf(p: { dialect?: string; type?: string }): ApiType {
  return p.dialect === 'anthropic' || (!p.dialect && p.type === 'zai') ? 'anthropic' : 'openai';
}

/** the brain `type` to send: a preset or an edited provider keeps its own while the API type is unchanged */
export function brainType(api: ApiType, keep?: { api: ApiType; type: string } | null): string {
  if (keep && keep.api === api && keep.type) return keep.type;
  return api === 'anthropic' ? 'zai' : 'openai-compatible';
}

export type FormValues = {
  name: string;
  api: ApiType;
  url: string;
  key: string;
};

/** why the form cannot be sent, or '' */
export function formError(v: FormValues, editing: boolean): string {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(v.name.trim())) return 'name: letters, digits, . - _ (64 max)';
  const u = v.url.trim();
  if (!/^https?:\/\/[^\s/]+/.test(u)) return 'base url: want http(s)://host[:port][/path]';
  void editing;
  return '';
}

/** the PUT /provider body (the key only when typed: a blank key keeps the current one) */
export function providerBody(
  v: FormValues,
  keep?: { api: ApiType; type: string } | null,
  editing = false
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: v.name.trim(),
    type: brainType(v.api, keep),
    baseURL: v.url.trim().replace(/\/+$/, ''),
  };
  if (v.key.trim()) body.apiKey = v.key.trim();
  // a new provider asks the brain what it serves; an edited one keeps its model list
  if (!editing) body.models = 'auto';
  return body;
}

/** "saved on omarchy · reachable ✓ (42ms)" from the brain's answer (GET /provider shape, after the save) */
export function savedLine(
  root: string,
  p: { reachable: boolean | null; latencyMs: number | null } | undefined
): string {
  if (!p || p.reachable === null) return `saved on ${root}`;
  if (p.reachable)
    return `saved on ${root} · reachable ✓${p.latencyMs != null ? ` (${p.latencyMs}ms)` : ''}`;
  return `saved on ${root} · not reachable ✗ — check the url`;
}

/** "anthropic API · api.z.ai/api/anthropic · key on omarchy" */
export function providerLine(
  root: string,
  p: { dialect?: string; type?: string; baseURL: string; keySource?: string }
): string {
  const host = p.baseURL.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const key =
    p.keySource && p.keySource !== 'none' && p.keySource !== 'not needed'
      ? `key on ${root}`
      : 'no key needed';
  return `${apiOf(p)} API · ${host || 'no url'} · ${key}`;
}
