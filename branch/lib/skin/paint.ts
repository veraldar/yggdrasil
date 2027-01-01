/** The skin's pre-paint (a skin dresses every page of its root, MAIN's included — addendum 14, ruling Q).
 *
 *  A skinned root (Mochi: mochi-day) must not flash the app's world before its theme. The theme worn is the root's stored
 *  theme if the pack has it, else the pack's `default` (lib/skin/pack.ts themeOf, spec §6). The theme is a data file the provider reads after the
 *  roots tree and the manifest have answered — a few hundred ms in which the page is painted in the app's own world.
 *  So, like the root-world pre-paint (lib/world-seed.ts), the last theme worn on a scope is kept on this phone
 *  (`oz-skin-paint`: scope → the `--oz-*` tokens and the colour scheme) and an inline script in the root layout puts it
 *  on <html> before the first paint, with the UI set as `data-ui`. The provider's answer is the truth: it overwrites,
 *  or — when the root wears no skin (any more) — takes the pre-painted tokens off and forgets the entry.
 *
 *  A scope is `home` (the home root's screen, MAIN, home's sessions, and the root list: the page wears the home root's
 *  skin) or `r:<root>` (/roots/<root>/…, a session last seen on that computer). Every other page has none: it is the
 *  app's own. The script exposes its
 *  own `scope(pathname)` as window.__ozSkinScope so the provider keys the entry exactly as the script reads it. */
import { SKIN_KEY } from './flag';
import { WAIT_DEFAULT, WAIT_LOOKS, WAIT_PIC, WAIT_PIC_VAR } from './wait-look';

export const SKIN_PAINT_KEY = 'oz-skin-paint';
/** on <html> while the server's default header keys wait for this device's own layout (slice H; CSS keeps them invisible, in place) */
export const HDR_WAIT = 'data-hdr-wait';

/** on <html> while a page that wears a skin is still being dressed (R1230-2, lib/skin/dress.ts): the loading screen stands over it. Its value is the
 *  drawing that screen shows: one per skin (lib/skin/wait-look.ts) */
export const SKIN_WAIT = 'data-skin-wait';
/** the script's own way out, for a page whose app never starts; the app's cap (DRESS_MAX_MS) is shorter */
const WAIT_MS = 10_000;

export type PaintEntry = {
  vars: Record<string, string>;
  scheme: 'dark' | 'light' | null;
  /** the UI set (addendum 14, P): painted as `data-ui` on <html> */
  ui?: 'plain' | 'soft' | 'edge';
  /** the skin's id (slice H: the header layout is keyed by it, so the first paint can already have the right one) */
  skin?: string;
  /** that skin's own loading picture (lib/skin/wait-look.ts WAIT_PIC), for the screen's first frame */
  pic?: string;
};

/* ES5, as it runs in the page. `a` = { k: this key, ks: slug → computer cache, hk: the home root's name, ok: the device's skin
 * key (a device turned off paints nothing: lib/skin/flag.ts), w: the header's wait mark, sw / sm: the skin's and its timer,
 * sl / sd: the skins with a loading drawing in the app, and the one for every other skin, pv: the property a pack's own picture goes in }.
 *
 * The wait mark (slice H): the server's HTML holds the header keys in the DEFAULT order, and the app reads this device's own layout
 * only once it has mounted. So, on a page whose header can be edited (a session, a root's list, the home list) and only when this
 * device has a stored layout for the skin worn there, <html> is marked and the keys are not drawn until HeadRows has applied it
 * (unmarkHeader). The 8 s timer is for a page whose app never starts: its keys come back.
 *
 * The skin's wait mark (`sw`, R1230-2): colours alone are not the page. The name, the words and the figure come later, so a page whose
 * scope wore a skin last time opens on the loading screen; the provider takes the mark off when the page is dressed (lib/skin/dress.ts). */
