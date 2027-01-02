'use client';

/** /roots/[root]/models: no page any more — which model does what is the `models` block of the root's settings page. The old address
 *  REPLACES itself with it (home: /settings#models; another root: /roots/<root>/settings#models), so the phone's back never returns here. */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useRootIdentity } from '@/components/root-identity';

export default function Page(_: { params: Promise<{ root: string }> }) {
  const { id, slug } = useRootIdentity();
  const router = useRouter();
  useEffect(() => {
    let live = true;
    void (async () => {
      const r = await fetch(`/api/roots/${encodeURIComponent(id)}/settings`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null);
      const s = r?.ok ? ((await r.json().catch(() => null)) as { home?: boolean } | null) : null;
      if (live) router.replace(`${s?.home ? '' : `/roots/${encodeURIComponent(slug)}`}/settings#models`);
    })();
    return () => {
      live = false;
    };
  }, [id, slug, router]);
  return null;
}
