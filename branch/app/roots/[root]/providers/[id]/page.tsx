'use client';

/** /roots/[root]/providers/[id]: one model server of a root — where it runs, whether it answers, what it holds in memory; every model it has
 *  in memory or could load, with its size and what it is used for; and, for a saved provider, edit and delete. The server is only read: it
 *  is often shared (every root runs on the Mac's), and unloading a model there would cut the replies of all of them. The install provider
 *  alone is read-only: its address and key are the start file's. */
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ProviderEdit } from '@/components/provider-edit';
import { PROVIDER_SAID } from '@/components/root-providers';
import { useRootIdentity } from '@/components/root-identity';
import { OldNote, SvHead } from '@/components/sv';
import {
  type Model,
  type ModelServer,
  fitsWord,
  gb,
  memoryLine,
  normalizeServers,
  perfNote,
  perfRows,
  placeLine,
  split,
} from '@/lib/models-view';
import { type ProvidersState, normalizeProvidersResponse } from '@/lib/providers';
import { useRootBundle } from '@/lib/use-root-bundle';
import {
  type Uses,
  type Voices,
  address,
  isLoopback,
  mergeProviders,
  normalizeUses,
  shownName,
  usedFor,
} from '@/lib/uses';

const POLL_MS = 10_000;
/** how many of the models that could be loaded show before "+ N more" */
const SHOWN = 3;

export default function Page() {
  const root = useRootIdentity().id;
  const { id } = useParams<{ id: string }>();
  let pid = id;
  try {
    pid = decodeURIComponent(id);
  } catch {
    /* as typed */
  }
  return <Provider key={`${root}/${pid}`} rootId={root} pid={pid} />;
}

function Provider({ rootId, pid }: { rootId: string; pid: string }) {
  const { label, slug } = useRootIdentity();
  const b = useRootBundle(rootId);
  const router = useRouter();
  const enc = encodeURIComponent(rootId);
  const [list, setList] = useState<ProvidersState | null>(null);
  const [servers, setServers] = useState<ModelServer[] | null>(null);
  const [serversOld, setServersOld] = useState(false);
  const [uses, setUses] = useState<Uses | null>(null);
  const [voices, setVoices] = useState<Voices | null>(null);
  const [editing, setEditing] = useState(false);
  const [said, setSaid] = useState('');

  const load = useCallback(async () => {
    const get = async (url: string) => {
      const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) }).catch(() => null);
      return { ok: !!r?.ok, body: r ? ((await r.json().catch(() => null)) as unknown) : null };
    };
    await Promise.all([
      get(`/api/roots/${enc}/provider`).then((r) => r.ok && setList(normalizeProvidersResponse(r.body))),
      get(`/api/roots/${enc}/models`).then((r) => {
        if (r.ok) setServers(normalizeServers(r.body));
        setServersOld(!r.ok && !!(r.body as { outdated?: boolean } | null)?.outdated);
      }),
      get(`/api/roots/${enc}/uses`).then((r) => setUses(r.ok ? normalizeUses(r.body) : null)),
      get(`/api/voices${b.isHome ? '' : `?root=${enc}`}`).then((r) => {
        const d = r.ok ? (r.body as Voices | null) : null;
        if (d && Array.isArray(d.voices)) setVoices(d);
      }),
    ]);
  }, [enc, b.isHome]);

  useEffect(() => {
    void load();
    const again = () => {
      if (!document.hidden) void load();
    };
    const every = setInterval(again, POLL_MS);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  const reachable = b.reachable || b.isHome || !b.loaded;
  const line = mergeProviders(list?.providers ?? []).find(({ p, twin }) => p.id === pid || twin === pid);
  const p = line?.p;
  const where = p ? address(p.baseURL) : '';
  const server = p
    ? (servers?.find((s) => s.host === where) ??
      servers?.find((s) => s.names.includes(p.name) || s.names.includes(p.id)))
    : undefined;

  const place = p
    ? p.runsOn
      ? `${p.runsOn} · ${where}`
      : server && server.place !== 'local' && !isLoopback(where)
        ? `${placeLine(server, label)} · ${where}`
        : where
    : '';

  const ctx = {
    uses: uses?.uses ?? [],
    hosts: Object.fromEntries((list?.providers ?? []).map((x) => [x.id, address(x.baseURL)])),
    voices,
    root: label,
    isHome: b.isHome,
  };

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="provider-page"
      data-root={rootId}
      data-provider={pid}
    >
      <SvHead what={p?.name ?? pid} root={label} />
      {!b.reachable && !b.isHome && b.loaded && (
        <p className="note" data-testid="root-off">
          {label} is off: last known
        </p>
      )}
      {!list ? (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">loading…</p>
      ) : !list.available ? (
        <OldNote root={label} what="providers" />
      ) : !p ? (
        <p className="note" data-testid="provider-none">
          no such provider on {label}
        </p>
      ) : (
        <>
          <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="provider-facts">
            <h2>provider</h2>
            <ul className="oz-kv">
              <Fact k="runs on" v={place || 'no url'} />
              <li>
                <span>state</span>
                <span
                  data-testid="provider-state"
                  style={{
                    color:
                      p.reachable === true
                        ? 'var(--oz-success)'
                        : p.reachable === false
                          ? 'var(--oz-danger)'
                          : 'var(--oz-dim)',
                  }}
                >
                  {p.reachable === true ? 'reachable ✓' : p.reachable === false ? 'unreachable ✗' : 'not checked'}
                </span>
                <span />
              </li>
              {server && memoryLine(server.memory) && <Fact k="memory" v={memoryLine(server.memory)} />}
              {server && perfRows(server).filter(([k]) => k !== 'memory').map(([k, v]) => <Fact key={k} k={k} v={v} />)}
            </ul>
            {server && perfNote(server) && <p className="sv-foot">{perfNote(server)}</p>}
            {server?.error && (
              <p className="note text-[var(--oz-danger)]!" data-testid="server-error">
                {server.host} {server.error}
              </p>
            )}
            {p.env && (
              <p className="note" data-testid="provider-env">
                picked at install · set in {label}&apos;s start file
              </p>
            )}
          </section>

          <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="provider-models">
            <h2>models</h2>
            <div>
              {server ? (
                <ServerModels server={server} used={(m) => usedFor(server, m, ctx)} />
              ) : (
                <>
                  {serversOld && (
                    <p className="sv-sub mt-0!" data-testid="models-old">
                      {label} needs an update for what is loaded
                    </p>
                  )}
                  {p.models.length ? (
                    <ul className="sv-list" data-testid="models-rest">
                      {p.models.map((id) => (
                        <ModelRow
                          key={id}
                          model={{ id, loaded: null }}
                          name={shownName(id, p.models)}
                          sub={usedFor({ host: where, names: [p.id, p.name] }, { id }, ctx)}
                        />
                      ))}
                    </ul>
                  ) : (
                    <p className="sv-sub mt-0!">{servers || serversOld ? 'it lists no model' : 'asking the server…'}</p>
                  )}
                </>
              )}
            </div>
          </section>

          {said && (
            <p className="note text-[var(--oz-success)]!" data-testid="provider-saved">
              {said}
            </p>
          )}

          {!p.env &&
            (editing ? (
              <section className="oz-blk" data-testid="provider-edit">
                <ProviderEdit
                  rootId={rootId}
                  reachable={reachable}
                  editing={p}
                  onCancel={() => setEditing(false)}
                  onSaved={async (line) => {
                    setSaid(line);
                    setEditing(false);
                    await load();
                  }}
                  onRemoved={(gone) => {
                    try {
                      sessionStorage.setItem(PROVIDER_SAID, gone);
                    } catch {
                      /* private mode */
                    }
                    router.replace(`/roots/${encodeURIComponent(slug)}/harnesses/root`);
                  }}
                />
              </section>
            ) : (
              <button
                type="button"
                className="oz-k h-11 w-full"
                disabled={!reachable}
                data-testid="provider-edit-btn"
                onClick={() => {
                  setSaid('');
                  setEditing(true);
                }}
              >
                edit
              </button>
            ))}
        </>
      )}
    </main>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <li data-testid={`fact-${k.replace(' ', '-')}`}>
      <span>{k}</span>
      <span>{v}</span>
      <span />
    </li>
  );
}

