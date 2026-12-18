/** Every page of one computer — its home, its settings, its artifacts — wears the world picked
 *  for it from the first paint: asked here, on the server, and painted before React runs
 *  (lib/world-seed.ts). Home's pages keep the app's world.
 *
 *  The [root] segment is the computer's NAME (/roots/thor); its id (thor-2) still opens it and is
 *  moved to the name (components/root-identity.tsx). */
import { RootIdentityProvider } from '@/components/root-identity';
import { WorldPrePaint } from '@/components/world-prepaint';
import { rootOfParam } from '@/lib/root-param';
import { rootPage } from '@/lib/root-world';

// the world is the brain's word now, never a build-time copy
export const dynamic = 'force-dynamic';

export default async function RootSegment({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ root: string }>;
}) {
  const segment = rootOfParam((await params).root);
  const { ident, seed } = await rootPage(segment);
  return (
    <>
      <WorldPrePaint seed={seed} />
      <RootIdentityProvider segment={segment} initial={ident}>
        {children}
      </RootIdentityProvider>
    </>
  );
}
