'use client';

/** /providers — standalone view of the root's providers block (also embedded on /agents and
 *  /roots/[root]/settings). */
import { ProvidersBlock } from '@/components/providers-block';

export default function ProvidersPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      <header className="oz-head justify-start gap-2.5">
        <span className="text-[13px]">providers</span>
      </header>
      <ProvidersBlock />
    </main>
  );
}
