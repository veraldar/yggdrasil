'use client';

/** /roots/[root]/settings — one computer's settings, opened the way /settings opens from the
 *  home screen: a tap on the computer's name at the top of its own page (/roots/[root]), and
 *  `back` returns there. The /settings page's own header and blocks, scoped to that computer:
 *    world          the app's world list (components/world-picker), saved ON that computer
 *                   (each computer keeps its own); the home root's world is the app's
 *    harnesses ›    /roots/<root>/harnesses — what runs a session there (and root's providers)
 *    roles ›        /roots/<root>/roles — every role, the full editor
 *    models         which model does which job here (a tap: /roots/<root>/models/<use>), the voices too
 *    this computer  state, system, cpu, memory, models, joined
 *    remove         (not the home root; works while it is off too)
 *  A computer that is off keeps what home last knew of it, greyed and read-only. A save a
 *  computer cannot take says so in one line, never a bare error: a computer whose brain is
 *  older than the setting reads "<name> needs an update for this" (lib/root-outdated), and the
 *  pick goes back to what it was. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MainBlock } from '@/components/app/main-block';
import { AppsBlock } from '@/components/apps/apps-block';
import { ModelsBlock } from '@/components/models-block';
import { IncognitoMark } from '@/components/perms/incognito';
import { PermsRow } from '@/components/perms/perms-row';
import { useRootIdentity } from '@/components/root-identity';
import { HOME_ROOT_KEY } from '@/components/roots-sheet';
import { SkinPicker } from '@/components/skin/skin-picker';
import { useSkinScope } from '@/components/skin/skin-provider';
import { useTrunkMode } from '@/lib/auth-mode';
import { ROOTS_PATH } from '@/lib/home-path';
import { usePinState } from '@/lib/pinned';
import { proxySlug } from '@/lib/root-switch';
import {
  type WorldId,
  cacheRootTheme,
  cachedRootTheme,
  chosenWorld,
  useScopedTheme,
} from '@/lib/worlds';

const POLL_MS = 5000;

type RootSettingsResp = {
  root: string;
  home?: boolean;
  reachable?: boolean;
  seen?: number | null;
  theme?: string | null;
  theme_rev?: number;
  hardware?: {
    os?: string | null;
    arch?: string | null;
    cpus?: number | null;
    mem_gb?: number | null;
  };
  models?: string[];
  has_model?: boolean;
  joined_at?: string | null;
};

/** Provider presets from root/install/model-step.sh:19-33 (same choices and words). */
const MODEL_PRESETS = [
  {
    id: 'zai',
    label: 'Z AI',
    url: 'https://api.z.ai/api/anthropic',
    style: 'anthropic' as const,
    model: 'glm-5.3-flash',
    models: ['glm-5.3-flash', 'glm-5.3', 'glm-5.2'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    style: 'openai' as const,
    model: 'openai/gpt-4o-mini',
    models: [] as string[],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    url: 'https://api.anthropic.com',
    style: 'anthropic' as const,
    model: 'claude-opus-5-6', // not fable: a root runs non-stop on this pick (owner paused the fable switch 12-21)
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    url: 'https://api.openai.com/v1',
    style: 'openai' as const,
    model: 'gpt-4o-mini',
    models: [] as string[],
  },
  {
    id: 'other',
    label: 'Other',
    url: '',
    style: 'openai' as const,
    model: '',
    models: [] as string[],
  },
] as const;

type ProviderId = (typeof MODEL_PRESETS)[number]['id'] | `same:${string}`;

const msOf = (t?: number | null) => (!t ? 0 : t < 1e12 ? t * 1000 : t);

function fmtJoined(iso?: string | null): string {
  if (!iso) return '';
  const m = Date.parse(iso);
  if (!Number.isFinite(m)) return '';
  return new Date(m).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export default function RootSettingsPage(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <RootSettings key={root} rootId={root} />;
}

function RootSettings({ rootId }: { rootId: string }) {
  const router = useRouter();
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const { setTheme: setHomeTheme } = useTheme();
  // next-themes only knows the stored theme after mount — no "current" marker before
  const [settings, setSettings] = useState<RootSettingsResp | null>(null);
  const [cachedHome, setCachedHome] = useState('');
  const [busy, setBusy] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [saveErr, setSaveErr] = useState('');
  // v1 trunk-only model form (§4.1 item 13, §5.6 F7): disabled unless pin state is "end to end"
  const trunk = useTrunkMode();
  const pin = usePinState().state;
  const [otherRoots, setOtherRoots] = useState<string[]>([]);
  const [provider, setProvider] = useState<ProviderId>('zai');
  const [mUrl, setMUrl] = useState<string>(MODEL_PRESETS[0].url);
  const [mStyle, setMStyle] = useState<'openai' | 'anthropic'>(MODEL_PRESETS[0].style);
  const [mModel, setMModel] = useState<string>(MODEL_PRESETS[0].model);
  const [mKey, setMKey] = useState('');
  const [modelBusy, setModelBusy] = useState(false);
  const [modelSaved, setModelSaved] = useState('');

  useEffect(() => {
    if (!trunk) return;
    void fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (d: { home?: { name?: string }; roots?: Array<{ name?: string; id?: string }> } | null) => {
          if (!d) return;
          const names: string[] = [];
          if (d.home?.name && d.home.name !== rootId) names.push(d.home.name);
          for (const x of d.roots ?? []) {
            const n = x.name || x.id || '';
            if (n && n !== rootId && !names.includes(n)) names.push(n);
          }
          setOtherRoots(names);
        }
      )
      .catch(() => {});
  }, [trunk, rootId]);

  useEffect(() => {
    try {
      setCachedHome(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
  }, []);
  const isHome = settings ? settings.home === true : !!cachedHome && cachedHome === rootId;
  // the home root is always here; another computer is on once it says so
  const reachable = isHome ? true : (settings?.reachable ?? false);

  // this computer's own world: only one picked for it (paint cache first — the server's word at
  // load, seeded by app/roots/[root]/layout.tsx — server always wins); null = none picked → the
  // page wears the app's world. Home's world IS the app's. undefined until the first layout
  // effect: the pre-paint's world stays (lib/worlds.ts useScopedTheme)
  const [world, setWorld] = useState<WorldId | null | undefined>(undefined);
  useLayoutEffect(() => {
    setWorld(isHome ? null : cachedRootTheme(rootId));
  }, [rootId, isHome]);
  useScopedTheme(world);
  // the skin this page wears is this root's (theme, words): home's own, or the computer's
  useSkinScope(isHome ? null : rootId);

  // bumped by every save: an answer that left before it must not paint over it
  const editSeq = useRef(0);
  const loadInFlight = useRef(false);
  const load = useCallback(async () => {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    const seq = editSeq.current;
    try {
      const r = await fetch(`/api/roots/${enc}/settings`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
      }).catch(() => null);
      if (!r?.ok) return;
      const s = (await r.json().catch(() => null)) as RootSettingsResp | null;
      if (!s || seq !== editSeq.current) return;
      setSettings(s);
      if (s.home) {
        // home's world is the app's: one picked for it (on another phone too) is adopted
        const hw = chosenWorld(s.theme, s.theme_rev);
        if (hw) setHomeTheme(hw);
      } else {
        const w = chosenWorld(s.theme, s.theme_rev);
        setWorld(w);
        cacheRootTheme(rootId, w);
      }
    } finally {
      loadInFlight.current = false;
    }
  }, [enc, rootId, setHomeTheme]);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const onVis = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  /** one save: the brain's own line when it refuses (`error`), else the answer */
  async function put<T>(path: string, body: unknown): Promise<T | null> {
    setSaveErr('');
    editSeq.current += 1;
    try {
      const r = await fetch(`/api/roots/${enc}/${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
      if (!r.ok) {
        setSaveErr(d?.error || `${rootName} did not save it (${r.status})`);
        return null;
      }
      return d ?? ({} as T);
    } catch {
      setSaveErr(`${rootName} did not answer`);
      return null;
    } finally {
      editSeq.current += 1;
    }
  }

  const pickProvider = (id: ProviderId) => {
    setProvider(id);
    setModelSaved('');
    if (id.startsWith('same:')) return;
    const p = MODEL_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setMUrl(p.url);
    setMStyle(p.style);
    setMModel(p.model);
  };

  const saveModel = async () => {
    if (modelBusy || !reachable || pin !== 'pinned') return;
    setModelBusy(true);
    setModelSaved('');
    setSaveErr('');
    try {
      const body = provider.startsWith('same:')
        ? { same_as: provider.slice(5) }
        : {
            base_url: mUrl.trim(),
            style: mStyle,
            model: mModel.trim(),
            api_key: mKey,
            ...(MODEL_PRESETS.find((x) => x.id === provider)?.models.length
              ? { models: MODEL_PRESETS.find((x) => x.id === provider)!.models.join(',') }
              : {}),
          };
      const d = await put<{ ok?: boolean; model?: string; restarting?: boolean }>('model', body);
      if (d) {
        setMKey('');
        setModelSaved(`saved ${d.model || mModel} — restarting brain…`);
      }
    } finally {
      setModelBusy(false);
    }
  };

  const removeThisRoot = async () => {
    if (busy) return;
    setBusy(true);
    setSaveErr('');
    try {
      const r = await fetch(`/api/roots/${enc}/remove`, { method: 'POST' });
      if (!r.ok) return setSaveErr(`${rootName} was not removed (${r.status})`);
      router.push(ROOTS_PATH);
    } catch {
      setSaveErr(`${rootName} was not removed`);
    } finally {
      setBusy(false);
    }
  };

  const hw = settings?.hardware ?? {};
  const seenMs = msOf(settings?.seen);
  const stateText = reachable ? 'on' : seenMs ? `last seen ${ago(seenMs)}` : 'off';

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="root-settings"
      data-root={rootId}
      data-root-theme={world ?? undefined}
      data-reachable={reachable ? 'on' : 'off'}
    >
      {/* the header: the title only — no roots key, no back key, no ⋮ (back is the phone's) */}
      <header className="oz-head oz-head2" data-testid="settings-head">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="settings-title">
          <IncognitoMark root={rootId} label={rootName} />
          settings
          <span className="text-[var(--oz-dim)]">
            {' '}
            · <span className="uppercase">{rootName}</span>
          </span>
        </h1>
      </header>

      {/* a root's look: the first block (rev 3.0) — one row per installed skin, its themes as cards (today's world cards' shape); a card
          wears skin + theme on this root at once. yggdrasil's cards are this root's worlds (the old theme block is gone). */}
      <SkinPicker
        rootId={rootId}
        rootName={rootName}
        isHome={isHome}
        reachable={reachable}
        onWorld={(w) => {
          if (isHome) setHomeTheme(w);
          else {
            setWorld(w as WorldId);
            cacheRootTheme(rootId, w as WorldId);
          }
        }}
      />

      {saveErr && (
        <p
          role="alert"
          className="pb-2 text-[11px] text-[var(--oz-danger)]"
          data-testid="save-error"
        >
          {saveErr}
        </p>
      )}

      {/* which model does which job here, the voices included (the block waits to know whose page this is) */}
      {(settings || cachedHome) && (
        <ModelsBlock
          rootId={rootId}
          slug={hs}
          rootName={rootName}
          homeName={isHome ? rootName : cachedHome}
          isHome={isHome}
          reachable={reachable || !settings}
        />
      )}

      {/* v1 model form (§4.1 item 13, §5.6 F7): shown in trunk mode when the root has no model;
          disabled unless the pinned channel is "end to end" so the key never crosses unpinned TLS */}
      {trunk &&
        settings &&
        (settings.has_model === false || !(settings.models && settings.models.length > 0)) && (
          <section
            className={`oz-blk ${reachable ? '' : 'oz-gone'}`}
            data-testid="root-model-block"
            data-pin-state={pin}
          >
            <h2>set a model</h2>
            {pin !== 'pinned' && (
              <p className="mb-2 text-[11px] text-[var(--oz-dim)]" data-testid="model-pin-guard">
                disabled until the channel is end to end
              </p>
            )}
            <div className="oz-chips mb-2.5">
              {MODEL_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={pin !== 'pinned' || !reachable || modelBusy}
                  aria-pressed={provider === p.id}
                  data-testid={`model-provider-${p.id}`}
                  onClick={() => pickProvider(p.id)}
                >
                  {p.label}
                </button>
              ))}
              {otherRoots.map((r) => (
                <button
                  key={`same:${r}`}
                  type="button"
                  disabled={pin !== 'pinned' || !reachable || modelBusy}
                  aria-pressed={provider === `same:${r}`}
                  data-testid={`model-provider-same-${r}`}
                  onClick={() => pickProvider(`same:${r}`)}
                >
                  same as {r}
                </button>
              ))}
            </div>
            {!provider.startsWith('same:') && (
              <div className="flex flex-col gap-2">
                {provider === 'other' && (
                  <>
                    <input
                      value={mUrl}
                      onChange={(e) => setMUrl(e.target.value)}
                      disabled={pin !== 'pinned' || !reachable || modelBusy}
                      placeholder="https://…"
                      aria-label="Provider address"
                      data-testid="model-url"
                      className="oz-field"
                    />
                    <div className="oz-chips">
                      {(['openai', 'anthropic'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={pin !== 'pinned' || !reachable || modelBusy}
                          aria-pressed={mStyle === st}
                          data-testid={`model-style-${st}`}
                          onClick={() => setMStyle(st)}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <input
                  value={mModel}
                  onChange={(e) => setMModel(e.target.value)}
                  disabled={pin !== 'pinned' || !reachable || modelBusy}
                  placeholder="model name"
                  aria-label="Model"
                  data-testid="model-name"
                  className="oz-field"
                />
                <input
                  type="password"
                  autoComplete="off"
                  value={mKey}
                  onChange={(e) => setMKey(e.target.value)}
                  disabled={pin !== 'pinned' || !reachable || modelBusy}
                  placeholder={
                    provider === 'other' ? 'API key (optional on local network)' : 'API key'
                  }
                  aria-label="API key"
                  data-testid="model-key"
                  className="oz-field"
                />
              </div>
            )}
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                disabled={
                  pin !== 'pinned' ||
                  !reachable ||
                  modelBusy ||
                  (!provider.startsWith('same:') && (!mModel.trim() || !mUrl.trim()))
                }
                data-testid="model-save"
                className="oz-k ok px-3"
                onClick={() => void saveModel()}
              >
                {modelBusy ? 'saving…' : 'save model'}
              </button>
              {modelSaved && (
                <span className="text-[11px] text-[var(--oz-success)]" data-testid="model-saved">
                  {modelSaved}
                </span>
              )}
            </div>
          </section>
        )}

      {/* Settings v2: the two rows behind which the roles, the harnesses and the providers live
          (storyboard H1/T1/…: the same two rows on every root) */}
      <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="root-rows-block">
        <ul className="plist">
          <li className="prow">
            <Link href={`/roots/${hs}/harnesses`} data-testid="harnesses-link" className="oz-k bar">
              <span className="truncate">harnesses ›</span>
            </Link>
          </li>
          <li className="prow">
            <Link href={`/roots/${hs}/roles`} data-testid="roles-link" className="oz-k bar">
              <span className="truncate">roles ›</span>
            </Link>
          </li>
          <li className="prow">
            <PermsRow root={rootId} slug={hs} />
          </li>
        </ul>
      </section>

      {/* this computer */}
      <section className="oz-blk" data-testid="root-info-block">
        <h2>this host</h2>
        <ul className="oz-kv">
          <li>
            <span>state</span>
            <span
              data-testid="roots-state"
              style={{ color: reachable ? 'var(--oz-success)' : 'var(--oz-dim)' }}
            >
              {settings || isHome ? stateText : '…'}
            </span>
            <span />
          </li>
          {(hw.os || hw.arch) && (
            <li>
              <span>system</span>
              <span>{[hw.os, hw.arch].filter(Boolean).join(' · ')}</span>
              <span />
            </li>
          )}
          {hw.cpus ? (
            <li>
              <span>cpu</span>
              <span>{hw.cpus}</span>
              <span />
            </li>
          ) : null}
          {hw.mem_gb ? (
            <li>
              <span>memory</span>
              <span>{hw.mem_gb} GB</span>
              <span />
            </li>
          ) : null}
          {settings?.models && settings.models.length > 0 && (
            <li>
              <span>models</span>
              <span className="break-words">{settings.models.join(' · ')}</span>
              <span />
            </li>
          )}
          {!isHome && settings?.joined_at && (
            <li>
              <span>joined</span>
              <span>{fmtJoined(settings.joined_at)}</span>
              <span />
            </li>
          )}
        </ul>
      </section>

      <AppsBlock root={rootId} label={rootName} slug={hs} reachable={reachable} />

      {/* MAIN's own session settings (rev 3.1 P5): this root's MAIN — home's is `main`, another root's is its proxy `main-<root>` */}
      {(isHome || settings || cachedHome) && (
        <MainBlock
          key={rootName}
          root={rootId}
          name={rootName}
          slug={isHome ? 'main' : proxySlug(rootName)} // home titles it by the name it wears, not its id (12-26 sigyn)
          gone={!reachable}
        />
      )}

      {/* remove: another computer only (works while it is off too) */}
      {!isHome && (settings || cachedHome) && (
        <section className="oz-blk danger" data-testid="root-danger-block">
          {askRemove ? (
            <div
              className="flex flex-col gap-2"
              role="alertdialog"
              aria-label={`Remove ${rootName}?`}
            >
              <p className="text-[12.5px]">Remove {rootName}?</p>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  className="oz-k red flex-1"
                  disabled={busy}
                  data-testid="root-remove"
                  onClick={() => void removeThisRoot()}
                >
                  Remove
                </button>
                <button
                  type="button"
                  className="oz-k flex-1"
                  data-testid="root-keep"
                  onClick={() => setAskRemove(false)}
                >
                  Keep
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                className="oz-k red h-11 w-full"
                data-testid="root-remove-btn"
                onClick={() => setAskRemove(true)}
              >
                remove {rootName}
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
