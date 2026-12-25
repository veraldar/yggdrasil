'use client';

/** The providers of ONE root (storyboard A3/A4/A5): its API keys. List (name, API type + base url,
 *  "key on <root>", reachable ✓/✗, tags), tap a row to edit, "add provider" with start-from chips,
 *  check & save (PUT), delete in the edit form (two taps). Every call goes through
 *  /api/roots/<root>/provider — the key travels inside the peer link and is kept on that root only.
 *  The install provider (`env`) is read-only: "picked at install · set in <root>'s start file". */
import { useCallback, useEffect, useState } from 'react';
import { LineIcon } from '@/components/line-icon';
import { OldNote } from '@/components/sv';
import {
  API_NOTE,
  type ApiType,
  PRESETS,
  apiOf,
  formError,
  providerBody,
  providerLine,
  savedLine,
} from '@/lib/provider-form';
import {
  type ProviderInfo,
  type ProvidersState,
  normalizeProvidersResponse,
} from '@/lib/providers';

type Form = { name: string; api: ApiType; url: string; key: string };
const BLANK: Form = { name: '', api: 'openai', url: '', key: '' };

export function RootProviders({
  rootId,
  reachable,
  onLoaded,
}: {
  rootId: string;
  reachable: boolean;
  onLoaded?: (s: ProvidersState) => void;
}) {
  const endpoint = `/api/roots/${encodeURIComponent(rootId)}/provider`;
  const [state, setState] = useState<ProvidersState | null>(null);
  const [mode, setMode] = useState<'list' | 'add' | { edit: ProviderInfo }>('list');
  const [preset, setPreset] = useState('');
  const [keep, setKeep] = useState<{ api: ApiType; type: string } | null>(null);
  const [form, setForm] = useState<Form>(BLANK);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [armed, setArmed] = useState(false);

  const load = useCallback(async () => {
    const d = await fetch(endpoint, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const s = normalizeProvidersResponse(d);
    setState(s);
    onLoaded?.(s);
    return s;
  }, [endpoint, onLoaded]);

  useEffect(() => {
    void load();
  }, [load]);

  const providers = state?.providers ?? [];
  const editing = typeof mode === 'object' ? mode.edit : null;

  function startAdd() {
    setMode('add');
    setPreset('');
    setKeep(null);
    setForm(BLANK);
    setErr('');
    setSaved('');
    setArmed(false);
  }

  function pickPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPreset(id);
    setKeep({ api: p.api, type: p.type });
    setForm((f) => ({ ...f, name: p.name || f.name, api: p.api, url: p.url || f.url }));
  }

  function startEdit(p: ProviderInfo) {
    setMode({ edit: p });
    const api = apiOf(p);
    setKeep({ api, type: p.type });
    setForm({ name: p.id, api, url: p.baseURL, key: '' });
    setErr('');
    setSaved('');
    setArmed(false);
  }

  function close() {
    setMode('list');
    setErr('');
    setArmed(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !reachable) return;
    const bad = formError(form, !!editing);
    if (bad) return setErr(bad);
    setSaving(true);
    setErr('');
    try {
      const r = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(providerBody(form, keep, !!editing)),
      });
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) return setErr(d?.error || `${rootId} did not save it (${r.status})`);
      // the save answers with the root's provider list, probed: the saved one's reachability
      const s = normalizeProvidersResponse(d);
      const mine = s.providers.find((p) => p.id === form.name.trim());
      setSaved(savedLine(rootId, mine));
      setMode('list');
      await load();
    } catch {
      setErr(`${rootId} did not answer`);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!editing) return;
    if (!armed) return setArmed(true);
    setSaving(true);
    setErr('');
    try {
      const r = await fetch(`${endpoint}/${encodeURIComponent(editing.id)}`, { method: 'DELETE' });
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setArmed(false);
        return setErr(d?.error || `${rootId} did not delete it (${r.status})`);
      }
      setSaved(`${editing.name} removed from ${rootId}`);
      setMode('list');
      setArmed(false);
      await load();
    } catch {
      setErr(`${rootId} did not answer`);
    } finally {
      setSaving(false);
    }
  }

  const unavailable = state && !state.available;
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  return (
    <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="providers-block">
      <h2 className="hd">
        providers{mode === 'list' && <span className="r">kept on {rootId}</span>}
      </h2>

      {!state ? (
        <p className="note pt-3!">loading providers…</p>
      ) : unavailable ? (
        <div>
          <OldNote root={rootId} what="providers" />
        </div>
      ) : mode === 'list' ? (
        <>
          {providers.length > 0 ? (
            <ul className="sv-list" data-testid="providers-list">
              {providers.map((p) => (
                <li
                  key={p.id}
                  data-testid="provider-row"
                  data-provider={p.id}
                  data-reachable={
                    p.reachable === true ? 'yes' : p.reachable === false ? 'no' : 'unknown'
                  }
                >
                  <button type="button" className="sv-open" onClick={() => startEdit(p)}>
                    <span className="sv-r1">
                      <span className="nm">{p.name}</span>
                      {p.env && <span className="sv-tag ok">picked at install</span>}
                      {p.lan && <span className="sv-tag">LAN</span>}
                      <span className={`go ${p.reachable === true ? '' : 'dim'}`}>
                        {p.reachable === true ? (
                          'reachable ✓'
                        ) : p.reachable === false ? (
                          <span className="text-[var(--oz-danger)]">unreachable ✗</span>
                        ) : (
                          'not checked'
                        )}{' '}
                        ›
                      </span>
                    </span>
                    <span className="sv-sub" data-testid="provider-line">
                      {providerLine(rootId, p)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="note pt-3!" data-testid="providers-empty">
              no providers on {rootId} yet
            </p>
          )}
          {saved && (
            <p className="note text-[var(--oz-success)]!" data-testid="provider-saved">
              {saved}
            </p>
          )}
          <div>
            <button
              type="button"
              disabled={!reachable}
              onClick={startAdd}
              className="oz-k ok h-11 w-full justify-start px-3 text-[12px]"
              data-testid="add-provider-btn"
            >
              <LineIcon name="plus" size={13} /> add provider
            </button>
          </div>
        </>
      ) : editing?.env ? (
        // the install provider: read-only (its key and address are the unit's environment)
        <div data-testid="provider-env" className="flex flex-col gap-2.5">
          <div className="sv-r1">
            <b className="font-normal">{editing.name}</b>
            <span className="sv-tag ok ml-auto">picked at install</span>
          </div>
          <div className="sv-sub">{providerLine(rootId, editing)}</div>
          <p className="note" style={{ margin: 0 }}>
            picked at install · set in {rootId}&apos;s start file
          </p>
          <button type="button" className="oz-k" onClick={close} data-testid="provider-close">
            close
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => void submit(e)}
          className="flex flex-col gap-2.5"
          data-testid="provider-form"
        >
          <div className="sv-r1">
            <b className="font-normal">{editing ? `edit ${editing.name}` : 'add provider'}</b>
            <span className="sv-tag ml-auto">kept on {rootId}</span>
          </div>

          {!editing && (
            <>
              <div className="sv-lbl">
                <span>start from</span>
                <span>fills type + url</span>
              </div>
              <div className="oz-chips" data-testid="provider-presets">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={preset === p.id}
                    data-testid={`preset-${p.id}`}
                    onClick={() => pickPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </>
          )}

          <label className="flex flex-col gap-1">
            <span className="sv-lbl">name</span>
            <input
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              disabled={!!editing}
              aria-label="provider name"
              data-testid="provider-name"
              placeholder="openrouter"
              autoCapitalize="off"
              spellCheck={false}
              className="oz-field"
            />
          </label>

          <div className="flex flex-col gap-1">
            <span className="sv-lbl">API type</span>
            <div className="sv-seg" role="group" aria-label="API type">
              {(['openai', 'anthropic'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  aria-pressed={form.api === a}
                  data-testid={`api-${a}`}
                  onClick={() => set({ api: a })}
                >
                  {a}
                  <small>{API_NOTE[a]}</small>
                </button>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="sv-lbl">base url</span>
            <input
              value={form.url}
              onChange={(e) => set({ url: e.target.value })}
              aria-label="provider base url"
              data-testid="provider-url"
              placeholder="https://…"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
              className="oz-field"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="sv-lbl">
              <span>key</span>
              <span>stored on this root only</span>
            </span>
            <input
              type="password"
              value={form.key}
              onChange={(e) => set({ key: e.target.value })}
              aria-label="provider key"
              data-testid="provider-key"
              placeholder={editing ? 'leave blank to keep the current key' : ''}
              autoComplete="off"
              spellCheck={false}
              className="oz-field"
            />
          </label>

          {err && (
            <p
              role="alert"
              className="text-[11px] text-[var(--oz-danger)]"
              data-testid="provider-error"
            >
              {err}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={close}
              className="oz-k h-11"
              data-testid="provider-cancel"
            >
              cancel
            </button>
            <button
              type="submit"
              disabled={saving || !reachable}
              className="oz-k ok h-11"
              data-testid="provider-save"
            >
              {saving ? 'checking…' : 'check & save'}
            </button>
          </div>

          {editing && (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={saving}
              className={`oz-del ${armed ? 'armed' : ''}`}
              data-testid="provider-delete"
            >
              {armed ? 'tap again to delete' : `delete ${editing.name}`}
            </button>
          )}
        </form>
      )}
    </section>
  );
}
