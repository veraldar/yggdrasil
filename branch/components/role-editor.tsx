'use client';

/** The full role editor, on EVERY root (storyboard A10/H6/L6): harness chips (a program the root
 *  lacks is dashed "not here", one it may not use "may use off"), model, the fallback chain
 *  (add / move / remove; the brain's policy errors inline; a step on a harness this root lacks
 *  says "not here · skipped"), extra instructions. Each block says `default` (the value equals my
 *  default) or `set here · reset`. Buttons: reset to default (all fields) and make default (saves
 *  the role into my defaults and applies it to every root still on the old default).
 *  Every call goes through /api/roots/<root>/…; a root whose brain lacks the route reads
 *  "<root> needs an update for this", an off root shows its last known values read-only. */
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import OzPicker, { type OzPickItem, OzPickList } from '@/components/app/oz-picker';
import { LineIcon } from '@/components/line-icon';
import { useRootIdentity } from '@/components/root-identity';
import { OldNote, SvHead } from '@/components/sv';
import {
  type AgentDetail,
  CUSTOMIZABLE,
  type FallbackStep,
  MAX_FALLBACK_CHAIN,
  TOOLS,
  fallbackOff,
  fallbackStepsEqual,
  formatFallbackStep,
  harnessLabel,
  mergeSaved,
  noChainLine,
  parseFallbackChain,
} from '@/lib/agents';
import { type HarnessRow, roleWarning } from '@/lib/harnesses';
import {
  type ProviderInfo,
  type UsageState,
  normalizeProvidersResponse,
  normalizeUsageResponse,
  providerForModel,
} from '@/lib/providers';
import {
  type DefaultField,
  appliedLine,
  makeDefaultBody,
  resetBody,
  roleState,
} from '@/lib/role-defaults';
import { asListed, pickerProviders } from '@/lib/session-root';
import { useRootBundle } from '@/lib/use-root-bundle';

type Draft = Pick<
  AgentDetail,
  'description' | 'harness' | 'model' | 'variant' | 'prompt' | 'steps' | 'sessions' | 'tools'
> & { fallback: FallbackStep[] };
const FIELDS = ['description', 'model', 'variant', 'prompt', 'tools', 'steps', 'sessions'] as const;
const CHIPS = ['root', 'claude', 'antigravity', 'copilot', 'codex', 'opencode'] as const;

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

type Load =
  | { s: 'loading' }
  | { s: 'ok' }
  | { s: 'outdated' }
  | { s: 'off' }
  | { s: 'missing'; msg: string }
  | { s: 'error'; msg: string };

