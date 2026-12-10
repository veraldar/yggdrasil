/**
 * Client-side crash & stale-chunk recovery (owner 12-10 07:57 white screen):
 * when a deploy swaps hashed `/_next/static/chunks/*` assets or a mobile 4G+
 * request drops a route chunk during boot, webpack throws ChunkLoadError before
 * DiagBoot or FreshReload ever mount. Without a boundary + boot guard, Next.js
 * unmounts RootLayout and renders its default white error screen with zero
 * diagnostics and zero recovery.
 *
 * Shared by:
 *   - inline <head> boot script (app/layout.tsx): runs before any Next chunk
 *   - app/error.tsx & app/global-error.tsx: replace the white screen, persist
 *     diagnostics into oz-diag + /api/diag, and auto-reload once on chunk errors.
 */

export const CHUNK_RELOAD_KEY = 'oz-chunk-reload';
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;
const DIAG_KEY = 'oz-diag';
const DIAG_ID_KEY = 'oz-diag-id';
const DIAG_MAX = 600;

export function isChunkError(err: unknown): boolean {
  if (!err) return false;
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err);
  if (name === 'ChunkLoadError') return true;
  return (
    /ChunkLoadError/i.test(msg) ||
    /Loading (?:CSS )?chunk \S+ failed/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Cannot read properties of undefined \(reading 'call'\)/i.test(msg)
  );
}

export function canAutoReload(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  now = Date.now(),
  cooldownMs = CHUNK_RELOAD_COOLDOWN_MS
): boolean {
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (last > 0 && now - last < cooldownMs) return false;
    storage.setItem(CHUNK_RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

export function formatBoundaryError(err: unknown): string {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err.slice(0, 300);
  if (typeof err === 'object') {
    const e = err as { name?: unknown; message?: unknown; digest?: unknown };
    const name = e.name ? String(e.name) : 'Error';
    const message = e.message ? String(e.message) : String(err);
    const digest = e.digest ? ` [digest=${String(e.digest)}]` : '';
    return `${name}: ${message}${digest}`.slice(0, 300);
  }
  return String(err).slice(0, 300);
}

/** Persist a crash event into oz-diag (same ring format as lib/diag.ts) and fire
 *  a best-effort beacon to /api/diag — works even if DiagBoot never mounted. */
export function reportCrash(kind: string, detail: string): void {
  if (typeof window === 'undefined') return;
  const ev = { t: Date.now(), kind, msg: String(detail).slice(0, 2000) };
  let client = 'anon';
  try {
    client = localStorage.getItem(DIAG_ID_KEY) || 'anon';
    const raw = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]');
    const arr = Array.isArray(raw) ? raw : [];
    arr.push(ev);
    localStorage.setItem(DIAG_KEY, JSON.stringify(arr.slice(-DIAG_MAX)));
  } catch {
    /* private mode or quota full */
  }
  try {
    const payload = JSON.stringify({
      client,
      page: location.pathname,
      reason: 'crash',
      events: [ev],
    });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/diag', payload);
  } catch {
    /* best effort */
  }
}

/** Inline <head> boot guard: runs before Next.js chunk scripts execute, catching
 *  404/network errors on `/_next/static/*` resources and ChunkLoadError before
 *  React hydration unmounts RootLayout. Rate-limited to at most one reload per
 *  60 s via sessionStorage so it can never loop. */
export const BOOT_CHUNK_GUARD = `(function(){var K='${CHUNK_RELOAD_KEY}',CD=${CHUNK_RELOAD_COOLDOWN_MS};function rec(k,m){try{var ev={t:Date.now(),kind:k,msg:String(m).slice(0,2000)},id=localStorage.getItem('${DIAG_ID_KEY}')||'anon',a=JSON.parse(localStorage.getItem('${DIAG_KEY}')||'[]');if(!Array.isArray(a))a=[];a.push(ev);localStorage.setItem('${DIAG_KEY}',JSON.stringify(a.slice(-${DIAG_MAX})));if(navigator.sendBeacon)navigator.sendBeacon('/api/diag',JSON.stringify({client:id,page:location.pathname,reason:'crash',events:[ev]}));}catch(e){}}function kick(why){rec('crash','boot-chunk: '+why);try{if(navigator.onLine===false)return;var last=Number(sessionStorage.getItem(K)||0);if(last>0&&Date.now()-last<CD)return;sessionStorage.setItem(K,String(Date.now()));location.reload();}catch(e){}}function isC(m,n){return n==='ChunkLoadError'||/ChunkLoadError|Loading (?:CSS )?chunk \\S+ failed|Failed to fetch dynamically imported module|Importing a module script failed|Cannot read properties of undefined \\(reading 'call'\\)/i.test(String(m||''));}window.addEventListener('error',function(e){var t=e&&e.target;if(t&&t!==window&&(t.tagName==='SCRIPT'||t.tagName==='LINK')){var u=t.src||t.href||'';if(u.indexOf('/_next/static/')!==-1)kick('asset '+u);return;}if(e&&isC(e.message,e.error&&e.error.name))kick(e.message||'ChunkLoadError');},true);window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;if(isC(r&&r.message?r.message:r,r&&r.name))kick(String(r&&r.message?r.message:r));});})();`;
