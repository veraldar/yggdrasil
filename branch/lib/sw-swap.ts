/** A new service worker must take over a phone that runs yesterday's (owner 11-29 10:01: the
 *  phone kept the 2311 worker — the one that consumed request bodies — while the fix was live).
 *
 *  The worker calls skipWaiting + clients.claim, and the app registers it with updateViaCache
 *  'none', so the browser fetches the new sw.js on every page load and every update(). But a
 *  worker activates only once the OLD one has no event in flight, and every page keeps one in
 *  flight for good: its EventSources (/api/run-events, the cc-live streams) ride the old
 *  worker. Seen in the update spec: the new worker sat "installed", waiting, while the page ran
 *  on; one reload was a race (the new page reopened its streams through the old worker first).
 *
 *  So the page steps aside, once: when a new worker waits behind the old one, it closes its own
 *  streams (the old worker goes idle, the new one activates and claims the page), and reloads —
 *  the streams open again through the new worker. Only in the minute after a wake or a boot,
 *  never while a file or a report is on its way (lib/wire.ts), never more than twice in ten
 *  minutes. */
import { wireBusy } from './wire';

const live = new Set<EventSource>();

/** every EventSource of this page, so a swap can close them (installed once, before any opens) */
function track() {
  const g = globalThis as unknown as { EventSource?: typeof EventSource; __ozEsTracked?: boolean };
  if (!g.EventSource || g.__ozEsTracked) return;
  g.__ozEsTracked = true;
  const Real = g.EventSource;
  const Tracked = function (this: EventSource, url: string | URL, init?: EventSourceInit) {
    const es = new Real(url, init);
    live.add(es);
    const close = es.close.bind(es);
    es.close = () => {
      live.delete(es);
      close();
    };
    return es;
  } as unknown as typeof EventSource;
  Object.assign(Tracked, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  Tracked.prototype = Real.prototype;
  g.EventSource = Tracked;
}
if (typeof window !== 'undefined') track();

const KEY = 'oz-sw-swap';
let swapping = false;
/** a swap reloads the page: only in the minute after the phone woke it (or the page booted),
 *  never in the middle of a conversation — outside it, the next wake does it */
let allowedUntil = 0;
export function swapWindow(ms: number): void {
  allowedUntil = Date.now() + ms;
}

/** a new worker waits behind the one in charge: step aside for it (see above) */
async function swap(reg: ServiceWorkerRegistration) {
  if (swapping || Date.now() > allowedUntil) return;
  if (wireBusy()) {
    setTimeout(() => void swap(reg), 3_000);
    return;
  }
  const tries = (sessionStorage.getItem(KEY) || '')
    .split(',')
    .map(Number)
    .filter((t) => Date.now() - t < 600_000);
  if (tries.length >= 2) return;
  swapping = true;
  sessionStorage.setItem(KEY, [...tries, Date.now()].join(','));
  const changed = new Promise<void>((done) => {
    navigator.serviceWorker.addEventListener('controllerchange', () => done(), { once: true });
    setTimeout(done, 8_000);
  });
  for (const es of [...live]) es.close();
  // skipWaiting already ran in its install; this only nudges a worker that missed it
  reg.waiting?.postMessage({ bifrostSkipWaiting: true });
  await changed;
  location.reload();
}

/** look for a new worker now (update) and step aside if one waits: on boot and on every wake */
export async function checkWorker(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return;
    const watch = (w: ServiceWorker | null) => {
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller && reg.waiting)
          void swap(reg);
      });
    };
    if (!(reg as unknown as { __ozWatched?: boolean }).__ozWatched) {
      (reg as unknown as { __ozWatched?: boolean }).__ozWatched = true;
      reg.addEventListener('updatefound', () => watch(reg.installing));
    }
    if (reg.waiting && navigator.serviceWorker.controller) return void swap(reg);
    watch(reg.installing);
    await reg.update().catch(() => {});
    if (reg.waiting && navigator.serviceWorker.controller) void swap(reg);
  } catch {
    /* no worker here */
  }
}
