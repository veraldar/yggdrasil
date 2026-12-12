/** The eight worlds, the "picked" rule and the pre-paint — what the SERVER needs of lib/worlds.ts
 *  (that one is a client module: its hooks never reach a server component).
 *
 *  THE PRE-PAINT (owner 12-03 10:01, main-omarchy-lab filmed: "only the theme of the omarchy lab
 *  should be loaded and shown"). A page of another computer — its home, settings, artifacts, a
 *  session living on it — used to paint the app's world first and swap to the computer's own once
 *  React had run and the fetch had answered: a flash on every load. Now its segment layout
 *  (app/roots/[root]/layout.tsx, app/session/[slug]/layout.tsx) asks the brain on the server
 *  (lib/root-world.ts) and writes `prePaintScript(seed)` into the page, right after next-themes'
 *  own script: the computer's world is on `<html data-theme>` (and theme-color) before the first
 *  paint, and a guard keeps it there when next-themes re-applies the app's world on hydration —
 *  until the page's useScopedTheme (lib/worlds.ts) takes it over. The script never writes
 *  next-themes' stored choice (`theme`): the app's world comes back when the page goes.
 *  The server did not answer in time → the script paints this phone's cache (the world last heard
 *  for that computer, the computer a session slug was last seen on); the page's own fetch still
 *  corrects it — the server always wins. */

export const WORLDS = [
  { id: 'aether', desc: 'deep-space terminal · plain hairlines' },
  { id: 'terminus', desc: 'ash & ember · corner ticks' },
  { id: 'drift', desc: 'moonlit light · dotted rules' },
  { id: 'divergence', desc: 'the fork · dashed rules' },
  { id: 'transcendence', desc: 'the dissolve · double rules' },
  { id: 'control', desc: 'the notary · corner ticks' },
  { id: 'utopia', desc: 'the orchard · daylight paper' },
  { id: 'stagnation', desc: 'the winter · bare grey' },
] as const;

export type WorldId = (typeof WORLDS)[number]['id'];
export const WORLD_IDS: readonly WorldId[] = WORLDS.map((w) => w.id);

export function isWorld(v: unknown): v is WorldId {
  return typeof v === 'string' && (WORLD_IDS as readonly string[]).includes(v);
}

/** The world someone picked for a computer, or null when its world is only the brain's
 *  name-hashed default (`theme_rev` 0 or absent: an older brain, a never-touched computer). */
export function chosenWorld(theme: unknown, rev: unknown): WorldId | null {
  return isWorld(theme) && typeof rev === 'number' && rev > 0 ? theme : null;
}

/** localStorage: root → its picked world (only picked ones; never home) */
export const WORLDS_KEY = 'oz-root-worlds';
/** localStorage: session slug → the computer it lives on (only another computer than home) */
export const SESSION_ROOTS_KEY = 'oz-session-roots';

/** What the server knew when it rendered a page of a computer. A field left out = it could not
 *  tell in time (the brain was slow or away): the pre-paint then reads this phone's cache.
 *  `root` null = the page belongs to home (its world IS the app's); `world` null = nobody picked
 *  one for that computer. */
export type WorldSeed = { root?: string | null; world?: WorldId | null; slug?: string };

/** The shape of the tree's word the seed is read from (GET /api/roots, lib/roots rootsOverview). */
export type TreeWorlds = {
  home?: { name?: string | null } | null;
  roots?: Array<{ id?: string; name?: string; theme?: string | null; theme_rev?: number }>;
};

/** `root`'s picked world in one tree answer (null: none picked, home, or not in the tree) */
export function worldInTree(t: TreeWorlds, root: string): WorldId | null {
  if (!root || t.home?.name === root) return null;
  const r = (t.roots ?? []).find((x) => (x.id || x.name) === root);
  return r ? chosenWorld(r.theme, r.theme_rev) : null;
}

/* The script, as it runs in the page (ES5, no helper may leak in). `s` is the seed plus
 * `only` (a path pattern: the session layout also wraps /session/<slug>/settings, which keeps the
 * app's world), `ws` (the world ids), `k`/`ks` (the cache keys).
 * The guard — window.__ozPrePaint {w, a, stop()} — re-paints `w` whenever anything else writes
 * data-theme (next-themes' mount effect re-applies the app's world on hydration) and remembers
 * that other world as `a`, the app's: lib/worlds.ts useScopedTheme takes the guard over and gives
 * `a` back when the page goes. A guard nobody takes over (the page failed) lets go 2 s after the
 * first such write, and the app's world comes back. */
const PRE_PAINT = `function(s){try{
var d=document.documentElement,w=s.world,r=s.root;
if(s.only&&!new RegExp(s.only).test(location.pathname))return;
var L=function(k){try{var v=JSON.parse(localStorage.getItem(k)||'{}');return v&&typeof v==='object'?v:{}}catch(e){return{}}};
if(w===undefined){if(r===undefined)r=s.slug?L(s.ks)[s.slug]:null;w=r?L(s.k)[r]:null}
if(!w||s.ws.indexOf(w)<0)return;
var m=function(){var t=document.querySelector('meta[name="theme-color"]'),b=getComputedStyle(d).getPropertyValue('--oz-bg').trim();if(t&&b)t.setAttribute('content',b)};
var g={w:w,a:d.getAttribute('data-theme'),t:0};
var o=new MutationObserver(function(){var now=d.getAttribute('data-theme');if(now===w)return;g.a=now;d.setAttribute('data-theme',w);m();
if(!g.t)g.t=setTimeout(function(){if(window.__ozPrePaint!==g)return;delete window.__ozPrePaint;g.stop();if(g.a)d.setAttribute('data-theme',g.a);else d.removeAttribute('data-theme');m()},2000)});
g.stop=function(){o.disconnect();clearTimeout(g.t);return g.a};
d.setAttribute('data-theme',w);m();
o.observe(d,{attributes:true,attributeFilter:['data-theme']});
window.__ozPrePaint=g
}catch(e){}}`;

/** The inline script a computer's page carries (see the top of this file). Everything the URL
 *  brings in (root, slug) is JSON in a script element: `<` and the line separators are escaped,
 *  so no value can close the element. */
export function prePaintScript(seed: WorldSeed, only?: string): string {
  const arg = JSON.stringify({
    root: seed.root,
    world: seed.world,
    slug: seed.slug || '',
    only: only || '',
    ws: WORLD_IDS,
    k: WORLDS_KEY,
    ks: SESSION_ROOTS_KEY,
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `(${PRE_PAINT.replace(/\n/g, '')})(${arg})`;
}
