'use client';

/** /roots/[root]/permissions/[pair] — what one other root may do on this one. */
import { useParams } from 'next/navigation';
import { PermissionsScreen } from '@/components/perms/permissions-screen';
import { useRootIdentity } from '@/components/root-identity';

export default function PairPermissionsPage() {
  const { id, slug, label } = useRootIdentity();
  const raw = String(useParams<{ pair: string }>().pair || '');
  let pair = raw;
  try {
    pair = decodeURIComponent(raw);
  } catch {
    /* as typed */
  }
  return (
    <PermissionsScreen
      key={`${id} ${pair}`}
      root={id}
      label={label}
      slug={encodeURIComponent(slug)}
      pair={pair}
    />
  );
}
