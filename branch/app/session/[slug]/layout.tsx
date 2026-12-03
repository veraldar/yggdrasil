/** A session that lives on another computer wears that computer's world from the first paint
 *  (owner 12-03: main-omarchy-lab painted home's world, then swapped): where it lives and that
 *  world are asked here, on the server, and painted before React runs (lib/world-seed.ts). Only
 *  the session view itself — its settings page, also under this segment, keeps the app's world. */
import { WorldPrePaint } from '@/components/world-prepaint';
import { sessionSeed } from '@/lib/root-world';

export const dynamic = 'force-dynamic';

const SESSION_VIEW = '^/session/[^/]+/?$';

export default async function SessionSegment({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const seed = await sessionSeed((await params).slug);
  return (
    <>
      <WorldPrePaint seed={seed} only={SESSION_VIEW} />
      {children}
    </>
  );
}
