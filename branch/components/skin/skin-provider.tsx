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
  useRef,
  useState,
} from 'react';
import { usePathname } from 'next/navigation';
import { WaitDrawings } from '@/components/skin/page-wait';
import { diagEvent } from '@/lib/diag';
import {
  type RootCaps,
  type RootCounts,
  type SkinChoice,
  type TreeLike,
  skinInTree,
} from '@/lib/skin/choice';
import { type Dress, dressVeil, useDressHeld } from '@/lib/skin/dress';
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
import {
  SKIN_WAIT,
  clearPainted,
  paintScope,
  paintedPic,
  paintedSkin,
  paintedVars,
  rememberPaint,
  rememberPic,
} from '@/lib/skin/paint';
import { useDeviceScheme, usePackSchemes } from '@/lib/skin/schemes';
import { WAIT_PIC_VAR, readWaitPic, waitMark } from '@/lib/skin/wait-look';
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
  /** the page's skin question is answered (slice H: the header layout is keyed by the skin worn; until then it follows the one painted last) */
  settled: boolean;
  setScope: (s: string | null | undefined) => void;
};
const SkinCtx = createContext<Ctx>({ worn: null, ui: 'plain', settled: false, setScope: () => {} });

export const useWornSkin = (): Worn | null => useContext(SkinCtx).worn;
export const useUiSet = (): UiSet => useContext(SkinCtx).ui;
export const useSkinSettled = (): boolean => useContext(SkinCtx).settled;

/** the page is about this root's skin (null: home; undefined: not known yet — no skin is worn). A skin dresses every
 *  page of its root, MAIN's included (addendum 14, ruling Q: `flow` is retired). */
export function useSkinScope(rootId: string | null | undefined): void {
  const { setScope } = useContext(SkinCtx);
  // before the paint: a page opened from another root's must not show one frame of that root's skin (R1230-2)
  useLayoutEffect(() => {
    setScope(rootId);
    return () => setScope(null);
  }, [rootId, setScope]);
}

/** tell the provider a skin was chosen or cleared (the look page): it reads the tree again now */
export const SKIN_CHANGED = 'ygg:skin-changed';
export const skinChanged = () => window.dispatchEvent(new Event(SKIN_CHANGED));

const POLL_MS = 15_000;
/** pages that never wear a skin, and have nothing of one in them (an artifact opened on its own is its
 *  writer's page: it must not wait for a skin to load) */
const NO_SKIN = /^\/(pair|login|trunk|artifacts\/comments)(\/|$)/;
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

/** the loading screen, when it is up, takes the drawing of the skin whose colours <html> has just got (the root changed its skin since this
 *  phone was here: the page opened on the old one's) */
function dressWait(screen: HTMLElement | null, skin: string | undefined) {
  if (!document.documentElement.hasAttribute(SKIN_WAIT)) return;
  screen?.removeAttribute('style');
  if ((waitSkin ?? paintedSkin()) !== skin) showWait(skin ?? null);
}
/** the skin the loading screen was last put up for by the app (null: the pre-paint script did it, for the skin painted) */
let waitSkin: string | null = null;
function showWait(skin: string | null) {
  const el = document.documentElement;
  const { mark, url } = waitMark(skin, paintedPic(skin));
  waitSkin = skin;
  if (url) el.style.setProperty(WAIT_PIC_VAR, url);
  else el.style.removeProperty(WAIT_PIC_VAR);
  el.setAttribute(SKIN_WAIT, mark);
}

