'use client';

/** /session/<slug>/settings — the session's own settings (name, role, runs on, model, think; delete). The page is the component
 *  components/app/session-settings.tsx; a root's settings page renders the same component for that root's MAIN (rev 3.1, P5).
 *  MAIN's own address (`main`, and a joined root's proxy `main-<root>`) is no page any more: it REPLACES itself with that root's settings
 *  page at #main (home: /settings#main; another root: /roots/<root>/settings#main), so the phone's back never returns to it. */
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { SessionSettings } from '@/components/app/session-settings';
import { rootHref, rowsOfTree } from '@/lib/root-names';
import { proxySlug } from '@/lib/root-switch';
import { isMainSlug } from '@/lib/tree-first';

export default function SessionSettingsPage() {
  const router = useRouter();
  const params = useParams<{ slug: string }>();
  const slug = params?.slug || '';
  // a session whose slug looks like a MAIN proxy (`main-<root>`) is asked about before it is shown: only its own record says whose MAIN it is
  const maybeProxy = /^main-/.test(slug);
  const [plain, setPlain] = useState(!maybeProxy);
  useEffect(() => {
    if (!slug) return;
    if (isMainSlug(slug)) {
      router.replace('/settings#main');
      return;
    }
    if (!maybeProxy) return;
    let live = true;
    void (async () => {
      try {
        const sr = await fetch(`/api/session/${encodeURIComponent(slug)}`, { cache: 'no-store' });
        const info = sr.ok ? ((await sr.json()) as { root?: string | null }) : null;
        const root = info?.root || null;
        if (live && root && slug === proxySlug(root)) {
          const tr = await fetch('/api/roots', { cache: 'no-store' });
          const rows = tr.ok ? rowsOfTree(await tr.json()) : [];
          if (live) router.replace(rootHref(root, rows, '/settings') + '#main');
          return;
        }
      } catch {
        /* not a proxy we can name: it is a session like any other */
      }
      if (live) setPlain(true);
    })();
    return () => {
      live = false;
    };
  }, [slug, maybeProxy, router]);
  if (isMainSlug(slug) || !plain) return null;
  return <SessionSettings slug={slug} />;
}
