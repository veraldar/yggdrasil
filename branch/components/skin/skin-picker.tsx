'use client';

/** The first block of a root's settings page (and of /settings, for home): the skins installed on the home computer, each theme as a card
 *  (the shape of today's world cards), the worn skin's looks as chips (the "head" row: only a skin with two or more), and "none". Choosing calls `PUT /api/roots/<root>/skin` (the hub brain → that root); the root's
 *  brain keeps the choice and reports it in its snapshot (`skin`, `skin_rev`) — nothing is kept on this
 *  device. On the home root's page a skin can also be installed: a registry line (pasted, or picked from
 *  the registry the BRAIN fetched) → `POST /api/skins/install`. An older brain says so in one line. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { skinChanged } from '@/components/skin/skin-provider';
import { ThemeCard, usePackTheme } from '@/components/skin/theme-card';
import { YggTree } from '@/components/ygg';
import { BUILTIN_THEMES } from '@/lib/skin/builtin.gen';
import {
  type SkinChoice,
  type SkinRefusal,
  type SkinThemes,
  type TreeLike,
  refusalKind,
  skinInTree,
  withSkinTheme,
} from '@/lib/skin/choice';
import type { UiSet } from '@/lib/skin/contract/snapshot';
import { manifestOf } from '@/lib/skin/manifest';
import { lookOf, themeOf } from '@/lib/skin/pack';
import { type RegistryLine, noPicks, pickName, picksOf } from '@/lib/skin/registry';
import { usePackSchemes } from '@/lib/skin/schemes';
import { chosenWorld } from '@/lib/worlds';

const listedUi = (x?: string): UiSet | null =>
  x === 'plain' || x === 'soft' || x === 'edge' ? x : null;

/** a set card's height (its 96 px preview, 8 px padding and 1 px border each side) and the row's own 6 px below it */
const SET_ROW_H = 96 + 16 + 2 + 6;

/** the UI set of a pack: its card is drawn in it, and the row's heading names it. `listed` is the library listing's word (both have
 *  their final shape from the first paint); a listing that names none waits for the pack's own manifest: null = not known yet, never
 *  drawn or named as plain. A manifest that cannot be read is plain. */
function useSkinUi(sha: string, listed?: string): UiSet | null {
  const known = listedUi(listed);
  const [ui, setUi] = useState<UiSet | null>(null);
  useEffect(() => {
    if (known) return;
    let live = true;
    void manifestOf(sha).then((m) => live && setUi(m?.ui ?? 'plain'));
    return () => {
      live = false;
    };
  }, [sha, known]);
  return known ?? ui;
}

/** a pack's theme as a card: its own colours (the card carries the theme's tokens), a small mark drawn from them in the pack's UI set (no
 *  tree: that is yggdrasil's), the theme's one line, six swatches and `current` / `kept` */
