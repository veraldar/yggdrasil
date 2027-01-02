'use client';

/** Add or change one provider of a root (storyboard A4/A5): start-from chips, a name, the API type, a base url, a key; "check & save" (PUT),
 *  and for a saved one "delete" (two taps). Every call goes through /api/roots/<root>/provider — the key travels inside the peer link and is
 *  kept on that root only. */
import { useState } from 'react';
import {
  API_NOTE,
  type ApiType,
  PRESETS,
  apiOf,
  formError,
  providerBody,
  savedLine,
} from '@/lib/provider-form';
import { type ProviderInfo, normalizeProvidersResponse } from '@/lib/providers';

type Form = { name: string; api: ApiType; url: string; key: string };
const BLANK: Form = { name: '', api: 'openai', url: '', key: '' };

export function ProviderEdit({
  rootId,
  reachable,
  editing,
  onSaved,
  onRemoved,
  onCancel,
}: {
  rootId: string;
  reachable: boolean;
  /** null: a new one */
  editing: ProviderInfo | null;
  /** the line that says what was saved */
  onSaved: (said: string) => void | Promise<unknown>;
  onRemoved?: (said: string) => void | Promise<unknown>;
  onCancel: () => void;
}) {
  const endpoint = `/api/roots/${encodeURIComponent(rootId)}/provider`;
  const [preset, setPreset] = useState('');
  const [keep, setKeep] = useState<{ api: ApiType; type: string } | null>(() =>
    editing ? { api: apiOf(editing), type: editing.type } : null
  );
  const [form, setForm] = useState<Form>(() =>
    editing ? { name: editing.id, api: apiOf(editing), url: editing.baseURL, key: '' } : BLANK
  );
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [armed, setArmed] = useState(false);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  function pickPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPreset(id);
    setKeep({ api: p.api, type: p.type });
    setForm((f) => ({ ...f, name: p.name || f.name, api: p.api, url: p.url || f.url }));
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
      await onSaved(savedLine(rootId, mine));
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
      await onRemoved?.(`${editing.name} removed from ${rootId}`);
    } catch {
      setErr(`${rootId} did not answer`);
    } finally {
      setSaving(false);
    }
  }

  return (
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
          onClick={onCancel}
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
  );
}
