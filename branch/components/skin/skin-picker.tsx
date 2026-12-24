'use client';

/** The first block of a root's settings page (and of /settings, for home): the skins installed on the home computer, each theme as a card
 *  (the shape of today's world cards), the looks as chips, and "none". Choosing calls `PUT /api/roots/<root>/skin` (the hub brain → that root); the root's
 *  brain keeps the choice and reports it in its snapshot (`skin`, `skin_rev`) — nothing is kept on this
 *  device. On the home root's page a skin can also be installed: a registry line (pasted, or picked from
 *  the registry the BRAIN fetched) → `POST /api/skins/install`. An older brain says so in one line. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { skinChanged } from '@/components/skin/skin-provider';
import { ThemeCard, usePackTheme } from '@/components/skin/theme-card';
import { YggTree } from '@/components/ygg';
import { BUILTIN_THEMES } from '@/lib/skin/builtin.gen';
import { type SkinChoice, type TreeLike, skinInTree } from '@/lib/skin/choice';
import { manifestOf } from '@/lib/skin/manifest';
import { themeOf } from '@/lib/skin/pack';
import { chosenWorld } from '@/lib/worlds';

/** the UI set the pack names (`ui` in its skin.json, addendum 14): read from the pack itself, shown as one more word */
function UiSetWord({ sha }: { sha: string }) {
  const [ui, setUi] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void manifestOf(sha).then((m) => live && setUi(m?.ui ?? null));
    return () => {
      live = false;
    };
  }, [sha]);
  return ui ? <span data-testid="skin-ui"> · {ui}</span> : null;
}

/** a pack's theme as a card: the pack's own preview, the theme's own colours and one line (hooks cannot sit in a map) */
function PackCard({
  skin,
  sha,
  id,
  preview,
  current,
  disabled,
  onPick,
}: {
  skin: string;
  sha: string;
  id: string;
  preview: string;
  current: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const t = usePackTheme(sha, id);
  return (
    <ThemeCard
      skin={skin}
      id={id}
      desc={t?.desc || (t ? `${t.scheme} theme` : '')}
      preview={{ src: preview }}
      vars={t?.vars}
      current={current}
      disabled={disabled}
      onPick={onPick}
    />
  );
}

/** a skin's themes as one sideways row of cards; the row opens on its current card (rev 3.0 K3) */
function CardRow({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const cur = row.querySelector<HTMLElement>('[aria-pressed="true"]');
    // once, when the current card is known: scroll the row (never the page) so that card is in view
    if (!opened && cur) {
      row.scrollLeft = Math.max(0, cur.offsetLeft - row.offsetLeft - 12);
      setOpened(true);
    }
  });
  return (
    <div
      ref={ref}
      data-testid="theme-row"
      style={{
        display: 'flex',
        gap: 8,
        overflowX: 'auto',
        marginTop: 8,
        paddingBottom: 6,
        scrollSnapType: 'x proximity',
        position: 'relative',
      }}
    >
      {children}
    </div>
  );
}

type Installed = {
  id: string;
  sha256: string;
  kind?: string;
  name?: string;
  version?: string;
  looks?: string[];
  themes?: string[];
  default?: string | null;
  slots?: string[];
  preview?: string;
};
type RegistryLine = {
  id?: string;
  repo?: string;
  commit?: string;
  sha256?: string;
  kind?: string;
  looks?: string[];
};

