'use client';

/** /agents/[name] — one ROLE, edited (the brain calls it an agent). Only what the brain says is
 *  `customizable` shows; a `locked` field shows disabled with the reason. "runs on by default"
 *  is the engine its sessions start on (a session can still take another in its own settings).
 *  On the root: description, model + thinking, instructions, tools, steps, manages sessions. On
 *  a harness (Claude Code / Antigravity / opencode / Codex): less — the harness brings its own
 *  tools. Save = PUT (creates a new one); the brain's refusal is said inline. A role the brain
 *  calls `removable` (one you made; a built-in but the coordinator and build) deletes in two taps. */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import OzPicker, { type OzPickItem, OzPickList } from '@/components/app/oz-picker';
import { LineIcon } from '@/components/line-icon';
import {
  type AgentDetail,
  CUSTOMIZABLE,
  type FallbackStep,
  HARNESSES,
  MAX_FALLBACK_CHAIN,
  TOOLS,
  fallbackStepsEqual,
  noChainLine,
  formatFallbackStep,
  harnessLabel,
  mergeSaved,
  parseFallbackChain,
} from '@/lib/agents';
import {
  type ProviderInfo,
  type UsageState,
  normalizeProvidersResponse,
  normalizeUsageResponse,
  providerForModel,
} from '@/lib/providers';

type Draft = Pick<
  AgentDetail,
  'description' | 'harness' | 'model' | 'variant' | 'prompt' | 'steps' | 'sessions' | 'tools'
> & {
  fallback: FallbackStep[];
};
const FIELDS = ['description', 'model', 'variant', 'prompt', 'tools', 'steps', 'sessions'] as const;

const draftOf = (d: AgentDetail): Draft => ({
  description: d.description || '',
  harness: d.harness || 'root',
  model: d.model ?? null,
  variant: d.variant ?? null,
  prompt: d.prompt || '',
  steps: d.steps ?? null,
  sessions: Boolean(d.sessions),
  tools: d.tools && typeof d.tools === 'object' ? { ...d.tools } : {},
  fallback: parseFallbackChain(d.fallback),
});

