'use client';

/** A root's skin on its tile of the root list (addendum 14, R): every tile wears ITS root's skin — its UI set and its theme —
 *  while the page wears the home root's. The theme is the pack's data file, validated like the page's (cleanTheme) and put
 *  on the tile itself as custom properties; the set is the app's own shapes (styles/brand.css, `data-tile-ui`). Mochi's
 *  face (`home` stage, T) is one more small figure on the tile; a figure that fails leaves the tile in its set and colours (U).
 *  A skin that does not load (or a root with none: the built-in) is no tile skin: that tile is today's row. */
import { useEffect, useMemo, useState } from 'react';
import type { Worn } from '@/components/skin/skin-provider';
import { SkinFigure } from '@/components/skin/skin-stage';
import { type SkinChoice, readSkinChoice } from '@/lib/skin/choice';
import {
  forgetThemeText,
  keepThemeText,
  manifestOf,
  peekManifest,
  peekThemeText,
  wasRefused,
} from '@/lib/skin/manifest';
import {
  type Manifest,
  type ThemeLook,
  type UiSet,
  cleanTheme,
  hasSlot,
  lookOf,
  themeOf,
} from '@/lib/skin/pack';
import { useDeviceScheme, usePackSchemes } from '@/lib/skin/schemes';
import { buildSnapshot } from '@/lib/skin/snapshot';

export type TileSkin = {
  choice: SkinChoice;
  manifest: Manifest;
  ui: UiSet;
  /** the theme's tokens as inline custom properties (`--oz-*`, `color-scheme`); {} when the skin has none */
  vars: React.CSSProperties;
  /** a Worn for the figure: the same pack, this root's look */
  worn: Worn;
};

/** themes verified by a fetch of this page load (null: the host refused it) */
const themes = new Map<string, ThemeLook | null>();
/** a theme this device kept from an earlier look (sync); never memoised as verified, and null once the host has refused it */
function peekTheme(sha: string, id: string): ThemeLook | null {
  const key = `${sha}/${id}`;
  if (themes.has(key)) return themes.get(key) ?? null;
  const text = peekThemeText(key);
  if (!text) return null;
  try {
    return cleanTheme(JSON.parse(text), id);
  } catch {
    return null;
  }
}
async function themeJson(sha: string, id: string): Promise<ThemeLook | null> {
  const key = `${sha}/${id}`;
  if (themes.has(key)) return themes.get(key) ?? null;
  try {
    const r = await fetch(`/api/skin/${sha}/themes/${id}.json`, {
      cache: 'no-cache',
      signal: AbortSignal.timeout(15_000),
    });
    const text = r.ok ? await r.text() : '';
    const t = r.ok ? cleanTheme(JSON.parse(text), id) : null;
    if (t) {
      themes.set(key, t);
      keepThemeText(key, text);
    } else if (r.ok || (r.status >= 400 && r.status < 500)) {
      // refused or not a theme: nothing kept of it may outlive that
      themes.set(key, null);
      forgetThemeText(key);
    }
    return t;
  } catch {
    return null; // a restart or no network is no verdict: the kept theme stays, the next poll asks again
  }
}

/** one root's `skin` field → what its tile wears (null until the pack's manifest is in, and for a root with no skin) */
export function useTileSkin(skin: unknown, rootId: string | null): TileSkin | null {
  const choice = useMemo(() => readSkinChoice(skin), [skin]);
  const sha = choice?.sha256 ?? null;
  const themeId = choice?.theme ?? '';
  const lookId = choice?.look ?? '';
  const [m, setM] = useState<{ sha: string; m: Manifest | null } | null>(null);
  const [t, setT] = useState<{ key: string; t: ThemeLook | null } | null>(null);
  useEffect(() => {
    if (!sha) return;
    let live = true;
    // the answer replaces what was kept, also when it is a refusal (plain from that moment); no answer at all is no verdict
    void manifestOf(sha).then((x) => {
      if (live && (x || wasRefused(sha))) setM({ sha, m: x });
    });
    return () => {
      live = false;
    };
  }, [sha]);
  const kept = sha ? (m?.sha === sha ? m.m : peekManifest(sha)) : null;
  // only the pack this root's choice names (id and hash): a kept or fetched manifest of another id is not this root's skin
  const manifest = kept && kept.id === choice?.id ? kept : null;
  const device = useDeviceScheme();
  const schemes = usePackSchemes(
    sha,
    manifest?.themes,
    !!manifest && !manifest.themes.includes(themeId)
  );
  const theme = manifest ? (themeOf(manifest, themeId, device, schemes) ?? '') : '';
  useEffect(() => {
    if (!sha || !theme) return;
    let live = true;
    void themeJson(sha, theme).then((x) => live && setT({ key: `${sha}/${theme}`, t: x }));
    return () => {
      live = false;
    };
  }, [sha, theme]);
  return useMemo(() => {
    if (!choice || !manifest) return null;
    const th =
      t && t.key === `${choice.sha256}/${theme}`
        ? t.t
        : theme
          ? peekTheme(choice.sha256, theme)
          : null;
    const vars: Record<string, string> = {};
    if (th) {
      for (const [k, v] of Object.entries(th.vars)) vars[k] = v;
      vars['colorScheme'] = th.scheme;
    }
    const look = lookOf(manifest, lookId);
    return {
      choice,
      manifest,
      ui: manifest.ui,
      vars: vars as React.CSSProperties,
      worn: {
        sha: choice.sha256,
        id: choice.id,
        manifest,
        look,
        theme,
        caps: null,
        counts: null,
        rootId,
      },
    };
  }, [choice, manifest, t, theme, lookId, rootId]);
}

/** the root's face on its tile (home stage): idle, or working while the root runs something. Nothing when the pack has no
 *  home stage — or its stage fails (SkinFrame draws nothing then) — and the tile keeps its set and colours. */
export function TileFace({
  skin,
  working,
  asks = 0,
  size,
}: {
  skin: TileSkin;
  working: boolean;
  /** sessions of that root that ask the owner: the face shows it (the stage's `needs`) */
  asks?: number;
  size: number;
}) {
  const snap = useMemo(
    () =>
      buildSnapshot(
        {
          busy: working,
          error: false,
          needs: asks > 0 ? 1 : 0,
          subs: 0,
          filesIn: 0,
          filesOut: 0,
          kbd: false,
          voice: {
            link: 'off',
            mode: 'text',
            turnOpen: false,
            holding: false,
            tone: 'idle',
            badge: '',
            speech: 'idle',
          },
          mood: { emo: null, stance: null },
        },
        {},
        Date.now(),
        0,
        { look: skin.worn.look }
      ),
    [working, asks, skin.worn.look]
  );
  if (!hasSlot(skin.manifest, 'home')) return null;
  return <SkinFigure worn={skin.worn} snap={snap} size={size} />;
}

/** the hook per row of a list: `children` gets this root's tile skin (null: today's row) */
export function TileHost({
  skin,
  rootId,
  children,
}: {
  skin: unknown;
  rootId: string | null;
  children: (tile: TileSkin | null) => React.ReactNode;
}) {
  const tile = useTileSkin(skin, rootId);
  return <>{children(tile)}</>;
}
