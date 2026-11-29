'use client';

import { useEffect } from 'react';
import { initDiag } from '@/lib/diag';
import { outboxJobs, outboxReplay } from '@/lib/wire';

/** Mounts once from the root layout: starts diagnostics recording and
 *  registers the service worker (notifications + PWA install). */
export function DiagBoot() {
  useEffect(() => {
    initDiag();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
        /* SW is optional */
      });
    }
    // what an earlier page of this phone queued and could not deliver (a "fix this" report
    // cut by a reload, a swipe, the phone killing the tab): sent now, and on every wake
    const replay = () => {
      if (!document.hidden && outboxJobs().length) void outboxReplay();
    };
    replay();
    document.addEventListener('visibilitychange', replay);
    return () => document.removeEventListener('visibilitychange', replay);
  }, []);
  return null;
}