export default function AgentEditor() {
  const router = useRouter();
  const name = useParams<{ name: string }>()?.name || '';
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [models, setModels] = useState<string[]>([]);
  // every harness's own model list (the brain reads them: claude's aliases, `opencode models`…)
  const [byHarness, setByHarness] = useState<Record<string, string[]>>({});
  const [labels, setLabels] = useState<Record<string, Record<string, string>>>({});
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  // the root's served catalog (GET /api/models — the same projection the session's
  // model picker reads): base models with their real -think-<level> variants
  const [rootModels, setRootModels] = useState<{ id: string; name: string; variants: string[]; providerID: string }[]>([]);
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [addFallbackOpen, setAddFallbackOpen] = useState(false);
  const [modelPickOpen, setModelPickOpen] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [err, setErr] = useState('');
  const [refused, setRefused] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!name) return;
    let stop = false;
    (async () => {
      const [r, pr, ur, mr] = await Promise.all([
        fetch(`/api/agents/${name}`, { cache: 'no-store' }).catch(() => null),
        fetch('/api/provider', { cache: 'no-store' })
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null),
        fetch('/api/usage', { cache: 'no-store' })
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null),
        fetch('/api/models', { cache: 'no-store' })
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null),
      ]);
      const d = await r?.json().catch(() => null);
      if (stop) return;
      if (pr) setProviders(normalizeProvidersResponse(pr).providers);
      if (Array.isArray(mr))
        setRootModels(
          mr.flatMap((p: { id: string; name?: string; models?: { id: string; name?: string; variants?: string[] }[] }) =>
            (p.models || []).map((m) => ({ id: m.id, name: m.name || m.id, variants: m.variants || [], providerID: p.id })))
        );
      if (ur) setUsage(normalizeUsageResponse(ur));
      if (r?.ok && d) {
        setDetail(d);
        setDraft(draftOf(d));
        setModels(Array.isArray(d.models) ? d.models : []);
        setByHarness(d.models_by_harness || {});
        setLabels(d.model_labels || {});
        return;
      }
      // a name no role has yet, opened from '+ new role': an empty role on the root
      if (new URLSearchParams(location.search).get('new') === '1') {
        const b = await fetch('/api/agents/build', { cache: 'no-store' })
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null);
        if (stop) return;
        const served: string[] = b?.models || [];
        setModels(served);
        setByHarness(b?.models_by_harness || {});
        setLabels(b?.model_labels || {});
        setIsNew(true);
        setDraft({
          description: '',
          harness: 'root',
          model: served[0] || null,
          variant: null,
          prompt: '',
          steps: null,
          sessions: false,
          tools: Object.fromEntries(TOOLS.map((t) => [t, t === 'read'])),
          fallback: [],
        });
      } else setErr(d?.error || `couldn't load ${name}`);
    })();
    return () => {
      stop = true;
    };
  }, [name]);

  const h = draft?.harness || 'root';
  // the fields follow the harness picked: the brain's answer is for the saved one
  // (older brains without `customizable` / `locked` fall back safely instead of crashing)
  const custom =
    detail && !isNew && h === (detail.harness || 'root')
      ? (Array.isArray(detail.customizable) ? detail.customizable : CUSTOMIZABLE[h] ?? [])
      : CUSTOMIZABLE[h] ?? [];
  const locked = Array.isArray(detail?.locked) ? detail.locked : [];
  const shows = (f: string) => custom.includes(f) || locked.includes(f);
  const can = (f: string) => custom.includes(f) && !locked.includes(f);
  const lockNote = (f: string) => (
    <p className="note" data-testid={`locked-${f}`}>
      locked
    </p>
  );
  const set = (p: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...p } : d));
    setSaved(false);
    setRefused('');
  };

  const fallbackLocked =
    name === 'coordinator' || detail?.pinned === true || locked.includes('fallback');

  const moveFallback = (index: number, delta: -1 | 1) => {
    if (!draft) return;
    const next = [...draft.fallback];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    set({ fallback: next });
  };

  const removeFallback = (index: number) => {
    if (!draft) return;
    set({ fallback: draft.fallback.filter((_, i) => i !== index) });
  };

  const addFallbackStep = (step: FallbackStep) => {
    if (!draft || draft.fallback.length >= MAX_FALLBACK_CHAIN) return;
    if (draft.fallback.some((x) => x.engine === step.engine && (x.model || null) === (step.model || null))) {
      setAddFallbackOpen(false);
      return;
    }
    const next = [...draft.fallback, step];
    set({ fallback: next });
    setAddFallbackOpen(false);
  };

  // the model picker's rows — on the root everything the brain serves, the session picker's
  // way: every provider of the served catalog (base + think entries), then the providers only
  // GET /provider knows (a Mac's models with no /api/models row); elsewhere the harness's own
  // list with its labels. Keying stays as-is: yggdrasil/zai bare, every other provider
  // prefixed, variants -think-<v> suffixed.
  const modelItems: OzPickItem[] = useMemo(() => {
    const cur = draft?.model || 'default';
    let items: OzPickItem[] = [];
    if (h === 'root' && rootModels.length > 0) {
      const seenProviders = new Set<string>();
      for (const m of rootModels) {
        const baseKey =
          m.providerID === 'yggdrasil' || m.providerID === 'zai' ? m.id : `${m.providerID}/${m.id}`;
        const p = providers.find((x) => x.id === m.providerID);
        const unreachable = p?.reachable === false;
        const sub =
          [p?.lan && 'LAN', p?.noQuota && 'no quota', unreachable && 'unreachable']
            .filter(Boolean)
            .join(' · ') || undefined;
        items.push({ key: baseKey, label: baseKey, sub, disabled: unreachable });
        for (const v of m.variants)
          items.push({
            key: `${baseKey}-think-${v}`,
            label: `${baseKey}-think-${v}`,
            sub,
            disabled: unreachable,
          });
        seenProviders.add(m.providerID);
      }
      // providers with no served-catalog row at all: their plain model ids
      for (const p of providers) {
        if (seenProviders.has(p.id)) continue;
        const sub =
          [p.lan && 'LAN', p.noQuota && 'no quota', p.reachable === false && 'unreachable']
            .filter(Boolean)
            .join(' · ') || undefined;
        for (const id of p.models)
          items.push({
            key: `${p.id}/${id}`,
            label: `${p.id}/${id}`,
            sub,
            disabled: p.reachable === false,
          });
      }
    } else {
      const list = byHarness[h] || models;
      items = list.map((id) => ({ key: id, label: id, sub: labels[h]?.[id] }));
    }
    // 'default' and a stale saved model stay selectable (the old select's extra <option>)
    if (!items.some((it) => it.key === cur)) items.unshift({ key: cur, label: cur });
    return items.map((it) => ({ ...it, active: it.key === cur }));
  }, [draft?.model, h, rootModels, providers, byHarness, models, labels]);

  // the add-fallback rows: the root's served catalog first (provider tags as dim subs), then
  // each harness's own models; every key maps to the FallbackStep its pick adds
  const { items: fallbackItems, stepByKey: fallbackStepByKey } = useMemo(() => {
    const stepByKey = new Map<string, FallbackStep>();
    const items: OzPickItem[] = [];
    const seenProviders = new Set<string>();
    // owner 12-14: a role's chain never names the root (no glm behind a role) — the brain refuses
    // it — so only the coordinator's (locked, never edited) page would list the root's models
    const offerRoot = name === 'coordinator';
    if (!offerRoot) {
      // engine rows only
    } else if (rootModels.length > 0) {
      for (const m of rootModels) {
        const pid = m.providerID;
        const p = providers.find((x) => x.id === pid);
        const isDefaultEnv = pid === 'yggdrasil' || pid === 'zai';
        const ids = [m.id, ...m.variants.map((v) => `${m.id}-think-${v}`)];

        for (const id of ids) {
          const lvl =
            id === m.id ? null : m.variants.find((v) => id === `${m.id}-think-${v}`) || null;
          const stepModel = isDefaultEnv ? id : `${pid}/${id}`;
          const sub =
            [
              p?.lan && 'LAN',
              p?.noQuota && 'no quota',
              p?.reachable === false && 'unreachable',
              isDefaultEnv && usage?.byEngine.root?.pct != null
                ? `${usage.byEngine.root.pct}%`
                : '',
            ]
              .filter(Boolean)
              .join(' · ') || undefined;
          stepByKey.set(stepModel, { engine: 'root', model: stepModel });
          items.push({
            key: stepModel,
            label: `root · ${p?.name || pid} / ${lvl ? `${m.id} (think ${lvl})` : m.name || m.id}`,
            sub,
            disabled:
              draft?.fallback.some((s) => s.engine === 'root' && s.model === stepModel) ||
              p?.reachable === false,
          });
        }
        seenProviders.add(pid);
      }
      // providers with no served-catalog row at all: their plain model ids as extra rows
      for (const p of providers) {
        if (seenProviders.has(p.id)) continue;
        const sub =
          [p.lan && 'LAN', p.noQuota && 'no quota', p.reachable === false && 'unreachable']
            .filter(Boolean)
            .join(' · ') || undefined;
        for (const id of p.models) {
          stepByKey.set(`${p.id}/${id}`, { engine: 'root', model: `${p.id}/${id}` });
          items.push({
            key: `${p.id}/${id}`,
            label: `root · ${p.name || p.id} / ${id}`,
            sub,
            disabled:
              draft?.fallback.some((s) => s.engine === 'root' && s.model === `${p.id}/${id}`) ||
              p.reachable === false,
          });
        }
      }
    } else if (models.length > 0) {
      for (const m of models) {
        stepByKey.set(m, { engine: 'root', model: m });
        items.push({
          key: m,
          label: `root / ${m}`,
          disabled: draft?.fallback.some((s) => s.engine === 'root' && s.model === m),
        });
      }
    }
    for (const eng of ['antigravity', 'claude', 'opencode', 'codex'] as const) {
      const list = (byHarness[eng] || []).filter((m) => m !== 'default');
      const choices = list.length > 0 ? list : ['default'];
      for (const m of choices) {
        const modelVal = m === 'default' ? null : m;
        const key = `${eng}/${m}`;
        stepByKey.set(key, { engine: eng, model: modelVal });
        items.push({
          key,
          label: `${harnessLabel(eng)} / ${m}`,
          sub: usage?.byEngine[eng]?.pct != null ? `${usage.byEngine[eng].pct}%` : undefined,
          disabled: draft?.fallback.some((s) => s.engine === eng && (s.model || null) === modelVal),
        });
      }
    }
    return { items, stepByKey };
  }, [name, draft?.fallback, rootModels, providers, byHarness, models, usage]);

  async function save() {
    if (!draft) return;
    // the draft this save was made from — edits made while the answer is in the air are
    // `cur` values that differ from `base`, and mergeSaved keeps them (owner 12-11)
    const base = draft;
    const moved = isNew || draft.harness !== (detail?.harness || 'root');
    const body: Record<string, unknown> = moved ? { harness: draft.harness } : {};
    for (const f of FIELDS) {
      if (!can(f)) continue;
      const v = draft[f];
      if (f === 'steps' && v === null) continue;
      if (isNew || JSON.stringify(v) !== JSON.stringify(detail ? draftOf(detail)[f] : undefined))
        body[f] = v;
    }
    if (!fallbackLocked) {
      const prevFallback = detail ? parseFallbackChain(detail.fallback) : [];
      if (isNew ? draft.fallback.length > 0 : !fallbackStepsEqual(draft.fallback, prevFallback)) {
        body.fallback = draft.fallback.map(formatFallbackStep);
      }
    }
    setSaving(true);
    try {
      const r = await fetch(`/api/agents/${name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setRefused(d.error || `save failed (${r.status})`);
        return;
      }
      // a save answer never clobbers the screen: edits made while it was in the air (a tool
      // tick during a model save) survive it, and a late answer never paints a role the
      // user has already navigated to (owner 12-11: tools cleared after a model change)
      const wrote = Object.keys(body);
      const stillHere = window.location.pathname === `/agents/${encodeURIComponent(name)}`;
      if (stillHere) {
        setDetail(d);
        const fresh = draftOf(d);
        setDraft((cur) => (cur ? mergeSaved(cur, fresh, wrote, base) : cur));
        setModels(d.models || models);
        setSaved(true);
        if (isNew) {
          setIsNew(false);
          router.replace(`/agents/${name}`);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    const r = await fetch(`/api/agents/${name}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setRefused(d.error || `delete failed (${r.status})`);
      setArmed(false);
      return;
    }
    router.push('/agents');
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      <header className="oz-head justify-start gap-2.5">
        <button onClick={() => router.back()} className="oz-k sm">
          <LineIcon name="back" size={13} /> back
        </button>
        <span className="truncate text-[13px]">{name}</span>
        {isNew && <span className="text-[11px] text-[var(--oz-dim)]">new</span>}
      </header>

      {!draft ? (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">{err || 'loading…'}</p>
      ) : (
        <>
          <section className="oz-blk">
            <h2>runs on by default</h2>
            <div className="oz-chips">
              {HARNESSES.map((x) => (
                <button
                  key={x}
                  aria-pressed={h === x}
                  disabled={locked.includes('harness')}
                  onClick={() =>
                    set({
                      harness: x,
                      model: (byHarness[x] || (x === 'root' ? models : []))[0] || null,
                    })
                  }
                  className="disabled:opacity-60"
                >
                  {harnessLabel(x)}
                </button>
              ))}
            </div>
            {locked.includes('harness') && lockNote('harness')}
            <p className="note">a session can still take another engine in its own settings</p>
          </section>

          <section className="oz-blk" id="fallback" data-testid="fallback-block">
            <h2>fallback when it runs out</h2>
            {fallbackLocked ? (
              <p className="note pt-3!" data-testid="fallback-locked">
                locked · never falls back
              </p>
            ) : (
              <>
                {draft.fallback.length > 0 ? (
                  <ul className="oz-fb-ed" data-testid="fallback-list">
                    {draft.fallback.map((step, i) => {
                      const prov =
                        step.engine === 'root' ? providerForModel(step.model, providers) : null;
                      const engUsage = usage?.byEngine[step.engine];
                      return (
                        <li
                          key={`${step.engine}/${step.model || 'default'}-${i}`}
                          data-testid="fallback-row"
                          data-step={formatFallbackStep(step)}
                        >
                          <span className="h" aria-hidden="true">
                            ⠿
                          </span>
                          <b className="oz-badge">{i + 1}</b>
                          <span className="tx">
                            <span>
                              {harnessLabel(step.engine)}
                              {prov && prov.name !== 'yggdrasil' ? ` · ${prov.name}` : ''}
                            </span>
                            <small>
                              {step.model || 'default'}
                              {prov?.noQuota
                                ? ' · no quota'
                                : engUsage?.pct != null
                                  ? ` · ${engUsage.pct}%`
                                  : ''}
                            </small>
                          </span>
                          <button
                            type="button"
                            className="oz-k sm"
                            disabled={i === 0}
                            aria-label={`move fallback ${i + 1} up`}
                            data-testid={`fallback-up-${i}`}
                            onClick={() => moveFallback(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="oz-k sm"
                            disabled={i === draft.fallback.length - 1}
                            aria-label={`move fallback ${i + 1} down`}
                            data-testid={`fallback-down-${i}`}
                            onClick={() => moveFallback(i, 1)}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            className="oz-k sm red"
                            aria-label={`remove fallback ${i + 1}`}
                            data-testid={`fallback-rm-${i}`}
                            onClick={() => removeFallback(i)}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="note pt-3!" data-testid="fallback-empty">
                    {detail &&
                    fallbackStepsEqual(draft.fallback, parseFallbackChain(detail.fallback))
                      ? noChainLine(detail.fallback, detail.fallback_effective)
                      : 'automatic fallback'}
                  </p>
                )}

                {draft.fallback.length < MAX_FALLBACK_CHAIN ? (
                  <div className={draft.fallback.length > 0 ? 'pt-0' : 'pt-0'}>
                    <button
                      type="button"
                      aria-expanded={addFallbackOpen}
                      data-testid="fallback-add-btn"
                      onClick={() => setAddFallbackOpen((o) => !o)}
                      className="oz-k ok h-9 w-full justify-start px-3 text-[12px]"
                    >
                      <LineIcon name="plus" size={13} /> add fallback · {draft.fallback.length} of{' '}
                      {MAX_FALLBACK_CHAIN}
                    </button>

                    {addFallbackOpen && (
                      <div className="mt-2.5 flex flex-col gap-2" data-testid="fallback-picker">
                        <OzPickList
                          items={fallbackItems}
                          onPick={(it) => addFallbackStep(fallbackStepByKey.get(it.key)!)}
                          empty="nothing to add — no models served"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="note" data-testid="fallback-cap">
                    {MAX_FALLBACK_CHAIN} of {MAX_FALLBACK_CHAIN} — max reached
                  </p>
                )}
              </>
            )}
          </section>

          {shows('description') && (
            <section className="oz-blk">
              <h2>description</h2>
              <div>
                <input
                  value={draft.description}
                  disabled={!can('description')}
                  onChange={(e) => set({ description: e.target.value })}
                  aria-label="description"
                  placeholder="what this role is for"
                  className="oz-field"
                />
              </div>
            </section>
          )}

          {shows('model') && (
            <section className="oz-blk">
              <h2>model</h2>
              <OzPicker
                value={draft.model || 'default'}
                open={modelPickOpen}
                onToggle={() => setModelPickOpen((o) => !o)}
                items={modelItems}
                onPick={(it) => {
                  set({ model: it.key === 'default' ? null : it.key });
                  setModelPickOpen(false);
                }}
                disabled={!can('model')}
                ariaLabel="model"
                testId="model-pick"
              />
              {shows('variant') && (
                <>
                  <div className="oz-chips pt-0">
                    {['high', 'low', 'off'].map((v) => (
                      <button
                        key={v}
                        aria-pressed={draft.variant === v}
                        disabled={!can('variant')}
                        onClick={() => set({ variant: draft.variant === v ? null : v })}
                      >
                        think {v}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {h !== 'root' && labels[h]?.[draft.model || ''] && (
                <p className="note">{labels[h]?.[draft.model || '']}</p>
              )}
            </section>
          )}

          {shows('prompt') && (
            <section className="oz-blk">
              <h2>{h === 'claude' ? 'extra instructions' : 'system prompt'}</h2>
              <div>
                <textarea
                  value={draft.prompt || ''}
                  disabled={!can('prompt')}
                  onChange={(e) => set({ prompt: e.target.value })}
                  aria-label={h === 'claude' ? 'extra instructions' : 'system prompt'}
                  rows={6}
                  className="oz-field h-auto py-2 text-[12px] leading-relaxed"
                />
              </div>
              {(() => {
                // everything the model reads, as saved: the entry for this role's own model
                const sys = detail?.system || [];
                const reads = sys.find((t) => t.models.includes(draft.model || '')) || sys[0];
                return (
                  reads && (
                    <details className="px-3 pb-2">
                      <summary className="cursor-pointer text-[11px] text-[var(--oz-dim)]">
                        everything the model reads — as saved
                      </summary>
                      <pre
                        data-testid="system-full"
                        className="mt-2 max-h-[60vh] overflow-auto text-[11px] leading-relaxed whitespace-pre-wrap"
                      >
                        {reads.text}
                      </pre>
                    </details>
                  )
                );
              })()}
            </section>
          )}

          {shows('tools') && (
            <section className="oz-blk">
              <h2>tools</h2>
              <div className="oz-chips">
                {TOOLS.map((t) => (
                  <button
                    key={t}
                    aria-pressed={!!draft.tools[t]}
                    disabled={!can('tools')}
                    onClick={() => set({ tools: { ...draft.tools, [t]: !draft.tools[t] } })}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {locked.includes('tools') && lockNote('tools')}
              {detail?.rules && (
                <details className="note">
                  <summary>
                    custom rules ({detail.rules.length}) — toggling a tool replaces them
                  </summary>
                  <ul className="mt-1">
                    {detail.rules.map((r, i) => (
                      <li key={i}>
                        {r.action} {r.permission} {r.pattern}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {shows('sessions') && (
                <div className="oz-chips pt-0">
                  <button
                    aria-pressed={draft.sessions}
                    disabled={!can('sessions')}
                    onClick={() => set({ sessions: !draft.sessions })}
                  >
                    manages sessions
                  </button>
                </div>
              )}
              {locked.includes('sessions') && lockNote('sessions')}
              {shows('steps') && (
                <div className="flex items-center gap-2 pt-0">
                  <input
                    type="number"
                    min={1}
                    value={draft.steps ?? ''}
                    disabled={!can('steps')}
                    onChange={(e) => set({ steps: e.target.value ? Number(e.target.value) : null })}
                    aria-label="steps"
                    placeholder="default"
                    className="oz-field w-28"
                  />
                  <span className="text-[11px] text-[var(--oz-dim)]">steps per turn</span>
                </div>
              )}
            </section>
          )}

          <div className="mb-2.5 flex flex-col gap-1.5">
            <button onClick={() => void save()} disabled={saving} className="oz-k ok h-10 w-full">
              {saving ? 'saving…' : isNew ? 'create role' : 'save'}
            </button>
            {refused && (
              <p role="alert" className="text-[11px] text-[var(--oz-danger)]">
                {refused}
              </p>
            )}
            {saved && <p className="text-[11px] text-[var(--oz-success)]">saved</p>}
          </div>

          {detail && (detail.removable ?? !detail.builtin) && !isNew && (
            <section className="oz-blk danger">
              <h2>role</h2>
              <div>
                <button
                  onClick={() => (armed ? void remove() : setArmed(true))}
                  className={`oz-del ${armed ? 'armed' : ''}`}
                >
                  {armed ? 'tap again to delete' : 'delete role'}
                </button>
              </div>
              <p className="note">
                {armed ? 'this cannot be undone' : 'removes this role from the root'}
              </p>
            </section>
          )}
        </>
      )}
    </main>
  );
}
