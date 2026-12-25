'use client';

/** Which skin this page wears, and what it brings besides its stage (spec §6, §7.1).
 *
 *  The provider (mounted once, in the layout) reads the roots tree (`/api/roots`: each root's `skin`, the
 *  same way it carries `theme`/`theme_rev`) for the root the page is about, loads the worn pack's manifest
 *  from `/api/skin/<sha>/skin.json` (the host verifies the pack hash there), and then
 *    · applies the worn theme (a data file of tokens, validated; the app maps them to `--oz-*`) on <html>,
 *    · hands the skin's words and the look's voice to lib/skin/worn.ts,
 *    · tells the stage slots which pack, look and caps to draw.
 *  No skin chosen for the root → nothing here does anything and the app is as it is without skins. The device
 *  can turn the skin off (`?skin=off`, lib/skin/flag.ts). A pack that fails to load wears nothing. */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { diagEvent } from '@/lib/diag';
import {
  type RootCaps,
  type RootCounts,
  type SkinChoice,
  type TreeLike,
  skinInTree,
  walkOn,
} from '@/lib/skin/choice';
import { currentSkinOff } from '@/lib/skin/flag';
import { manifestOf } from '@/lib/skin/manifest';
import {
  type Manifest,
  type ThemeLook,
  type UiSet,
  cleanTheme,
  cleanWords,
  lookOf,
  themeOf,
  voiceOf,
} from '@/lib/skin/pack';
import { clearPainted, paintScope, rememberPaint } from '@/lib/skin/paint';
import { useDeviceScheme, usePackSchemes } from '@/lib/skin/schemes';
import { WORD_KEYS, setWorn } from '@/lib/skin/worn';

export type Worn = {
  sha: string;
  id: string;
  manifest: Manifest;
  look: string;
  /** the theme worn (the chosen one, else the pack's default; '' = none) */
  theme: string;
  caps: RootCaps | null;
  /** home's `counts` at the last read of the tree: where the sub-session count starts, before the brain's lines */
  counts: RootCounts | null;
  /** the root the skin belongs to (null: home) */
  rootId: string | null;
};

type Ctx = {
  worn: Worn | null;
  /** the UI set this page wears (addendum 14, P): the worn skin's `ui`, plain when none is worn */
  ui: UiSet;
  /** the one walk is on (addendum 14, Q): skins are on and a skin is chosen somewhere in the tree */
  walk: boolean;
  /** the page's skin question is answered (slice H: the header layout is keyed by the skin worn; until then it follows the one painted last) */
  settled: boolean;
  setScope: (s: string | null | undefined) => void;
};
const SkinCtx = createContext<Ctx>({ worn: null, ui: 'plain', walk: false, settled: false, setScope: () => {} });

export const useWornSkin = (): Worn | null => useContext(SkinCtx).worn;
export const useUiSet = (): UiSet => useContext(SkinCtx).ui;
export const useWalk = (): boolean => useContext(SkinCtx).walk;
export const useSkinSettled = (): boolean => useContext(SkinCtx).settled;

/** the page is about this root's skin (null: home; undefined: not known yet — no skin is worn). A skin dresses every
 *  page of its root, MAIN's included (addendum 14, ruling Q: `flow` is retired). */
export function useSkinScope(rootId: string | null | undefined): void {
  const { setScope } = useContext(SkinCtx);
  useEffect(() => {
    setScope(rootId);
    return () => setScope(null);
  }, [rootId, setScope]);
}

/** tell the provider a skin was chosen or cleared (the look page): it reads the tree again now */
export const SKIN_CHANGED = 'ygg:skin-changed';
export const skinChanged = () => window.dispatchEvent(new Event(SKIN_CHANGED));

