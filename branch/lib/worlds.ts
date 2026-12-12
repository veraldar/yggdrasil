/** The eight visual worlds (tokens.css) and the per-computer world.
 *
 *  The app has ONE look: the world the owner picked in settings (next-themes, `data-theme` on
 *  <html>). A computer's page, and a session living on another computer, wear a world of their
 *  own only once someone picked one FOR that computer (root settings tab, or MAIN on request):
 *  the brain counts those picks in `theme_rev`. Until then the brain still reports a world —
 *  root/src/roots.rs `default_theme_for` hashes the name into one — but nobody chose it, so it
 *  is ignored here and the page follows the app (owner 11-23 22:19: "keep the same design, the
 *  ux should be the same between root as is our current root").
 *
 *  Such a page wears its world from the first paint: the server names it in the page
 *  (lib/world-seed.ts, the pre-paint) and the hooks here take it over. The phone caches chosen
 *  worlds only — the pre-paint's fallback when the server could not say in time; the page's own
 *  fetch still corrects it: server always wins. */
'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import {
  SESSION_ROOTS_KEY,
  type TreeWorlds,
  WORLDS_KEY,
  type WorldId,
  chosenWorld,
  isWorld,
  worldInTree,
} from '@/lib/world-seed';

// the server's half lives in lib/world-seed.ts (a server component cannot import this module)
export { WORLDS, WORLD_IDS, chosenWorld, isWorld, type WorldId } from '@/lib/world-seed';
export const SWATCHES = ['bg', 'text', 'success', 'active', 'danger', 'info'] as const;

// 'oz-root-themes' (release 20261123-2204) also cached the brain's unchosen defaults, which is
// what painted debian-box dark: it is dropped, never read
const CACHE_KEY = WORLDS_KEY;
const OLD_CACHE_KEY = 'oz-root-themes';

function readCache(): Record<string, WorldId> {
  try {
    localStorage.removeItem(OLD_CACHE_KEY);
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, WorldId> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (isWorld(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeCache(m: Record<string, WorldId>) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(m));
  } catch {
    /* private mode / quota */
  }
}

/** the world picked for `root`, as this phone last heard it (null: none picked) */
export function cachedRootTheme(root: string): WorldId | null {
  if (!root) return null;
  return readCache()[root] ?? null;
}

/** remember `root`'s picked world (null: it has none — forget any old one) */
export function cacheRootTheme(root: string, theme: WorldId | null) {
  if (!root) return;
  const m = readCache();
  if (theme ? m[root] === theme : !(root in m)) return;
  if (theme) m[root] = theme;
  else delete m[root];
  writeCache(m);
}

/** one GET /api/roots answer → the cache holds exactly the computers that have a picked world
 *  (never home: its world is the app's own, next-themes keeps that one) */
export function cacheTreeThemes(tree: {
  home?: { name?: string | null; theme?: string | null; theme_rev?: number } | null;
  roots?: Array<{ id?: string; name?: string; theme?: string | null; theme_rev?: number }>;
}) {
  const m = readCache();
  let changed = false;
  const put = (id: string | null | undefined, w: WorldId | null) => {
    if (!id) return;
    if (w && m[id] !== w) {
      m[id] = w;
      changed = true;
    } else if (!w && id in m) {
      delete m[id];
      changed = true;
    }
  };
  put(tree.home?.name, null);
  for (const r of tree.roots ?? []) put(r.id || r.name, chosenWorld(r.theme, r.theme_rev));
  if (changed) writeCache(m);
}

// slug → the computer that session lives on: the pre-paint's fallback when the server could not
// say in time, and the session page's root before its own /api/tree answer. Home's sessions are
// not kept (their world is the app's); the newest SESSION_ROOTS_MAX stay.
const SESSION_ROOTS_MAX = 200;

function readSessionRoots(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(SESSION_ROOTS_KEY) || '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, r] of Object.entries(v)) if (typeof r === 'string' && r) out[k] = r;
    return out;
  } catch {
    return {};
  }
}

/** the computer the session `slug` lives on, as this phone last heard it (null: home, or unknown) */
export function cachedSessionRoot(slug: string): string | null {
  if (!slug) return null;
  return readSessionRoots()[slug] ?? null;
}