function PackCard({
  skin,
  sha,
  id,
  ui,
  current,
  kept,
  disabled,
  onPick,
}: {
  skin: string;
  sha: string;
  id: string;
  ui: UiSet | null;
  current: boolean;
  kept: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const t = usePackTheme(sha, id);
  return (
    <ThemeCard
      skin={skin}
      id={id}
      desc={t?.desc || (t ? `${t.scheme} theme` : '')}
      preview={{ src: `/api/skin/${sha}/preview.webp` }}
      ui={ui}
      vars={t?.vars}
      current={current}
      mark={kept ? 'kept' : null}
      disabled={disabled}
      onPick={onPick}
    />
  );
}

/** "as the phone" (stored null): the theme that follows this phone's scheme — drawn split, day | night */
function PhoneCard({
  skin,
  sha,
  day,
  night,
  ui,
  current,
  kept,
  disabled,
  onPick,
}: {
  skin: string;
  sha: string;
  day: string;
  night: string;
  ui: UiSet | null;
  current: boolean;
  kept: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const d = usePackTheme(sha, day);
  const n = usePackTheme(sha, night);
  return (
    <ThemeCard
      skin={skin}
      id="as-the-phone"
      desc={`${day} by day, ${night} by night — follows this phone`}
      preview={{ src: `/api/skin/${sha}/preview.webp` }}
      ui={ui}
      vars={d?.vars}
      halves={d && n ? { day: d.vars, night: n.vars } : undefined}
      current={current}
      mark={kept ? 'kept' : null}
      disabled={disabled}
      onPick={onPick}
    />
  );
}

/** a skin's themes as one sideways row of cards; the row opens on its current card (rev 3.0 K3). `reserve`: the listing named no UI set, so
 *  the cards are not known yet; the row holds a set card's height from the first paint (a plain card's picture is lower than the box that
 *  waits for it), and nothing below moves when the manifest lands */
function CardRow({ children, reserve }: { children: React.ReactNode; reserve: boolean }) {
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
        minHeight: reserve ? SET_ROW_H : undefined,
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
  /** the pack's UI set, as the listing names it */
  ui?: string;
};
/** one skin's row: preview, name, `kind · set`, and its themes as cards (rev 3.2: each skin its own themes). The pack's cards are its
 *  `themes` in order; a pack with a light and a dark theme gets `as the phone` first (stored null). `sel` is the card that is this skin's
 *  choice on the root: `current` in the worn row, `kept` in the others. */
function PackRow({
  s,
  worn,
  look,
  sel,
  disabled,
  onPick,
  onLook,
}: {
  s: Installed;
  worn: boolean;
  /** the look stored for the worn skin on this root ('' = none: its first) */
  look: string;
  /** the stored theme for this skin on this root: an id, or null = as the phone (the pack's rule (a) decides what wears) */
  sel: string | null;
  disabled: boolean;
  onPick: (theme: string | null) => void;
  /** a chip of the head row: wear this skin with that look (its theme stays) */
  onLook: (look: string) => void;
}) {
  const themes = s.themes ?? [];
  const looks = s.looks ?? [];
  const on = lookOf({ looks }, look); // what the stage is drawn with: the stored look, else the pack's first
  const ui = useSkinUi(s.sha256, s.ui);
  const reserve = !listedUi(s.ui);
  const schemes = usePackSchemes(s.sha256, themes, true);
  const day = themes.find((t) => schemes?.[t] === 'light');
  const night = themes.find((t) => schemes?.[t] === 'dark');
  const phone = !!day && !!night;
  // the card that is the choice: the stored id when the pack has it; else the phone card (null or a lost id), else the pack's default
  const chosen =
    sel && themes.includes(sel)
      ? sel
      : phone
        ? 'as-the-phone'
        : (themeOf({ themes, default: s.default ?? undefined }, sel) ?? '');
  const preview = `/api/skin/${s.sha256}/${s.preview || 'preview.webp'}`;
  return (
    <li
      className="prow"
      style={{ minWidth: 0 }}
      data-testid="skin-item"
      data-skin={s.id}
      data-worn={worn ? '' : undefined}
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
            style={{ flex: 'none', objectFit: 'cover', border: '1px solid var(--oz-border)' }}
          />
          <div style={{ minWidth: 0 }}>
            <b data-testid="skin-name">{s.name || s.id}</b>
            <small style={{ display: 'block', opacity: 0.7 }} data-testid="skin-kind">
              {s.kind || ''}
              {ui ? <span data-testid="skin-ui"> · {ui}</span> : null}
              {worn ? <span data-testid="skin-worn"> · worn</span> : null}
            </small>
          </div>
        </div>
        {themes.length === 0 && (
          // a pack with no themes of its own is still wearable: one card, "wear" (as it ships; nothing is stored for it)
          <CardRow reserve={reserve}>
            <ThemeCard
              skin={s.id}
              id="wear"
              desc="no themes of its own — wear it as it is"
              preview={{ src: preview }}
              ui={ui}
              current={worn}
              mark={null}
              disabled={disabled}
              onPick={() => onPick(null)}
            />
          </CardRow>
        )}
        {themes.length > 0 && (
          <CardRow reserve={reserve}>
            {phone && day && night && (
              <PhoneCard
                skin={s.id}
                sha={s.sha256}
                day={day}
                night={night}
                ui={ui}
                current={worn && chosen === 'as-the-phone'}
                kept={!worn && chosen === 'as-the-phone'}
                disabled={disabled}
                onPick={() => onPick(null)}
              />
            )}
            {themes.map((t) => (
              <PackCard
                key={t}
                skin={s.id}
                sha={s.sha256}
                id={t}
                ui={ui}
                current={worn && chosen === t}
                kept={!worn && chosen === t}
                disabled={disabled}
                onPick={() => onPick(t)}
              />
            ))}
          </CardRow>
        )}
        {worn && looks.length > 1 && (
          <div
            data-testid="skin-looks"
            style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}
          >
            <small style={{ opacity: 0.7 }}>head</small>
            {looks.map((l) => (
              <button
                key={l}
                type="button"
                className={l === on ? 'oz-k sm on' : 'oz-k sm'}
                data-testid="skin-look"
                data-look={l}
                aria-pressed={l === on}
                disabled={disabled}
                onClick={() => l !== on && onLook(l)}
              >
                {l}
              </button>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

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
  // the theme each skin keeps on this root ({ "<skin id>": id | null }); yggdrasil's is the world below
  const [kept, setKept] = useState<SkinThemes>({});
  const [world, setWorld] = useState(''); // the root's world: yggdrasil's theme (kept while another skin is worn)
  // a root that picked no world wears the app's: the card on is the world the page wears (as the old world list showed it)
  const [pageWorld, setPageWorld] = useState('');
  useEffect(() => {
    setPageWorld(document.documentElement.getAttribute('data-theme') || '');
  }, [world, rootId]);
  const [rootOld, setRootOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [registry, setRegistry] = useState<{
    available: boolean;
    lines: RegistryLine[];
    reason: string;
  } | null>(null); // null: not read yet
  const [installing, setInstalling] = useState(''); // the pack id of the pick being installed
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
      const here = skinInTree(t, isHome ? null : rootId);
      setCurrent(here.choice);
      setKept(here.themes);
      const r = !isHome ? t.roots?.find((x) => (x.id || x.name) === rootId) : t.home;
      const sk = (r as { skin?: { id?: unknown; theme?: unknown } } | null | undefined)?.skin;
      // the world a root keeps (what /api/roots/<root>/theme saves; a joined root's tree skin lags that by one peer poll), else the one
      // its built-in skin choice names. It stays while another skin is worn: keep-world.
      const own = chosenWorld(
        (r as { theme?: string | null } | null | undefined)?.theme,
        (r as { theme_rev?: number } | null | undefined)?.theme_rev
      );
      const builtin = !sk || sk.id === 'yggdrasil';
      setWorld(
        typeof own === 'string' && own
          ? own
          : builtin && sk && typeof sk.theme === 'string'
            ? sk.theme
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
        .then((d: { available?: boolean; lines?: RegistryLine[]; reason?: string | null }) =>
          setRegistry({
            available: d.available !== false,
            lines: Array.isArray(d.lines) ? d.lines : [],
            reason: d.reason || '',
          })
        )
        .catch(() =>
          setRegistry({ available: true, lines: [], reason: 'the skin list did not load' })
        );
  }, [isHome, loadSkins, loadCurrent]);

  /** one tap on a card of a pack skin: wear that skin in that theme (null = as the phone) on this root; only that skin's entry changes.
   *  A chip of the head row changes the look alone: no `theme` is sent, and the root keeps the one the skin had */
  const wear = async (s: Installed, look: string, theme?: string | null) => {
    if (busy || !reachable) return;
    setBusy(true);
    setErr('');
    setRootOld(false);
    try {
      const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/skin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: s.id, sha256: s.sha256, look: look || null, theme }),
      }).catch(() => null);
      const d = (await r?.json().catch(() => null)) as SkinRefusal | null;
      if (!r) setErr(`${rootName} did not answer`);
      else if (!r.ok) {
        const why = refusalKind(r.status, d);
        if (why === 'old') setRootOld(true);
        else if (why === 'update') setErr(`${rootName} needs an update before it can wear this skin`);
        else setErr(d?.error || `${rootName} did not save it (${r.status})`);
      } else {
        setCurrent((c) => ({
          id: s.id,
          sha256: s.sha256,
          look,
          theme: theme === undefined ? (c?.theme ?? '') : (theme ?? ''),
        }));
        if (theme !== undefined) setKept((k) => withSkinTheme(k, s.id, theme));
        skinChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  /** a theme card: the look stays the worn one; another skin comes up in its first */
  const choose = (s: Installed, theme: string | null) =>
    wear(s, current?.sha256 === s.sha256 ? (current?.look ?? '') : ((s.looks ?? [])[0] ?? ''), theme);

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
      const d = (await r?.json().catch(() => null)) as SkinRefusal | null;
      if (!r) setErr(`${rootName} did not answer`);
      else if (!r.ok) {
        // a brain from before skins has no such route: one plain line, never the status (as a pack choice does)
        if (refusalKind(r.status, d) === 'old') setRootOld(true);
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

  const install = async (l: unknown, pick?: RegistryLine) => {
    if (busy) return;
    setBusy(true);
    setInstalling(pick?.sha256 ?? '');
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
        setNote(pick ? `${pickName(pick)} is installed` : 'installed');
        setLine('');
        await loadSkins();
      }
    } finally {
      setBusy(false);
      setInstalling('');
    }
  };

  const picks = picksOf(registry?.lines ?? [], skins ?? []);
  const none = current === null;
  const off = busy || !reachable;
  // the rows: the worn skin first (`worn`), then the others in the library's order (yggdrasil, the built-in, leads them)
  const packs = (skins ?? []).filter((s) => s.kind !== 'plain' || s.id !== 'yggdrasil');
  const wornPack = packs.find((s) => current?.sha256 === s.sha256) ?? null;
  const yggRow = (
    <li
      key="yggdrasil"
      className="prow"
      style={{ minWidth: 0 }}
      data-testid="skin-builtin"
      data-skin="yggdrasil"
      data-worn={none ? '' : undefined}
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
          <div style={{ minWidth: 0 }}>
            <b data-testid="skin-name">yggdrasil</b>
            <small style={{ display: 'block', opacity: 0.7 }} data-testid="skin-kind">
              built in · plain
              {none ? <span data-testid="skin-worn"> · worn</span> : null}
            </small>
          </div>
        </div>
        <CardRow reserve={false}>
          {BUILTIN_THEMES.map((t) => {
            const on = (world || pageWorld) === t.id;
            return (
              <ThemeCard
                key={t.id}
                skin="yggdrasil"
                id={t.id}
                desc={t.desc}
                builtin
                current={none && on}
                mark={!none && world === t.id ? 'kept' : null}
                disabled={off}
                onPick={() => void chooseWorld(t.id)}
              />
            );
          })}
        </CardRow>
      </div>
    </li>
  );
  const packRows = packs.map((s) => {
    const isWorn = wornPack?.sha256 === s.sha256;
    return {
      worn: isWorn,
      row: (
        <PackRow
          key={s.sha256}
          s={s}
          worn={isWorn}
          look={isWorn ? (current?.look ?? '') : ''}
          sel={isWorn && current ? current.theme || null : (kept[s.id] ?? null)}
          disabled={off}
          onPick={(t) => void choose(s, t)}
          onLook={(l) => void wear(s, l)}
        />
      ),
    };
  });
  const rows = [
    ...(none ? [yggRow] : []),
    ...packRows.filter((x) => x.worn).map((x) => x.row),
    ...(none ? [] : [yggRow]),
    ...packRows.filter((x) => !x.worn).map((x) => x.row),
  ];
  return (
    <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="root-skin-block">
      <h2>skin</h2>
      {!available ? (
        <p className="oz-dim" data-testid="skin-old">
          the home brain is too old for skins
        </p>
      ) : (
        <>
          <ul className="plist" data-testid="skin-list">
            {rows}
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
              {/* a line of its own height from the first paint: the list arrives later (the brain asks GitHub), and nothing below may move */}
              <div
                data-testid="skin-picks"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 44,
                }}
              >
                {skins && picks.length > 0 ? (
                  picks.map((l) => (
                    <button
                      key={l.sha256}
                      type="button"
                      className="oz-k sm"
                      data-testid="skin-registry-pick"
                      data-skin={l.id}
                      disabled={busy}
                      onClick={() => void install(l, l)}
                    >
                      {installing === l.sha256 ? 'installing' : 'install'} {pickName(l)}
                      {l.kind ? <small style={{ opacity: 0.7 }}> · {l.kind}</small> : null}
                    </button>
                  ))
                ) : (
                  <span className="oz-dim" data-testid="skin-no-picks">
                    {noPicks(skins ? registry : null)}
                  </span>
                )}
              </div>
              {picks.length > 0 && registry?.reason && (
                <p className="oz-dim" data-testid="skin-registry-reason">
                  {registry.reason}
                </p>
              )}
              {note && (
                <p className="oz-dim" role="status" data-testid="skin-note">
                  {note}
                </p>
              )}
              <details data-testid="skin-other">
                <summary className="cursor-pointer text-[11px] text-[var(--oz-dim)]">
                  other skin…
                </summary>
                <textarea
                  value={line}
                  onChange={(e) => setLine(e.target.value)}
                  placeholder='a registry line: {"id":"…","repo":"…","commit":"…","sha256":"…"}'
                  aria-label="registry line"
                  data-testid="skin-line"
                  rows={2}
                  className="oz-ta"
                  style={{ width: '100%', marginTop: 6 }}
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
              </details>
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
