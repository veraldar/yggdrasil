'use client';

/** /roots/[root]/permissions — what other roots may do on this one (components/perms). */
import { PermissionsScreen } from '@/components/perms/permissions-screen';
import { useRootIdentity } from '@/components/root-identity';

export default function RootPermissionsPage(_: { params: Promise<{ root: string }> }) {
  const { id, slug, label } = useRootIdentity();
  return <PermissionsScreen key={id} root={id} label={label} slug={encodeURIComponent(slug)} />;
}
