'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { openSessionFrom } from '@/lib/back-nav';
import { initDiag } from '@/lib/diag';
import { outboxJobs, outboxReplay } from '@/lib/wire';

/** Mounts once from the root layout: starts diagnostics recording and
 *  registers the service worker (notifications + PWA install). */
export function DiagBoot() {
  const router = useRouter();
  useEffect(() => {
    initDiag();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
        /* SW is optional */
      });
    }
    // a notification tap (public/sw.js): open that session by walking this page's history
    const onSw = (e: MessageEvent) => {
      const slug = e.data?.bifrostOpenSession;
      if (typeof slug !== 'string' || !slug) return;
      e.ports?.[0]?.postMessage(1);
      openSessionFrom(slug, (h) => router.replace(h));
    };
    navigator.serviceWorker?.addEventListener('message', onSw);
    // what an earlier page of this phone queued and could not deliver (a "fix this" report
    // cut by a reload, a swipe, the phone killing the tab): sent now, and on every wake
    const replay = () => {
      if (!document.hidden && outboxJobs().length) void outboxReplay();
    };
    replay();
    document.addEventListener('visibilitychange', replay);
    return () => {
      document.removeEventListener('visibilitychange', replay);
      navigator.serviceWorker?.removeEventListener('message', onSw);
    };
  }, [router]);
  return null;
}