export function SkinPicker({
  rootId,
  rootName,
  isHome,
  reachable,
  onWorld,
}: {
  rootId: string;
  rootName: string;
  isHome: boolean;
  reachable: boolean;
  /** a world (yggdrasil's own theme) was worn on this root: the page dresses itself at once */
  onWorld?: (w: string) => void;
}) {
  const [skins, setSkins] = useState<Installed[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [current, setCurrent] = useState<SkinChoice | null | undefined>(undefined); // undefined: not heard yet
  const [world, setWorld] = useState(''); // the root's world: yggdrasil's theme (also the fallback of any other skin)
  // a root that picked no world wears the app's: the chip on is the world the page wears (as the old world list showed it)
  const [pageWorld, setPageWorld] = useState('');
  useEffect(() => {
    setPageWorld(document.documentElement.getAttribute('data-theme') || '');
  }, [world, rootId]);
  const [rootOld, setRootOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [registry, setRegistry] = useState<RegistryLine[]>([]);
  const [line, setLine] = useState('');
  const [note, setNote] = useState('');

  const loadSkins = useCallback(async () => {
    const r = await fetch('/api/skins', { cache: 'no-store' }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as {
      available?: boolean;
      skins?: Installed[];
    } | null;
    if (!d) return;
    setAvailable(d.available !== false);
    setSkins(Array.isArray(d.skins) ? d.skins : []);
  }, []);
  const loadCurrent = useCallback(async () => {
    const r = await fetch('/api/roots', { cache: 'no-store' }).catch(() => null);
    const t = (await r?.json().catch(() => null)) as TreeLike | null;
    if (t) {
      setCurrent(skinInTree(t, isHome ? null : rootId).choice);
      const r = !isHome ? t.roots?.find((x) => (x.id || x.name) === rootId) : t.home;
      const sk = (r as { skin?: { id?: unknown; theme?: unknown } } | null | undefined)?.skin;
      // the world a root wears when it has no pack: its own `theme` word (what /api/roots/<root>/theme saves; a joined
      // root's tree skin lags that by one peer poll), else the one its built-in skin choice names
      const own = chosenWorld(
        (r as { theme?: string | null } | null | undefined)?.theme,
        (r as { theme_rev?: number } | null | undefined)?.theme_rev
      );
      const builtin = !sk || sk.id === 'yggdrasil';
      setWorld(
        builtin
          ? typeof own === 'string' && own
            ? own
            : sk && typeof sk.theme === 'string'
              ? sk.theme
              : ''
          : ''
      );
    }
  }, [rootId, isHome]);

  useEffect(() => {
    void loadSkins();
    void loadCurrent();
    if (isHome)
      void fetch('/api/skins/registry', { cache: 'no-store' })
        .then((r) => r.json())
        .then((d: { lines?: RegistryLine[] }) => setRegistry(Array.isArray(d.lines) ? d.lines : []))
        .catch(() => {});
  }, [isHome, loadSkins, loadCurrent]);

  /** one choice; null = none */
  const choose = async (s: Installed | null, look = '', theme = '') => {
    if (busy || !reachable) return;
    setBusy(true);
    setErr('');
    setRootOld(false);
    try {
      const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/skin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          s
            ? { id: s.id, sha256: s.sha256, look: look || null, theme: theme || null }
            : { id: null }
        ),
      }).catch(() => null);
      const d = (await r?.json().catch(() => null)) as {
        error?: string;
        outdated?: boolean;
      } | null;
      if (!r) setErr(`${rootName} did not answer`);
      else if (!r.ok) {
        if (r.status === 404 || r.status === 409 || d?.outdated) setRootOld(true);
        else setErr(d?.error || `${rootName} did not save it (${r.status})`);
      } else {
        setCurrent(s ? { id: s.id, sha256: s.sha256, look, theme } : null);
        skinChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  /** yggdrasil's own themes are the root's worlds: `{id:'yggdrasil', theme}` (the brain keeps it as the root's theme) */
  const chooseWorld = async (w: string) => {
    if (busy || !reachable) return;
    setBusy(true);
    setErr('');
    setRootOld(false);
    try {
      const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/skin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'yggdrasil', theme: w }),
      }).catch(() => null);
      const d = (await r?.json().catch(() => null)) as {
        error?: string;
        outdated?: boolean;
      } | null;
      if (!r) setErr(`${rootName} did not answer`);
      else if (!r.ok) {
        // a brain from before skins has no such route: one plain line, never the status (as a pack choice does)
        if (r.status === 404 || r.status === 409 || d?.outdated) setRootOld(true);
        else setErr(d?.error || `${rootName} did not save it (${r.status})`);
      } else {
        // the hub's tree takes `theme_rev` from this route at once (the skin route leaves it to the next poll): the root list's tile
        // follows without waiting, as the world picker's own route always made it
        await fetch(`/api/roots/${encodeURIComponent(rootId)}/theme`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: w }),
        }).catch(() => null);
        setCurrent(null);
        setWorld(w);
        onWorld?.(w);
        skinChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const install = async (l: unknown) => {
    if (busy) return;
    setBusy(true);
    setErr('');
    setNote('');
    try {
      const r = await fetch('/api/skins/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ line: l }),
      }).catch(() => null);
      const d = (await r?.json().catch(() => null)) as { error?: string } | null;
      if (!r) setErr('the home computer did not answer');
      else if (!r.ok) setErr(d?.error || `install failed (${r.status})`);
      else {
        setNote('installed');
        setLine('');
        await loadSkins();
      }
    } finally {
      setBusy(false);
    }
  };

  const none = current === null;
  return (
    <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="root-skin-block">
      <h2>skin and theme</h2>
      {!available ? (
        <p className="oz-dim" data-testid="skin-old">
          the home brain is too old for skins
        </p>
      ) : (
        <>
          <ul className="plist" data-testid="skin-list">
            <li
              className="prow"
              style={{ minWidth: 0 }}
              data-testid="skin-builtin"
              data-skin="yggdrasil"
            >
              <div style={{ minWidth: 0, width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span
                    className="oz-ygg block"
                    data-testid="skin-row-preview"
                    style={{ width: 48, flex: 'none', border: '1px solid var(--oz-border)' }}
                  >
                    <YggTree />
                  </span>
                  <button
                    type="button"
                    className="oz-k bar"
                    data-testid="skin-none"
                    aria-pressed={none}
                    disabled={busy || !reachable}
                    onClick={() => void choose(null)}
                  >
                    <span className="truncate">yggdrasil · built in · plain{none ? ' ●' : ''}</span>
                  </button>
                </div>
                <CardRow>
                  {BUILTIN_THEMES.map((t) => (
                    <ThemeCard
                      key={t.id}
                      skin="yggdrasil"
                      id={t.id}
                      desc={t.desc}
                      builtin
                      current={none && (world || pageWorld) === t.id}
                      disabled={busy || !reachable}
                      onPick={() => void chooseWorld(t.id)}
                    />
                  ))}
                </CardRow>
              </div>
            </li>
            {(skins ?? [])
              .filter((s) => s.kind !== 'plain' || s.id !== 'yggdrasil')
              .map((s) => {
                const worn = current?.sha256 === s.sha256;
                const looks = s.looks ?? [];
                const themes = s.themes ?? [];
                // a stored theme the pack does not have (e.g. an id it renamed) is worn as its default: the default card is current (spec §6)
                const wornTheme = worn
                  ? (themeOf({ themes, default: s.default ?? undefined }, current?.theme) ?? '')
                  : '';
                const preview = `/api/skin/${s.sha256}/${s.preview || 'preview.webp'}`;
                return (
                  <li
                    key={s.sha256}
                    className="prow"
                    style={{ minWidth: 0 }}
                    data-testid="skin-item"
                    data-skin={s.id}
                  >
                    <div style={{ minWidth: 0, width: '100%' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={preview}
                          alt=""
                          width={48}
                          height={32}
                          loading="lazy"
                          data-testid="skin-row-preview"
                          style={{
                            flex: 'none',
                            objectFit: 'cover',
                            border: '1px solid var(--oz-border)',
                          }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <b>
                            {s.name || s.id}
                            {worn ? ' ●' : ''}
                          </b>
                          <small style={{ display: 'block', opacity: 0.7 }}>
                            {s.kind || ''}
                            <UiSetWord sha={s.sha256} />
                          </small>
                        </div>
                      </div>
                      <span className="oz-chips" style={{ marginTop: 6 }}>
                        {looks.map((l, i) => (
                          <button
                            key={l}
                            type="button"
                            data-testid="skin-look"
                            data-skin={s.id}
                            data-look={l}
                            aria-pressed={
                              worn && (current?.look === l || (!current?.look && i === 0))
                            }
                            disabled={busy || !reachable}
                            onClick={() => void choose(s, l, wornTheme)}
                          >
                            {l}
                          </button>
                        ))}
                        {looks.length === 0 && (
                          <button
                            type="button"
                            data-testid="skin-look"
                            data-skin={s.id}
                            data-look=""
                            aria-pressed={worn}
                            disabled={busy || !reachable}
                            onClick={() => void choose(s, '', wornTheme)}
                          >
                            wear
                          </button>
                        )}
                      </span>
                      {themes.length > 0 && (
                        <CardRow>
                          {themes.map((t) => (
                            <PackCard
                              key={t}
                              skin={s.id}
                              sha={s.sha256}
                              id={t}
                              preview={preview}
                              current={worn && wornTheme === t}
                              disabled={busy || !reachable}
                              onPick={() =>
                                void choose(s, worn ? (current?.look ?? '') : (looks[0] ?? ''), t)
                              }
                            />
                          ))}
                        </CardRow>
                      )}
                    </div>
                  </li>
                );
              })}
            {skins && skins.length === 0 && (
              <li className="prow oz-dim">no skin is installed on the home computer</li>
            )}
          </ul>
          {rootOld && (
            <p className="oz-dim" data-testid="skin-root-old">
              this root&apos;s brain is too old for skins
            </p>
          )}
          {isHome && (
            <div data-testid="skin-install" style={{ marginTop: 10 }}>
              {registry.length > 0 && (
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                  {registry
                    .filter((l) => !(skins ?? []).some((s) => s.sha256 === l.sha256))
                    .map((l) => (
                      <button
                        key={`${l.id}-${l.commit}`}
                        type="button"
                        className="oz-k sm"
                        data-testid="skin-registry-pick"
                        disabled={busy}
                        onClick={() => void install(l)}
                      >
                        install {l.id}
                      </button>
                    ))}
                </span>
              )}
              <textarea
                value={line}
                onChange={(e) => setLine(e.target.value)}
                placeholder='a registry line: {"id":"…","repo":"…","commit":"…","sha256":"…"}'
                aria-label="registry line"
                data-testid="skin-line"
                rows={2}
                className="oz-ta"
                style={{ width: '100%' }}
              />
              <button
                type="button"
                className="oz-k sm"
                data-testid="skin-install-go"
                disabled={busy || !line.trim()}
                onClick={() => void install(line)}
              >
                install
              </button>
              {note && <span className="oz-dim"> {note}</span>}
            </div>
          )}
        </>
      )}
      {err && (
        <p className="oz-dim" role="alert" data-testid="skin-err">
          {err}
        </p>
      )}
    </section>
  );
}
