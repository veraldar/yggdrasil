'use client';

/** /roots/[root]/artifacts — that computer's artifacts: the /artifacts page itself, scoped to it
 *  (components/app/artifacts-screen), opened from the artifacts key of its own page. */
import { useRootIdentity } from '@/components/root-identity';
import { ArtifactsScreen } from '@/components/app/artifacts-screen';

export default function RootArtifactsPage(_: { params: Promise<{ root: string }> }) {
  const { id, slug, label } = useRootIdentity();
  return <ArtifactsScreen key={id} root={id} name={label} slug={slug} />;
}
