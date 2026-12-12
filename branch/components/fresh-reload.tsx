'use client';

import { useEffect } from 'react';
import { publishBuild } from '@/lib/auth-mode';
import { checkWorker, swapWindow } from '@/lib/sw-swap';
import { wireBusy } from '@/lib/wire';

/** The build this tab RUNS: Next writes it into the page's own flight data (`"b":"<id>"`, the
 *  first `self.__next_f` chunk) — the bundle's identity, whatever the server says later. */
function ownBuild(): string | null {
  try {
    const f = (globalThis as unknown as { __next_f?: unknown[] }).__next_f;
    for (const e of Array.isArray(f) ? f : []) {
      const s = Array.isArray(e) && typeof e[1] === 'string' ? e[1] : '';
      const m = /"b":"([A-Za-z0-9_-]{6,64})"/.exec(s);
      if (m) return m[1];
    }
  } catch {
    /* not a Next page */
  }
  return null;
}
const BOOT = typeof window !== 'undefined' ? ownBuild() : null;

/** Stale tabs reload onto the new build: a long-lived PWA tab keeps running the bundle it
 *  booted with — deploys then look like they "don't work" on the phone.
 *
 *  11-29 10:01 (the forensics): the phone ran yesterday's bundle while the fix was live — its
 *  check on waking met the flapping channel ("503 pin-reconnecting" on /api/build) and gave up
 *  until the next wake; when one finally went through, the reload landed in the middle of a
 *  "fix this" and killed it between the session's create and its brief. So:
 *    · the tab compares the build it RUNS (its own flight data) with the server's — not the
 *      first answer it happened to get;
 *    · a check the channel ate is tried again (10 s) while the tab is visible, and the moment
 *      the channel is back; a visible tab also looks every five minutes;
 *    · the reload waits while a file or a report is on its way (lib/wire.ts), and happens only
 *      in the minute after a wake (never mid-conversation from the five-minute look);
 *    · the service worker is asked to update at the same moments, and a new one that waits
 *      behind the old gets the page to step aside (lib/sw-swap.ts). Drafts are persisted: a
 *      reload costs a flicker. */
export function FreshReload() {
  useEffect(() => {
    const key = 'oz-build';
    let retry: ReturnType<typeof setTimeout> | null = null;
    let reloading = false;
    // a reload only in the minute after the phone woke the tab (or it booted): never from the
    // five-minute look or a pin event in the middle of a conversation — the next wake does it
    const WAKE_MS = 60_000;
    let wokeAt = Date.now();
    const woke = () => {
      wokeAt = Date.now();
      swapWindow(WAKE_MS);
    };
    woke();
    const later = (ms: number) => {
      if (retry) clearTimeout(retry);
      retry = setTimeout(() => void check(), ms);
    };
    const reload = (id: string) => {
      if (reloading || Date.now() - wokeAt > WAKE_MS) return;
      if (wireBusy()) return later(3_000); // a file or a report is on its way: after it
      reloading = true;
      sessionStorage.setItem(key, id);
      sessionStorage.setItem(`${key}-reload`, `${id}@${Date.now()}`);
      location.reload();
    };
    const check = async () => {
      if (document.hidden || reloading) return;
      // a new worker: fetched now, and the page steps aside for it if the old one holds it back
      void checkWorker();
      try {
        const r = await fetch('/api/build', {
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
        const d = (await r.json()) as {
          id?: string;
          ttsVoice?: string;
          auth?: string;
          trunkUrl?: string;
        };
        if (!r.ok || !d.id) throw new Error(`build ${r.status}`);
        publishBuild({ id: d.id, ttsVoice: d.ttsVoice, auth: d.auth, trunkUrl: d.trunkUrl }); // the door's auth mode (lib/auth-mode.ts)
        if (d.ttsVoice) sessionStorage.setItem('oz-tts-voice', d.ttsVoice);
        if (d.id === 'unknown') return;
        const runs = BOOT || sessionStorage.getItem(key);
        if (!runs) {
          sessionStorage.setItem(key, d.id);
        } else if (runs !== d.id) {
          // never a loop: a page and an /api/build that keep disagreeing (two doors on two
          // builds) get one reload per build per ten minutes
          const last = (sessionStorage.getItem(`${key}-reload`) || '').split('@');
          if (last[0] === d.id && Date.now() - Number(last[1] || 0) < 10 * 60_000) return;
          reload(d.id);
          return;
        }
        later(5 * 60_000);
      } catch {
        // the channel ate it (or the box is between lives): again soon, not on the next wake
        later(10_000);
      }
    };
    const onPin = (e: Event) => {
      if ((e as CustomEvent).detail === 'pinned') void check();
    };
    const onVis = () => {
      if (document.hidden) return;
      woke();
      void check();
    };
    void check();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('bifrost-pin', onPin);
    window.addEventListener('online', onVis);
    return () => {
      if (retry) clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('bifrost-pin', onPin);
      window.removeEventListener('online', onVis);
    };
  }, []);
  return null;
}
