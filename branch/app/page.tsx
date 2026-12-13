'use client';

/** / — the tree. Redirects to the roots list (the app's own home); the walk is NOT here (owner
 *  12-13 refinement: it runs only from the settings entry or the first-claim flow — /walk, which
 *  the gate serves in place of / on an unclaimed install). A small pre-paint line keeps the
 *  white flash away. */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ROOTS_PATH } from '@/lib/home-path-of';

export default function HomePage() {
  const router = useRouter();
  useEffect(() => {
    router.replace(ROOTS_PATH);
  }, [router]);
  return (
    <main className="relative mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center">
      <p className="dim small">the tree…</p>
    </main>
  );
}
