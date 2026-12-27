'use client';

/** /roots/[root]/models: the models this root runs on (owner 12-27). One block per model server its providers name:
 *  what is in memory now, what could be loaded, and how fast it is. Reading only: a server is often shared (every root
 *  runs on the Mac's), and unloading a model there would cut the replies of all of them. */
import { useCallback, useEffect, useState } from 'react';
import { useRootIdentity } from '@/components/root-identity';
import { SvHead } from '@/components/sv';
import {
  type Model,
  type ModelServer,
  fitsWord,
  modelLine,
  modelName,
  normalizeServers,
  perfNote,
  perfRows,
  placeLine,
  split,
} from '@/lib/models-view';
import { useRootBundle } from '@/lib/use-root-bundle';

const POLL_MS = 10_000;

export default function Page(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <Models key={root} rootId={root} />;
}

function Models({ rootId }: { rootId: string }) {
  const { label } = useRootIdentity();
  // wears the root's own world, as its other settings pages do
  useRootBundle(rootId);
  const [servers, setServers] = useState<ModelServer[] | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/models`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      const d = (await r.json().catch(() => null)) as { error?: string; outdated?: boolean } | null;
      if (!r.ok) return setErr(d?.outdated ? `${label} needs an update for this` : `${label} did not answer`);
      setServers(normalizeServers(d));
      setErr('');
    } catch {
      setErr(`${label} did not answer`);
    }
  }, [rootId, label]);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6" data-testid="models-page" data-root={rootId}>
      <SvHead what="models" root={label} />
      {err && (
        <p className="note" role="alert" data-testid="models-error">
          {err}
        </p>
      )}
      {!servers && !err && <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">loading…</p>}
      {servers?.length === 0 && <p className="note">{label} has no model yet</p>}
      {servers?.map((s) => <Server key={`${s.host} ${s.names.join()}`} s={s} root={label} stale={!!err} />)}
    </main>
  );
}

function Server({ s, root, stale }: { s: ModelServer; root: string; stale: boolean }) {
  const { loaded, could, rest } = split(s);
  const perf = perfRows(s);
  const note = perfNote(s);
  return (
    <section className={`oz-blk ${stale ? 'oz-gone' : ''}`} data-testid="model-server" data-host={s.host}>
      <h2 className="hd">
        {s.host}
        <span className="r">{placeLine(s, root)}</span>
      </h2>
      <div>
        {s.error && (
          <p className="sv-sub mt-0!" data-testid="server-error">
            {s.host} {s.error}
          </p>
        )}
        {perf.length > 0 && (
          <ul className="oz-kv" data-testid="server-perf">
            {perf.map(([k, v]) => (
              <li key={k}>
                <span>{k}</span>
                <span>{v}</span>
                <span />
              </li>
            ))}
          </ul>
        )}
        {note && <p className="sv-foot mt-1.5">{note}</p>}
        <Rows title="loaded now" id="loaded" models={loaded} />
        {!s.error && loaded.length === 0 && could.length > 0 && (
          <p className="sv-sub mt-3" data-testid="none-loaded">
            nothing is loaded: the next message loads its model first
          </p>
        )}
        <Rows title="could be loaded" id="could" models={could} />
        <Rows title={s.kind === 'hosted' ? 'used here' : 'models'} id="rest" models={rest} />
      </div>
    </section>
  );
}

function Rows({ title, id, models }: { title: string; id: string; models: Model[] }) {
  if (!models.length) return null;
  return (
    <>
      <p className="sv-lbl mt-3">
        <b>{title}</b>
        <span>{models.length}</span>
      </p>
      <ul className="sv-list" data-testid={`models-${id}`}>
        {models.map((m) => (
          <li key={m.id} data-testid="model-row" data-model={m.id}>
            <div className="sv-r1">
              <span className="nm">{modelName(m)}</span>
              {m.used && <span className="sv-tag ok">in use here</span>}
              {fitsWord(m) && <span className="go dim">{fitsWord(m)}</span>}
            </div>
            {modelLine(m) && <span className="sv-sub block">{modelLine(m)}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}