/** in memory now · could be loaded · nobody says */
function ServerModels({ server, used }: { server: ModelServer; used: (m: Model) => string }) {
  const { loaded, could, rest } = split(server);
  const ids = server.models.map((m) => m.alias || m.id);
  // what this root uses first
  const ordered = (models: Model[]) =>
    models
      .map((m) => ({ m, what: used(m) }))
      .sort((a, b) => Number(b.what.startsWith('used')) - Number(a.what.startsWith('used')));
  const rows = (models: { m: Model; what: string }[], could = false) =>
    models.map(({ m, what }) => (
      <ModelRow
        key={m.id}
        model={m}
        name={shownName(m.alias || m.id, ids)}
        sub={[
          what,
          m.loading ? 'loading now' : '',
          could && (m.fits === 'no' || m.fits === 'room') ? fitsWord(m) : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      />
    ));
  const offered = ordered(could);
  const first = Math.max(SHOWN, offered.filter((x) => x.what.startsWith('used')).length);
  // a server that only lists names says neither
  const unsaid = loaded.length === 0 && could.length === 0;
  return (
    <>
      {unsaid && rest.length > 0 && !server.error && (
        <p className="sv-sub mt-0!" data-testid="unsaid">
          {server.kind === 'hosted' ? 'a service: nothing to load' : 'its server doesn’t say what is loaded'}
        </p>
      )}
      {loaded.length > 0 && (
        <>
          <Count title="loaded now" n={loaded.length} />
          <ul className="sv-list" data-testid="models-loaded">
            {rows(ordered(loaded))}
          </ul>
        </>
      )}
      {!server.error && loaded.length === 0 && could.length > 0 && (
        <p className="sv-sub mt-0!" data-testid="none-loaded">
          nothing is loaded: the next message loads its model first
        </p>
      )}
      {could.length > 0 && (
        <>
          <Count title="can be loaded" n={could.length} />
          <ul className="sv-list" data-testid="models-could">
            {rows(offered.slice(0, first), true)}
          </ul>
          {offered.length > first && (
            <details data-testid="models-more">
              <summary className="cursor-pointer text-[10.5px] text-[var(--oz-dim)]">
                + {offered.length - first} more ›
              </summary>
              <ul className="sv-list">{rows(offered.slice(first), true)}</ul>
            </details>
          )}
        </>
      )}
      {rest.length > 0 && (
        <ul className="sv-list" data-testid="models-rest">
          {rows(ordered(rest))}
        </ul>
      )}
    </>
  );
}

function Count({ title, n }: { title: string; n: number }) {
  return (
    <p className="sv-lbl mt-3 first:mt-0">
      <b>{title}</b>
      <span>{n}</span>
    </p>
  );
}

function ModelRow({ model, name, sub }: { model: Model; name: string; sub: string }) {
  return (
    <li data-testid="model-row" data-model={model.id}>
      <div className="sv-r1">
        <span className="nm">{name}</span>
        {!!gb(model.size) && <span className="go dim">{gb(model.size)}</span>}
      </div>
      {sub && <span className="sv-sub block">{sub}</span>}
    </li>
  );
}