export function SkinProvider({ children }: { children: React.ReactNode }) {
  const [scope, setScopeRaw] = useState<string | null | undefined>(null);
  const setScope = useCallback((s: string | null | undefined) => setScopeRaw(s), []);
  const [tree, setTree] = useState<TreeLike | null>(null);
  const [off, setOff] = useState(true); // until the client has looked: no skin
  const [looked, setLooked] = useState(false); // the client has looked (`off` is its answer now)
  // the pairing and sign-in pages have no roots to ask (their 401s are their own business); /trunk is the trunk's own page and never wears a skin
  useEffect(() => {
    setOff(currentSkinOff() || NO_SKIN.test(location.pathname));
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
  const [refused, setRefused] = useState<string | null>(null); // … and refused: the page stays as it is without a skin
  useEffect(() => {
    if (!choice) {
      setManifest(null);
      return;
    }
    let live = true;
    void manifestOf(choice.sha256).then((m) => {
      if (!live) return;
      setTried(choice.sha256);
      setRefused(m ? null : choice.sha256);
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
  const askSchemes = !!m && !m.themes.includes(stored ?? '');
  const schemes = usePackSchemes(choice?.sha256, m?.themes, askSchemes);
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
  // what of the skin is on the page: its theme (`sha|theme`) and its words (`sha`)
  const screen = useRef<HTMLDivElement>(null);
  const [themeOn, setThemeOn] = useState<string | null>(null);
  const [wordsOn, setWordsOn] = useState<string | null>(null);
  useLayoutEffect(() => {
    const keep = (t: ThemeLook | null) =>
      // a skin dresses every page of its root: the next load paints its set and colours before the first frame
      rememberPaint(
        paintScope(),
        t || ui !== 'plain'
          ? { vars: t?.vars ?? {}, scheme: t?.scheme ?? null, ui, skin: skinId }
          : null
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
      dressWait(screen.current, skinId);
      keep(null);
      setThemeOn(`${sha}|`);
      return () => applyUi('plain');
    }
    let live = true;
    void jsonOf(sha, `themes/${themeId}.json`).then((j) => {
      if (!live) return;
      const t = cleanTheme(j, themeId);
      applyTheme(t);
      applyUi(ui);
      dressWait(screen.current, skinId);
      keep(t);
      setThemeOn(`${sha}|${themeId}`);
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
      setWordsOn(sha ?? null);
      return;
    }
    let live = true;
    void jsonOf(sha, wordsFile).then((j) => {
      if (!live) return;
      setWorn({ words: cleanWords(j, WORD_KEYS), voice });
      setWordsOn(sha);
    });
    return () => {
      live = false;
      setWorn({ words: null, voice: null });
    };
  }, [sha, wordsFile, worn?.look]); // eslint-disable-line react-hooks/exhaustive-deps

  // the skin's own loading picture, for the next page (this one may have started without it)
  const waitFile = worn?.manifest.wait ?? null;
  useEffect(() => {
    if (!sha || !skinId || !themeOn?.startsWith(sha)) return; // after the theme: what is kept for this page is then this skin's
    const at = paintScope();
    if (!waitFile) return rememberPic(at, skinId, null);
    let live = true;
    void fetch(`/api/skin/${sha}/${waitFile}`, { signal: AbortSignal.timeout(15_000) })
      .then(async (r) => (r.ok ? readWaitPic(new Uint8Array(await r.arrayBuffer())) : null))
      .then((pic) => {
        if (live) rememberPic(at, skinId, pic);
      })
      .catch(() => {}); // no answer: what is kept stays
    return () => {
      live = false;
    };
  }, [sha, skinId, waitFile, themeOn]);
  // one page, not two (lib/skin/dress.ts): the loading screen stands until the theme, the words and whatever the page holds for are in
  const pathname = usePathname();
  const held = useDressHeld();
  const veil = useRef<ReturnType<typeof dressVeil> | null>(null);
  const choiceId = useRef<string | null>(null);
  choiceId.current = choice?.id ?? null;
  const dressed =
    refused === choice?.sha256 ||
    (!!worn &&
      (!askSchemes || !!schemes) &&
      themeOn === `${worn.sha}|${worn.theme}` &&
      wordsOn === worn.sha);
  const asked = tree !== null && scope !== undefined;
  useLayoutEffect(() => {
    if (!looked) return; // what the pre-paint script put up stands
    const el = document.documentElement;
    veil.current ??= dressVeil(
      {
        show: () => {
          // the colours kept for this page are of the skin it wore last: they go with that skin's drawing only
          const last = paintedSkin();
          const now = choiceId.current ?? last;
          if (now === last)
            for (const [k, v] of Object.entries(paintedVars()))
              if (k.startsWith('--oz-')) screen.current?.style.setProperty(k, v);
          showWait(now);
        },
        hide: (late) => {
          el.removeAttribute(SKIN_WAIT);
          el.style.removeProperty(WAIT_PIC_VAR);
          waitSkin = null;
          screen.current?.removeAttribute('style');
          if (late) diagEvent('skin', 'the page is shown before its skin was complete');
        },
        settle: (f) => {
          let id = requestAnimationFrame(() => (id = requestAnimationFrame(f)));
          return () => cancelAnimationFrame(id);
        },
        timer: (f, ms) => {
          const id = setTimeout(f, ms);
          return () => clearTimeout(id);
        },
      },
      el.hasAttribute(SKIN_WAIT)
    );
    const dress: Dress = off
      ? 'ready'
      : choice
        ? dressed && !held
          ? 'ready'
          : 'wait'
        : asked
          ? 'ready'
          : paintedSkin()
            ? 'wait'
            : 'unknown';
    veil.current.set(`${pathname}|${scope === undefined ? '?' : (scope ?? '')}`, dress);
  }, [looked, off, choice, dressed, held, asked, pathname, scope]);
  useEffect(() => () => veil.current?.stop(), []);

  const ctx = useMemo(() => ({ worn, ui, settled, setScope }), [worn, ui, settled, setScope]);
  return (
    <SkinCtx.Provider value={ctx}>
      {!NO_SKIN.test(pathname ?? '') && (
        <div
          ref={screen}
          className="oz-pagewait"
          data-testid="page-wait"
          role="status"
          aria-label="loading"
        >
          <WaitDrawings />
        </div>
      )}
      {children}
    </SkinCtx.Provider>
  );
}