const POLL_MS = 15_000;
async function jsonOf(sha: string, p: string): Promise<unknown> {
  try {
    const r = await fetch(`/api/skin/${sha}/${p}`, { signal: AbortSignal.timeout(15_000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

/** the UI set on <html> (`data-ui`, CSS in styles/brand.css): plain = no attribute, the app as it is */
function applyUi(ui: UiSet) {
  const el = document.documentElement;
  if (ui === 'plain') el.removeAttribute('data-ui');
  else el.setAttribute('data-ui', ui);
}

/** the theme's custom properties on <html> (and the colour scheme), and what it set taken off again */
let themed: string[] = [];
function applyTheme(t: ThemeLook | null) {
  const el = document.documentElement;
  clearPainted(); // what the pre-paint script wrote (lib/skin/paint.ts) gives way to the provider's answer
  for (const k of themed) el.style.removeProperty(k);
  themed = [];
  el.style.removeProperty('color-scheme');
  if (!t) return;
  for (const [k, v] of Object.entries(t.vars)) {
    el.style.setProperty(k, v);
    themed.push(k);
  }
  el.style.setProperty('color-scheme', t.scheme);
}

export function SkinProvider({ children }: { children: React.ReactNode }) {
  const [scope, setScopeRaw] = useState<string | null | undefined>(null);
  const setScope = useCallback((s: string | null | undefined) => setScopeRaw(s), []);
  const [tree, setTree] = useState<TreeLike | null>(null);
  const [off, setOff] = useState(true); // until the client has looked: no skin
  const [looked, setLooked] = useState(false); // the client has looked (`off` is its answer now)
  // the pairing and sign-in pages have no roots to ask (their 401s are their own business); /trunk is the trunk's own page and never wears a skin
  useEffect(() => {
    setOff(currentSkinOff() || /^\/(pair|login|trunk)(\/|$)/.test(location.pathname));
    setLooked(true);
  }, []);

  // the roots tree: now, on a visible page every POLL_MS, and when the look page says so
  useEffect(() => {
    if (off) return;
    let live = true;
    const load = () =>
      fetch('/api/roots', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
        .then((r) => (r.ok ? (r.json() as Promise<TreeLike>) : null))
        .then((t) => {
          if (live && t) setTree(t);
        })
        .catch(() => {});
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const on = () => void load();
    window.addEventListener(SKIN_CHANGED, on);
    document.addEventListener('visibilitychange', on);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener(SKIN_CHANGED, on);
      document.removeEventListener('visibilitychange', on);
    };
  }, [off]);

  const here = useMemo(
    () => (off || scope === undefined ? null : skinInTree(tree, scope)),
    [off, scope, tree]
  );
  const choice: SkinChoice | null = here?.choice ?? null;
  const caps = here?.caps ?? null;
  const counts = here?.counts ?? null;
  const [manifest, setManifest] = useState<{ sha: string; m: Manifest } | null>(null);
  // the pack's manifest was asked for (answered or refused): nothing is left that could still dress this page
  const [tried, setTried] = useState<string | null>(null);
  useEffect(() => {
    if (!choice) {
      setManifest(null);
      return;
    }
    let live = true;
    void manifestOf(choice.sha256).then((m) => {
      if (!live) return;
      setTried(choice.sha256);
      if (m) setManifest({ sha: choice.sha256, m });
      else {
        setManifest(null);
        diagEvent('skin', `${choice.id}: the pack did not load (no skin worn)`);
      }
    });
    return () => {
      live = false;
    };
  }, [choice?.sha256]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = choice && manifest && manifest.sha === choice.sha256 ? manifest.m : null;
  const look = m ? lookOf(m, choice?.look) : '';
  // rule (a): the worn skin's own stored theme when the pack has it; else the one that fits this phone's scheme (live on a switch)
  const device = useDeviceScheme();
  const stored = choice?.theme || null;
  const schemes = usePackSchemes(choice?.sha256, m?.themes, !!m && !m.themes.includes(stored ?? ''));
  const worn: Worn | null = useMemo(
    () =>
      choice && m
        ? {
            sha: choice.sha256,
            id: choice.id,
            manifest: m,
            look,
            theme: themeOf(m, stored, device, schemes) ?? '',
            caps,
            counts,
            rootId: scope ?? null,
          }
        : null,
    [choice, m, look, caps, counts, scope, stored, device, schemes]
  );

  // the worn theme, the skin's words and the look's voice — all gone again when the skin is
  const sha = worn?.sha;
  const themeId = worn?.theme || null;
  const skinId = worn?.id;
  const ui: UiSet = worn?.manifest.ui ?? 'plain';
  // the page's skin question is answered: nothing more can come to dress it (the pre-paint gives way only then)
  const settled = looked && (off || (tree !== null && (!choice || tried === choice.sha256)));
  const wordsFile = worn?.manifest.words ?? null;
  useLayoutEffect(() => {
    const keep = (t: ThemeLook | null) =>
      // a skin dresses every page of its root: the next load paints its set and colours before the first frame
      rememberPaint(
        paintScope(),
        t || ui !== 'plain' ? { vars: t?.vars ?? {}, scheme: t?.scheme ?? null, ui, skin: skinId } : null
      );
    if (!sha) {
      // nothing is worn here — but not before the answer is in: the pre-paint (lib/skin/paint.ts) stands until then
      if (settled) {
        applyTheme(null);
        applyUi('plain');
        if (!off) rememberPaint(paintScope(), null);
      }
      return;
    }
    if (!themeId) {
      applyTheme(null);
      applyUi(ui);
      keep(null);
      return () => applyUi('plain');
    }
    let live = true;
    void jsonOf(sha, `themes/${themeId}.json`).then((j) => {
      if (!live) return;
      const t = cleanTheme(j, themeId);
      applyTheme(t);
      applyUi(ui);
      keep(t);
    });
    return () => {
      live = false;
      applyTheme(null);
      applyUi('plain');
    };
  }, [sha, themeId, ui, skinId, settled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const voice = voiceOf(worn?.manifest ?? null, worn?.look ?? '');
    if (!sha || !wordsFile) {
      setWorn({ words: null, voice });
      return;
    }
    let live = true;
    void jsonOf(sha, wordsFile).then((j) => {
      if (live) setWorn({ words: cleanWords(j, WORD_KEYS), voice });
    });
    return () => {
      live = false;
      setWorn({ words: null, voice: null });
    };
  }, [sha, wordsFile, worn?.look]); // eslint-disable-line react-hooks/exhaustive-deps

  const walk = !off && walkOn(tree, off);
  const ctx = useMemo(() => ({ worn, ui, walk, settled, setScope }), [worn, ui, walk, settled, setScope]);
  return <SkinCtx.Provider value={ctx}>{children}</SkinCtx.Provider>;
}