/** remember where the session `slug` lives (null: on home — forget any old answer) */
export function cacheSessionRoot(slug: string, root: string | null) {
  if (!slug) return;
  const m = readSessionRoots();
  if (root ? m[slug] === root : !(slug in m)) return;
  delete m[slug];
  if (root) m[slug] = root; // re-inserted: the newest last
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - SESSION_ROOTS_MAX))) delete m[k];
  try {
    localStorage.setItem(SESSION_ROOTS_KEY, JSON.stringify(m));
  } catch {
    /* private mode / quota */
  }
}

/** What the server said when it rendered this page (lib/world-seed.ts WorldSeed) becomes this
 *  phone's word, before any page reads the cache: what it knew overwrites, what it could not
 *  tell (a field left out) leaves the cache alone. */
export function cacheSeed(seed: { root?: string | null; world?: WorldId | null; slug?: string }) {
  if (seed.slug && seed.root !== undefined) cacheSessionRoot(seed.slug, seed.root);
  if (seed.root && seed.world !== undefined) cacheRootTheme(seed.root, seed.world);
}

/** the pre-paint's guard (lib/world-seed.ts PRE_PAINT): its world, the app's, and its release */
type PrePaint = { w: string; a: string | null; stop: () => string | null };
declare global {
  interface Window {
    __ozPrePaint?: PrePaint;
  }
}

let themeColorQueued = false;
/** theme-color follows <html data-theme> once the commit is over: one style read for the final
 *  world (a read between two flips would start CSS transitions from the one in between) */
function syncThemeColor() {
  if (themeColorQueued) return;
  themeColorQueued = true;
  queueMicrotask(() => {
    themeColorQueued = false;
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--oz-bg').trim();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (bg && meta) meta.setAttribute('content', bg);
  });
}

/** Paints `<html data-theme>` and `<meta name="theme-color">` with `theme` while viewing a
 *  computer's page or a session that lives on another computer, and gives the app's world back
 *  on unmount — never touching next-themes' stored choice. null = nothing to paint: the page
 *  keeps the app's own world. undefined = the page does not know yet: a world the pre-paint
 *  painted (lib/world-seed.ts) stays.
 *  Before the browser paints (a layout effect), and kept: whatever else writes data-theme while
 *  the page is up — next-themes re-applying the app's world when it hydrates, a pick in another
 *  tab — becomes the world to give back, and this one is painted again. */
export function useScopedTheme(theme: WorldId | null | undefined) {
  useLayoutEffect(() => {
    const html = document.documentElement;
    // the pre-paint ran before React: its guard is this page's now, and so is the app's world
    // it kept aside
    const pre = window.__ozPrePaint;
    let app: string | null;
    if (pre) {
      delete window.__ozPrePaint;
      app = pre.stop();
    } else app = html.getAttribute('data-theme');
    const restore = () => {
      if (app) html.setAttribute('data-theme', app);
      else html.removeAttribute('data-theme');
      syncThemeColor();
    };
    const wear = theme === undefined ? (pre && isWorld(pre.w) ? pre.w : null) : theme;
    if (!wear) {
      // a pre-painted world the page does not confirm: the app's comes back
      if (pre) restore();
      return;
    }
    const paint = () => {
      if (html.getAttribute('data-theme') !== wear) html.setAttribute('data-theme', wear);
      syncThemeColor();
    };
    paint();
    const guard = new MutationObserver(() => {
      const now = html.getAttribute('data-theme');
      if (now === wear) return;
      app = now;
      paint();
    });
    guard.observe(html, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      guard.disconnect();
      restore();
    };
  }, [theme]);
}

/** The world a computer's own pages wear (its settings, its artifacts): the one picked for it —
 *  the paint cache first (the server's word at load, seeded by the segment layout), then the
 *  tree's word (`GET /api/roots`, server always wins) — or null, the app's world: nobody picked
 *  one for it, or it is the home root (its world IS the app's). Paints it while the page is up
 *  (useScopedTheme). */
export function useRootWorld(root: string): WorldId | null | undefined {
  const [world, setWorld] = useState<WorldId | null | undefined>(undefined);
  useLayoutEffect(() => {
    setWorld(cachedRootTheme(root));
  }, [root]);
  useEffect(() => {
    let live = true;
    fetch('/api/roots', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((t: (TreeWorlds & Parameters<typeof cacheTreeThemes>[0]) | null) => {
        if (!t || !live) return;
        cacheTreeThemes(t);
        setWorld(worldInTree(t, root));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [root]);
  useScopedTheme(world);
  return world;
}
