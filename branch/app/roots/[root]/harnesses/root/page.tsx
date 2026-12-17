'use client';

/** /roots/[root]/harnesses/root — the built-in harness and its providers (storyboard A3/A4/A5/H3):
 *  what it is, its default model, its state, then the providers (this root's API keys). */
import { RootProviders } from '@/components/root-providers';
import { SvHead } from '@/components/sv';
import { useRootIdentity } from '@/components/root-identity';
import { useRootBundle } from '@/lib/use-root-bundle';

export default function Page(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <RootHarness key={root} rootId={root} />;
}

function RootHarness({ rootId }: { rootId: string }) {
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const b = useRootBundle(rootId, { rows: true });
  const row = b.rows?.find((r) => r.name === 'root');
  const eng = b.settings?.engines?.find((e) => e.name === 'root');
  const def = row?.default_model || eng?.model || b.settings?.models?.[0] || null;
  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="root-harness-page"
      data-root={rootId}
    >
      <SvHead href={`/roots/${hs}/harnesses`} back="harnesses" what="root" root={rootName} />

      <section className="oz-blk">
        <h2>root · built-in</h2>
        <ul className="oz-kv">
          <li>
            <span>what</span>
            <span>the built-in harness, inside {rootName}&apos;s brain</span>
            <span />
          </li>
          <li>
            <span>default</span>
            <span data-testid="root-default-model">{def || (b.loaded ? 'its own pick' : '…')}</span>
            <span />
          </li>
          <li>
            <span>state</span>
            <span className="text-[var(--oz-success)]">always on · MAIN runs on it</span>
            <span />
          </li>
        </ul>
      </section>

      {!b.reachable && !b.isHome && b.loaded && (
        <p className="note" data-testid="root-off">
          {rootName} is off: last known
        </p>
      )}
      <RootProviders rootId={rootId} reachable={b.reachable || b.isHome || !b.loaded} />
    </main>
  );
}
