'use client';

/** /roots/[root]/roles/[name] — one role, the full editor, on any root (components/role-editor). */
import { use } from 'react';
import { RoleEditor } from '@/components/role-editor';
import { rootOfParam } from '@/lib/root-param';

export default function Page({ params }: { params: Promise<{ root: string; name: string }> }) {
  const p = use(params);
  const root = rootOfParam(p.root);
  const name = rootOfParam(p.name);
  return <RoleEditor key={`${root}/${name}`} rootId={root} name={name} />;
}
