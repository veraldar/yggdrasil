/** Every page of one computer — its home, its settings, its artifacts — wears the world picked
 *  for it from the first paint: asked here, on the server, and painted before React runs
 *  (lib/world-seed.ts). Home's pages keep the app's world. */
import { WorldPrePaint } from '@/components/world-prepaint';
import { rootOfParam } from '@/lib/root-param';
import { rootSeed } from '@/lib/root-world';

// the world is the brain's word now, never a build-time copy
export const dynamic = 'force-dynamic';

export default async function RootSegment({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ root: string }>;
}) {
  const seed = await rootSeed(rootOfParam((await params).root));
  return (
    <>
      <WorldPrePaint seed={seed} />
      {children}
    </>
  );
}
