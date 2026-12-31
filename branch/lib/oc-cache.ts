/** Tiny 60s cache for the enriched session list (server-side).
 *  Held on globalThis: Next 15 bundles each route as its own module graph,
 *  so a module-level variable would give /api/session and the watchdog's
 *  graph disconnected caches — busts from the run-event stream would never
 *  reach the list route (same shape as run-events' globalThis registry). */
type Build = { gen: number; run: Promise<unknown>; next?: Promise<unknown> };
const g = globalThis as unknown as {
  __ozListCache?: { at: number; data: unknown } | null;
  __ozListGen?: number;
  __ozListBuild?: Build | null;
  __ozClosed?: { at: number; gen: number; run: Promise<unknown> } | null;
};
const CACHE_MS = 60_000;

export function getCache() {
  const c = g.__ozListCache;
  if (c && Date.now() - c.at < CACHE_MS) return c.data;
  return null;
}

/** Bust generation — read it BEFORE building a list, hand it to setCache. */
export const cacheGen = (): number => g.__ozListGen || 0;

/** A list built across a bust is already stale (it read the brain before the
 *  run ended): never pin it for a minute. The sim triad e2e caught a 7 ms run
 *  whose `working` row outlived it by the whole cache window. */
export function setCache(data: unknown, gen: number) {
  if (gen !== cacheGen()) return;
  g.__ozListCache = { at: Date.now(), data };
}

export function bustCache() {
  g.__ozListCache = null;
  g.__ozListGen = cacheGen() + 1;
}

/** One build of the list at a time (12-26: 20 were in flight at once, each reading every
 *  transcript, and the brain answered nothing else). A poll that comes while one runs takes its
 *  answer; if the list went stale since that build began, it takes the next one's, which starts
 *  when this one ends and is shared by everyone who waits for it. */
export function sharedBuild<T>(build: (gen: number) => Promise<T>): Promise<T> {
  const now = g.__ozListBuild;
  if (now && now.gen === cacheGen()) return now.run as Promise<T>;
  if (now) {
    now.next ??= now.run.then(
      () => sharedBuild(build),
      () => sharedBuild(build)
    );
    return now.next as Promise<T>;
  }
  const mine: Build = { gen: cacheGen(), run: Promise.resolve() };
  mine.run = build(mine.gen).finally(() => {
    if (g.__ozListBuild === mine) g.__ozListBuild = null;
  });
  g.__ozListBuild = mine;
  return mine.run as Promise<T>;
}

/** The closed sessions (12-30), read off the brain's list once per bust, or once a minute, and
 *  shared by every call in between: the page asks beside each list, and the brain's whole list is
 *  megabytes. A read that failed is not kept. */
export function sharedClosed<T>(read: () => Promise<T>): Promise<T> {
  const now = g.__ozClosed;
  if (now && now.gen === cacheGen() && Date.now() - now.at < CACHE_MS) return now.run as Promise<T>;
  const mine = { at: Date.now(), gen: cacheGen(), run: read() };
  g.__ozClosed = mine;
  mine.run.catch(() => {
    if (g.__ozClosed === mine) g.__ozClosed = null;
  });
  return mine.run;
}