const PAINT = `function(a){try{
var L=function(k){try{var v=JSON.parse(localStorage.getItem(k)||'{}');return v&&typeof v==='object'?v:{}}catch(e){return{}}};
var q=null;try{q=new URLSearchParams(location.search).get('skin')}catch(e){}
if(q===null){try{q=localStorage.getItem(a.ok)}catch(e){}}
if(q!==null&&String(q).trim().toLowerCase()==='off')return;
var scope=function(p){
var m=/^\\/roots\\/([^\\/]+)/.exec(p);if(m)return 'r:'+decodeURIComponent(m[1]);
if(/^\\/roots\\/?$/.test(p))return 'home';
if(/^\\/session\\/main(\\/|$)/.test(p))return 'home';
var s=/^\\/session\\/([^\\/]+)/.exec(p);
if(s){var r=L(a.ks)[decodeURIComponent(s[1])];return r?'r:'+r:'home'}
var h=null;try{h=localStorage.getItem(a.hk)}catch(e){}
if(h&&(p==='/'+encodeURIComponent(h)||p==='/'+encodeURIComponent(h)+'/'))return 'home';
return null};
window.__ozSkinScope=scope;
var p=location.pathname,k=scope(p);if(!k)return;
var e=L(a.k)[k],d=document.documentElement;
try{
var h=/^\\/session\\/[^\\/]+\\/?$/.test(p)?'session':/^\\/roots\\/[^\\/]+\\/?$/.test(p)||(k==='home'&&!/^\\/(roots|session)(\\/|$)/.test(p))?'list':null;
if(h&&localStorage.getItem('ygg.hdr.'+((e&&e.skin)||'none')+'.'+h)!==null){
d.setAttribute(a.w,'1');
if(window.setTimeout)window.setTimeout(function(){d.removeAttribute(a.w)},8000)}
}catch(x){}
if(!e||!e.vars)return;
var names=[];
for(var n in e.vars){if(n.indexOf('--oz-')===0&&typeof e.vars[n]==='string'){d.style.setProperty(n,e.vars[n]);names.push(n)}}
if(e.scheme==='dark'||e.scheme==='light'){d.style.setProperty('color-scheme',e.scheme);names.push('color-scheme')}
if(e.ui==='soft'||e.ui==='edge'){d.setAttribute('data-ui',e.ui);names.push('data-ui')}
window.__ozSkinPainted=names;
if(e.skin){var g=${WAIT_PIC}.exec(e.pic||'');if(g)d.style.setProperty(a.pv,'url("'+g[2]+'")');d.setAttribute(a.sw,g?'pic'+g[1]:a.sl.indexOf(e.skin)<0?a.sd:e.skin);if(window.setTimeout)window.setTimeout(function(){d.removeAttribute(a.sw)},a.sm)}
var t=document.querySelector('meta[name="theme-color"]'),b=e.vars['--oz-bg'];if(t&&b)t.setAttribute('content',b)
}catch(e){}}`;

/** the inline script of the root layout */
export function skinPaintScript(homeKey: string, sessionRootsKey: string): string {
  const arg = JSON.stringify({
    k: SKIN_PAINT_KEY,
    ks: sessionRootsKey,
    hk: homeKey,
    ok: SKIN_KEY,
    w: HDR_WAIT,
    sw: SKIN_WAIT,
    sm: WAIT_MS,
    sl: WAIT_LOOKS,
    sd: WAIT_DEFAULT,
    pv: WAIT_PIC_VAR,
  })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `(${PAINT.replace(/\n/g, '')})(${arg})`;
}

type PaintWin = Window & {
  __ozSkinScope?: (pathname: string) => string | null;
  __ozSkinPainted?: string[];
};

/** the scope the script reads this page's entry under (null: none) */
export function paintScope(): string | null {
  try {
    return (window as PaintWin).__ozSkinScope?.(location.pathname) ?? null;
  } catch {
    return null;
  }
}

/** the skin this page's scope wore last (kept with the paint), for what must know it before the roots tree has answered */
export function paintedSkin(): string | null {
  try {
    const k = paintScope();
    const s = k ? readAll()[k]?.skin : null;
    return typeof s === 'string' && s ? s : null;
  } catch {
    return null;
  }
}

/** the colours this page's scope wore last: the loading screen of a page opened from inside the app (no script ran for it) */
export function paintedVars(): Record<string, string> {
  try {
    const k = paintScope();
    const v = k ? readAll()[k]?.vars : null;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function readAll(): Record<string, PaintEntry> {
  try {
    const v = JSON.parse(localStorage.getItem(SKIN_PAINT_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** the loading picture of a skin this phone has met, on whatever root */
export function paintedPic(skin: string | null | undefined): string | null {
  if (!skin) return null;
  return Object.values(readAll()).find((e) => e?.skin === skin && e.pic)?.pic ?? null;
}

/** the picture of the skin a scope wears (null: its pack brings none), beside what rememberPaint keeps */
export function rememberPic(scope: string | null, skin: string, pic: string | null): void {
  if (!scope) return;
  const e = readAll()[scope];
  if (e?.skin !== skin || (e.pic ?? null) === pic) return;
  const { pic: _, ...rest } = e;
  rememberPaint(scope, pic ? { ...rest, pic } : rest);
}

/** keep (entry) or forget (null) what a scope wears */
export function rememberPaint(scope: string | null, entry: PaintEntry | null): void {
  if (!scope) return;
  try {
    const all = readAll();
    // the picture comes on its own (rememberPic): the one of the same skin stays
    const pic =
      entry?.pic ?? (entry?.skin && all[scope]?.skin === entry.skin ? all[scope].pic : undefined);
    if (entry) all[scope] = pic ? { ...entry, pic } : entry;
    else if (scope in all) delete all[scope];
    else return;
    localStorage.setItem(SKIN_PAINT_KEY, JSON.stringify(all));
  } catch {
    /* private mode / quota: the page just paints a moment later */
  }
}

/** the header's keys may be seen: the layout is applied (or there is none to apply) */
export function unmarkHeader(): void {
  document.documentElement.removeAttribute(HDR_WAIT);
}

/** take off what the script painted (the provider's answer is that nothing is worn here, or something else is) */
export function clearPainted(): void {
  const w = window as PaintWin;
  const names = w.__ozSkinPainted;
  if (!names?.length) return;
  for (const n of names) {
    if (n === 'data-ui') document.documentElement.removeAttribute('data-ui');
    else document.documentElement.style.removeProperty(n);
  }
  w.__ozSkinPainted = [];
}