export function RoleEditor({ rootId, name }: { rootId: string; name: string }) {
  const router = useRouter();
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const b = useRootBundle(rootId, { rows: true, defaults: true });
  const [load, setLoad] = useState<Load>({ s: 'loading' });
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [byHarness, setByHarness] = useState<Record<string, string[]>>({});
  const [labels, setLabels] = useState<Record<string, Record<string, string>>>({});
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [rootModels, setRootModels] = useState<
    { id: string; name: string; variants: string[]; providerID: string }[]
  >([]);
  const [usage, setUsage] = useState<UsageState | null>(null);
  const [addFallbackOpen, setAddFallbackOpen] = useState(false);
  const [modelPickOpen, setModelPickOpen] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [refused, setRefused] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState('');
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState('');

  const rows = b.rows;
  const def = b.defaults?.roles?.[name] ?? null;

  /** GET the role: sets detail + draft (a first load) or only detail (a re-read after a save) */
  async function readDetail(): Promise<AgentDetail | null> {
    const r = await fetch(`/api/roots/${enc}/agent/${encodeURIComponent(name)}`, {
      cache: 'no-store',
    }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (r?.ok && d && typeof d === 'object') return d as AgentDetail;
    return null;
  }

  useEffect(() => {
    let stop = false;
    (async () => {
      const r = await fetch(`/api/roots/${enc}/agent/${encodeURIComponent(name)}`, {
        cache: 'no-store',
      }).catch(() => null);
      const d = await r?.json().catch(() => null);
      if (stop) return;
      if (r?.ok && d) {
        setDetail(d);
        setDraft(draftOf(d));
        setModels(Array.isArray(d.models) ? d.models : []);
        setByHarness(d.models_by_harness || {});
        setLabels(d.model_labels || {});
        setLoad({ s: 'ok' });
        return;
      }
      if (r && r.status === 409 && d?.outdated) return setLoad({ s: 'outdated' });
      if (
        r &&
        (r.status === 404 || r.status === 400) &&
        new URLSearchParams(location.search).get('new') === '1'
      ) {
        const t = await fetch(`/api/roots/${enc}/agent/build`, { cache: 'no-store' })
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null);
        if (stop) return;
        const served: string[] = t?.models || [];
        setModels(served);
        setByHarness(t?.models_by_harness || {});
        setLabels(t?.model_labels || {});
        setIsNew(true);
        setDraft({
          description: '',
          harness: 'root',
          model: served[0] || null,
          variant: null,
          prompt: '',
          steps: null,
          sessions: false,
          tools: Object.fromEntries(TOOLS.map((x) => [x, x === 'read'])),
          fallback: [],
        });
        return setLoad({ s: 'ok' });
      }
      if (!r || r.status === 502) return setLoad({ s: 'off' });
      setLoad({ s: 'missing', msg: d?.error || `couldn't load ${name} on ${rootName}` });
    })();
    return () => {
      stop = true;
    };
  }, [enc, name, rootId]);

  // what the model picker and the chain read: this root's providers; home also has the served
  // catalog and the usage meters (those routes are the home brain's own)
  useEffect(() => {
    fetch(`/api/roots/${enc}/provider`, { cache: 'no-store' })
      .then((x) => (x.ok ? x.json() : null))
      .then((p) => p && setProviders(normalizeProvidersResponse(p).providers))
      .catch(() => {});
  }, [enc]);
  useEffect(() => {
    if (!b.isHome) return;
    fetch('/api/usage', { cache: 'no-store' })
      .then((x) => (x.ok ? x.json() : null))
      .then((u) => u && setUsage(normalizeUsageResponse(u)))
      .catch(() => {});
    fetch('/api/models', { cache: 'no-store' })
      .then((x) => (x.ok ? x.json() : null))
      .then((mr) => {
        if (!Array.isArray(mr)) return;
        setRootModels(
          mr.flatMap(
            (p: { id: string; models?: { id: string; name?: string; variants?: string[] }[] }) =>
              (p.models || []).map((m) => ({
                id: m.id,
                name: m.name || m.id,
                variants: m.variants || [],
                providerID: p.id,
              }))
          )
        );
      })
      .catch(() => {});
  }, [b.isHome]);

  const h = draft?.harness || 'root';
  const custom =
    detail && !isNew && h === (detail.harness || 'root')
      ? Array.isArray(detail.customizable)
        ? detail.customizable
        : (CUSTOMIZABLE[h] ?? [])
      : (CUSTOMIZABLE[h] ?? []);
  const locked = Array.isArray(detail?.locked) ? detail.locked : [];
  const shows = (f: string) => custom.includes(f) || locked.includes(f);
  const readOnly = load.s !== 'ok' || (!b.reachable && !b.isHome);
  const can = (f: string) => !readOnly && custom.includes(f) && !locked.includes(f);
  const set = (p: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...p } : d));
    setSaved(false);
    setRefused('');
    setNote('');
  };
  const fallbackLocked =
    name === 'coordinator' || detail?.pinned === true || locked.includes('fallback');

  const dirty = useMemo(() => {
    if (!draft || !detail || isNew) return isNew && !!draft;
    return JSON.stringify(draft) !== JSON.stringify(draftOf(detail));
  }, [draft, detail, isNew]);

  // ── default / set here, from what is SAVED (not the draft)
  const savedRole = detail
    ? {
        harness: detail.harness || 'root',
        model: detail.model,
        variant: detail.variant,
        fallback: detail.fallback,
        prompt: detail.prompt,
      }
    : null;
  const stateOf = (fields: DefaultField[]) => (isNew ? null : roleState(savedRole, def, fields));

  async function putRole(body: Record<string, unknown>) {
    const r = await fetch(`/api/roots/${enc}/agent/${encodeURIComponent(name)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, d };
  }

  async function resetFields(fields: DefaultField[]) {
    if (!def) return;
    setBusy('reset');
    setRefused('');
    setNote('');
    try {
      const r = await putRole(resetBody(def, fields));
      if (!r.ok) return setRefused(r.d.error || `reset failed (${r.status})`);
      const fresh = await readDetail();
      if (fresh) {
        setDetail(fresh);
        setDraft(draftOf(fresh));
        setModels(fresh.models || models);
      }
      setNote(fields.length > 2 ? 'back to my defaults' : `${fields[0]} is back to my default`);
      await b.reload();
    } finally {
      setBusy('');
    }
  }

  async function save(): Promise<boolean> {
    if (!draft) return false;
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
    if (!fallbackLocked && !readOnly) {
      const prevFallback = detail ? parseFallbackChain(detail.fallback) : [];
      if (isNew ? draft.fallback.length > 0 : !fallbackStepsEqual(draft.fallback, prevFallback)) {
        body.fallback = draft.fallback.map(formatFallbackStep);
      }
    }
    setSaving(true);
    setRefused('');
    try {
      const r = await putRole(body);
      if (!r.ok) {
        setRefused(r.d.error || `save failed (${r.status})`);
        return false;
      }
      const wrote = Object.keys(body);
      // what the root now has (the save's own answer, else a read)
      const d: AgentDetail | null =
        r.d && typeof r.d === 'object' && 'harness' in r.d
          ? (r.d as AgentDetail)
          : await readDetail();
      const stillHere = window.location.pathname.endsWith(`/roles/${encodeURIComponent(name)}`);
      if (d && stillHere) {
        setDetail(d);
        const fresh = draftOf(d);
        setDraft((cur) => (cur ? mergeSaved(cur, fresh, wrote, base) : cur));
        setModels(d.models || models);
        setSaved(true);
        if (isNew) {
          setIsNew(false);
          router.replace(`/roots/${hs}/roles/${encodeURIComponent(name)}`);
        }
      }
      void b.reload();
      return true;
    } finally {
      setSaving(false);
    }
  }

  async function makeDefault() {
    if (!draft) return;
    setBusy('default');
    setRefused('');
    setNote('');
    try {
      if (dirty && !(await save())) return;
      const src = (await readDetail()) || detail;
      if (!src) return;
      const chain = parseFallbackChain(src.fallback).map(formatFallbackStep);
      const r = await fetch(`/api/defaults/role/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeDefaultBody({
            harness: src.harness || 'root',
            model: src.model ?? null,
            variant: src.variant ?? null,
            fallback: chain,
            fallbackNone: fallbackOff(src.fallback),
            prompt: src.prompt || '',
          })
        ),
      });
      const d = (await r.json().catch(() => null)) as {
        error?: string;
        applied?: Record<string, string>;
      } | null;
      if (!r.ok) return setRefused(d?.error || `could not save the default (${r.status})`);
      setNote(appliedLine(d?.applied, rootId));
      await b.reload();
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    const r = await fetch(`/api/agents/${encodeURIComponent(name)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setRefused(d.error || `delete failed (${r.status})`);
      setArmed(false);
      return;
    }
    router.push(`/roots/${hs}/roles`);
  }

  // ── fallback chain
  const rowOf = (eng: string): HarnessRow | undefined => rows?.find((x) => x.name === eng);
  const hereNot = (eng: string) => {
    const r = rowOf(eng);
    return eng !== 'root' && !!r && (!r.installed || !r.may_use);
  };
  const moveFallback = (i: number, delta: -1 | 1) => {
    if (!draft) return;
    const next = [...draft.fallback];
    const t = i + delta;
    if (t < 0 || t >= next.length) return;
    [next[i], next[t]] = [next[t], next[i]];
    set({ fallback: next });
  };
  const addFallbackStep = (step: FallbackStep) => {
    if (!draft || draft.fallback.length >= MAX_FALLBACK_CHAIN) return;
    if (
      draft.fallback.some(
        (x) => x.engine === step.engine && (x.model || null) === (step.model || null)
      )
    ) {
      setAddFallbackOpen(false);
      return;
    }
    set({ fallback: [...draft.fallback, step] });
    setAddFallbackOpen(false);
  };

  // ── pickers
  const modelItems: OzPickItem[] = useMemo(() => {
    const cur = draft?.model || 'default';
    let items: OzPickItem[] = [];
    if (h === 'root' && rootModels.length > 0) {
      const seen = new Set<string>();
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
        seen.add(m.providerID);
      }
      for (const p of pickerProviders(providers)) {
        if (seen.has(p.id)) continue;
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
    const keys = items.map((it) => it.key);
    // a root role's saved `omlx/…` may be listed under its bare name: that entry is it
    const on = h === 'root' ? asListed(cur, keys) : keys.includes(cur) ? cur : null;
    if (!on) items.unshift({ key: cur, label: cur });
    return items.map((it) => ({ ...it, active: it.key === (on ?? cur) }));
  }, [draft?.model, h, rootModels, providers, byHarness, models, labels]);

  const { items: fallbackItems, stepByKey } = useMemo(() => {
    const stepByKey = new Map<string, FallbackStep>();
    const items: OzPickItem[] = [];
    // owner 12-14: a role's chain never names the root — only programs this root has and may use
    for (const eng of ['antigravity', 'claude', 'copilot', 'opencode', 'codex'] as const) {
      if (hereNot(eng)) continue;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.fallback, byHarness, usage, rows]);

  // ── block header: `default` or `set here · reset`
  const tag = (fields: DefaultField[]) => {
    const st = stateOf(fields);
    if (!st) return null;
    return (
      <span className="r" data-testid={`tag-${fields[0]}`} data-state={st}>
        {st === 'default' ? (
          <span className="sv-tag">default</span>
        ) : (
          <>
            <span className="sv-tag set">set here</span>{' '}
            <button
              type="button"
              className="text-[var(--oz-info)] underline"
              disabled={!!busy || readOnly}
              data-testid={`reset-${fields[0]}`}
              onClick={() => void resetFields(fields)}
            >
              reset
            </button>
          </>
        )}
      </span>
    );
  };

  const settingsRow = b.settings?.roles?.find((r) => r.name === name);
  const warn = draft && !isNew ? roleWarning(detail?.harness, rows, rootId) : null;
  const title = name === 'coordinator' ? 'main' : name;

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="role-editor"
      data-root={rootId}
      data-role={name}
    >
      <SvHead what={title} root={rootName} />

      {load.s === 'loading' && (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">loading…</p>
      )}

      {(load.s === 'outdated' || load.s === 'off') && (
        <>
          {load.s === 'outdated' ? (
            <OldNote root={rootName} what="role" />
          ) : (
            <p className="note" data-testid="root-off">
              {rootName} is off: last known
            </p>
          )}
          {settingsRow && (
            <section className="oz-blk" data-testid="last-known">
              <h2>{title} · last known</h2>
              <ul className="oz-kv">
                <li>
                  <span>harness</span>
                  <span>{harnessLabel(settingsRow.harness)}</span>
                  <span />
                </li>
                <li>
                  <span>model</span>
                  <span>{settingsRow.model || 'default'}</span>
                  <span />
                </li>
                <li>
                  <span>fallback</span>
                  <span>
                    {parseFallbackChain(settingsRow.fallback)
                      .map((s) => `${harnessLabel(s.engine)}${s.model ? ` · ${s.model}` : ''}`)
                      .join(' → ') || 'automatic'}
                  </span>
                  <span />
                </li>
              </ul>
            </section>
          )}
        </>
      )}

      {(load.s === 'missing' || load.s === 'error') && (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">{load.msg}</p>
      )}

      {draft && load.s === 'ok' && (
        <>
          {!b.reachable && !b.isHome && (
            <p className="note" data-testid="root-off">
              {rootName} is off: last known
            </p>
          )}
          {warn && (
            <p className="sv-warn" data-testid="role-warn">
              {title} {warn}
            </p>
          )}

          <section className="oz-blk" data-testid="block-harness">
            <h2 className="hd">
              harness
              {tag(['harness'])}
            </h2>
            <div>
              <div className="oz-chips">
                {CHIPS.map((x) => {
                  const row = rowOf(x);
                  const absent = x !== 'root' && !!row && !row.installed;
                  const off = x !== 'root' && !!row && row.installed && !row.may_use;
                  const gone = absent || off;
                  return (
                    <button
                      key={x}
                      type="button"
                      aria-pressed={h === x}
                      data-testid={`harness-chip-${x}`}
                      disabled={readOnly || locked.includes('harness') || (gone && h !== x)}
                      className={gone ? 'gone' : ''}
                      onClick={() =>
                        set({
                          harness: x,
                          model: (byHarness[x] || (x === 'root' ? models : []))[0] || null,
                        })
                      }
                    >
                      {harnessLabel(x)}
                      {gone && <small>{absent ? 'not here' : 'may use off'}</small>}
                    </button>
                  );
                })}
              </div>
              {locked.includes('harness') && (
                <p className="note" data-testid="locked-harness">
                  locked
                </p>
              )}
              <p className="note">a session can still take another harness in its own settings</p>
            </div>
          </section>

          {shows('model') && (
            <section className="oz-blk" data-testid="block-model">
              <h2 className="hd">
                model
                {tag(['model', 'variant'])}
              </h2>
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
                <div className="oz-chips pt-0">
                  {['high', 'medium', 'low', 'off', ...(name === 'coordinator' ? ['auto'] : [])].map((v) => (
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
              )}
              {h !== 'root' && labels[h]?.[draft.model || ''] && (
                <p className="note">{labels[h]?.[draft.model || '']}</p>
              )}
            </section>
          )}

          <section className="oz-blk" id="fallback" data-testid="fallback-block">
            <h2 className="hd">
              fallback when it runs out
              {tag(['fallback'])}
            </h2>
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
                      const skip = hereNot(step.engine);
                      return (
                        <li
                          key={`${step.engine}/${step.model || 'default'}-${i}`}
                          data-testid="fallback-row"
                          data-step={formatFallbackStep(step)}
                          data-skipped={skip ? 'yes' : undefined}
                          className={skip ? 'skip' : ''}
                        >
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
                          {skip ? (
                            <span className="why" data-testid="fallback-skipped">
                              {rowOf(step.engine)?.installed ? 'may use off' : 'not here'} · skipped
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="oz-k sm"
                                disabled={readOnly || i === 0}
                                aria-label={`move fallback ${i + 1} up`}
                                data-testid={`fallback-up-${i}`}
                                onClick={() => moveFallback(i, -1)}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="oz-k sm"
                                disabled={readOnly || i === draft.fallback.length - 1}
                                aria-label={`move fallback ${i + 1} down`}
                                data-testid={`fallback-down-${i}`}
                                onClick={() => moveFallback(i, 1)}
                              >
                                ↓
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="oz-k sm red"
                            disabled={readOnly}
                            aria-label={`remove fallback ${i + 1}`}
                            data-testid={`fallback-rm-${i}`}
                            onClick={() =>
                              set({ fallback: draft.fallback.filter((_, k) => k !== i) })
                            }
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
                  <div>
                    <button
                      type="button"
                      aria-expanded={addFallbackOpen}
                      data-testid="fallback-add-btn"
                      disabled={readOnly}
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
                          onPick={(it) => addFallbackStep(stepByKey.get(it.key)!)}
                          empty="nothing to add — no program here to fall back on"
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

          <section className="oz-blk" data-testid="block-prompt">
            <h2 className="hd">
              extra instructions
              {tag(['prompt'])}
            </h2>
            {shows('prompt') ? (
              <>
                <div>
                  <textarea
                    value={draft.prompt || ''}
                    disabled={!can('prompt')}
                    onChange={(e) => set({ prompt: e.target.value })}
                    aria-label="extra instructions"
                    rows={6}
                    className="oz-field h-auto py-2 text-[12px] leading-relaxed"
                  />
                </div>
                {def && <p className="sv-foot">the same text on every root unless set here</p>}
                {(() => {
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
              </>
            ) : (
              <p className="note pt-3!" data-testid="prompt-none">
                {harnessLabel(h)} takes no extra instructions
              </p>
            )}
          </section>

          {(shows('description') || shows('tools')) && (
            <details className="mb-2.5" data-testid="block-more">
              <summary className="cursor-pointer px-1 pb-2 text-[11px] text-[var(--oz-dim)]">
                more · description{shows('tools') ? ', tools' : ''}
              </summary>
              <section className="oz-blk">
                {shows('description') && (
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
                )}
                {shows('tools') && (
                  <>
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
                    {shows('steps') && (
                      <div className="flex items-center gap-2 pt-0">
                        <input
                          type="number"
                          min={1}
                          value={draft.steps ?? ''}
                          disabled={!can('steps')}
                          onChange={(e) =>
                            set({ steps: e.target.value ? Number(e.target.value) : null })
                          }
                          aria-label="steps"
                          placeholder="default"
                          className="oz-field w-28"
                        />
                        <span className="text-[11px] text-[var(--oz-dim)]">steps per turn</span>
                      </div>
                    )}
                  </>
                )}
              </section>
            </details>
          )}

          <div className="mb-2.5 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || readOnly}
              data-testid="role-save"
              className="oz-k ok h-11 w-full"
            >
              {saving ? 'saving…' : isNew ? 'create role' : 'save'}
            </button>
            {refused && (
              <p
                role="alert"
                className="text-[11px] text-[var(--oz-danger)]"
                data-testid="role-refused"
              >
                {refused}
              </p>
            )}
            {saved && (
              <p className="text-[11px] text-[var(--oz-success)]" data-testid="role-saved">
                saved on {rootName}
              </p>
            )}
          </div>

          {!isNew && (
            <div className="mb-2.5 flex flex-col gap-1.5" data-testid="defaults-actions">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className="oz-k h-11"
                  data-testid="reset-all"
                  disabled={!def || readOnly || !!busy || saving}
                  onClick={() =>
                    void resetFields(['harness', 'model', 'variant', 'fallback', 'prompt'])
                  }
                >
                  reset to default
                </button>
                <button
                  type="button"
                  className="oz-k ok h-11"
                  data-testid="make-default"
                  disabled={readOnly || !!busy || saving || (!b.defaults && b.loaded)}
                  onClick={() => void makeDefault()}
                >
                  {busy === 'default' ? 'saving…' : 'make default'}
                </button>
              </div>
              {note && (
                <p className="text-[11px] text-[var(--oz-success)]" data-testid="defaults-note">
                  {note}
                </p>
              )}
              {!b.defaults && b.loaded && (
                <p className="sv-foot">my defaults are not available on this brain yet</p>
              )}
            </div>
          )}

          {detail && (detail.removable ?? !detail.builtin) && !isNew && b.isHome && (
            <section className="oz-blk danger">
              <h2>role</h2>
              <div>
                <button
                  onClick={() => (armed ? void remove() : setArmed(true))}
                  className={`oz-del ${armed ? 'armed' : ''}`}
                  data-testid="role-delete"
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
