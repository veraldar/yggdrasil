'use client';

/** /roots/[root]/harnesses/[h] — one program on this root, everything on one screen (storyboard
 *  A6/A7): its status, where its sign-in lives (a terminal hint — Bifrost never holds it), the
 *  root's "may use" switch (off asks first, naming the roles), the default model it starts with,
 *  and which other roots share its sign-in (same host). */
import { use, useEffect, useState } from 'react';
import { MayUsePill, OldNote, SvHead, useMayUse } from '@/components/sv';
import {
  type HarnessRow,
  defaultModelChoices,
  harnessState,
  normalizeHarnesses,
  rolesWithOwnModel,
  sharesSignIn,
} from '@/lib/harnesses';
import { useRootIdentity } from '@/components/root-identity';
import { useRootBundle } from '@/lib/use-root-bundle';

export default function Page({ params }: { params: Promise<{ root: string; h: string }> }) {
  const p = use(params);
  const root = useRootIdentity().id;
  return <Harness key={`${root}/${p.h}`} rootId={root} name={p.h} />;
}

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

function Harness({ rootId, name }: { rootId: string; name: string }) {
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const b = useRootBundle(rootId, { rows: true });
  const mu = useMayUse(rootId, b.rows, b.reload);
  const [at, setAt] = useState(0);
  const [others, setOthers] = useState<{ root: string; rows: HarnessRow[] }[] | null>(null);
  const [text, setText] = useState('');
  const [openModel, setOpenModel] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');

  const row = b.rows?.find((r) => r.name === name);
  const eng = b.settings?.engines?.find((e) => e.name === name);
  useEffect(() => {
    if (b.rows) setAt(Date.now());
  }, [b.rows]);

  // the other roots on this host: their own harness rows, same `host`
  useEffect(() => {
    if (!row?.host) {
      setOthers([]);
      return;
    }
    let stop = false;
    (async () => {
      const t = await fetch('/api/roots', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const names: string[] = [];
      if (t?.home?.name) names.push(t.home.name);
      for (const x of t?.roots ?? []) if (x?.name) names.push(x.name);
      const rest = [...new Set(names)].filter((n) => n !== rootId);
      const got = await Promise.all(
        rest.map(async (r) => {
          const d = await fetch(`/api/roots/${encodeURIComponent(r)}/harness`, {
            cache: 'no-store',
          })
            .then((x) => (x.ok ? x.json() : null))
            .catch(() => null);
          return d ? { root: r, rows: normalizeHarnesses(d) } : null;
        })
      );
      if (!stop) setOthers(got.filter((x): x is { root: string; rows: HarnessRow[] } => !!x));
    })();
    return () => {
      stop = true;
    };
  }, [row?.host, rootId]);

  async function saveModel(model: string | null) {
    setErr('');
    setSaved('');
    const r = await fetch(`/api/roots/${enc}/engine/${encodeURIComponent(name)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { error?: string } | null;
    if (!r?.ok) return setErr(d?.error || `${rootName} did not save it`);
    setSaved(`default model: ${model || 'its own pick'}`);
    setOpenModel(false);
    await b.reload();
  }

  const st = row ? harnessState(row) : null;
  const cur = row?.default_model ?? eng?.model ?? null;
  const models = defaultModelChoices(name, row?.models.length ? row.models : eng?.models || [], cur);
  const free = models.length === 0;
  const runs = row?.runs && row.runs !== cur ? row.runs : null;
  const own = rolesWithOwnModel(name, b.settings?.roles);
  const shares = sharesSignIn(row, others ?? []);
  const label = row?.label || name;

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="harness-page"
      data-root={rootId}
      data-harness={name}
    >
      <SvHead href={`/roots/${hs}/harnesses`} back="harnesses" what={label} root={rootName} />

      {!b.rows || !row ? (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">
          {b.rows && !row ? `${label} is not known on ${rootName}` : b.settingsErr || 'loading…'}
        </p>
      ) : (
        <>
          <section className="oz-blk">
            <h2>{label.toLowerCase()}</h2>
            <ul className="oz-kv">
              <li>
                <span>status</span>
                <span
                  className={
                    st?.kind === 'ok'
                      ? 'text-[var(--oz-success)]'
                      : st?.kind === 'out'
                        ? 'text-[var(--oz-danger)]'
                        : ''
                  }
                  data-testid="harness-status"
                >
                  <i className={`sv-dot ${st?.kind}`} />
                  {st?.text}
                </span>
                <span />
              </li>
              <li>
                <span>checked</span>
                <span>{at ? ago(at) : '…'}</span>
                <span />
              </li>
              {models.length > 0 && (
                <li>
                  <span>models</span>
                  <span data-testid="harness-models">{models.join(' · ')}</span>
                  <span />
                </li>
              )}
            </ul>
          </section>

          {b.rowsFallback && <OldNote root={rootName} what="sign-ins" />}

          <section className="oz-blk">
            <h2>where its sign-in lives</h2>
            <div>
              <p>
                Inside {label} itself, on host {rootName}. Bifrost never reads, copies or stores it.
              </p>
              {row.sign_in_hint && (
                <code className="sv-term" data-testid="sign-in-hint">
                  sign in or out at {rootName}&apos;s terminal:
                  {'\n'}
                  <b>$ {row.sign_in_hint}</b>
                </code>
              )}
            </div>
          </section>

          <section className="oz-blk">
            <h2>may use</h2>
            <div>
              <div className="sv-r1">
                <span className="nm">{rootName} may use it</span>
                <span className="ml-auto">
                  <MayUsePill
                    row={row}
                    long
                    disabled={!b.reachable || !row.installed}
                    busy={mu.busy === name}
                    onChange={(on) => mu.request(name, on)}
                  />
                </span>
              </div>
              <p className="sv-sub" data-testid="harness-roles">
                {row.roles.length === 0
                  ? 'no role runs on it here'
                  : `${row.roles.length} ${row.roles.length === 1 ? 'role runs' : 'roles run'} on it here: ${row.roles.join(' · ')}`}
              </p>
              {mu.err && (
                <p role="alert" className="note text-[var(--oz-danger)]!" data-testid="save-error">
                  {mu.err}
                </p>
              )}
            </div>
          </section>

          {row.installed && (
            <section className="oz-blk">
              <h2>default model</h2>
              <div>
                {free ? (
                  <div className="flex gap-1.5">
                    <input
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={cur || 'empty = its default'}
                      aria-label={`${label} default model`}
                      data-testid="harness-model-text"
                      className="oz-field"
                    />
                    <button
                      type="button"
                      className="oz-k ok px-3"
                      onClick={() => void saveModel(text.trim() || null)}
                    >
                      save
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="oz-k bar flex w-full justify-start px-3"
                      aria-expanded={openModel}
                      data-testid="harness-model"
                      disabled={!b.reachable}
                      onClick={() => setOpenModel((o) => !o)}
                    >
                      <span className="truncate">
                        {cur || 'its own pick'}
                        {runs && ` → ${runs}`}
                      </span>
                    </button>
                    {openModel && (
                      <div className="oz-chips pt-2">
                        {(name === 'claude' ? models : models.slice(0, 12)).map((m) => (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={cur === m}
                            data-testid={`harness-model-${m}`}
                            onClick={() => void saveModel(m)}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {own.length > 0 && (
                  <p className="sv-sub" data-testid="own-models">
                    for new sessions with no model of their own. These roles keep theirs (change it in
                    roles): {own.join(' · ')}
                  </p>
                )}
                {saved && (
                  <p className="note text-[var(--oz-success)]!" data-testid="model-saved">
                    {saved}
                  </p>
                )}
                {err && (
                  <p
                    role="alert"
                    className="note text-[var(--oz-danger)]!"
                    data-testid="save-error"
                  >
                    {err}
                  </p>
                )}
              </div>
            </section>
          )}

          {row.host && others && (
            <section className="oz-blk" data-testid="shares-block">
              <h2>shares this sign-in</h2>
              <div>
                {shares.length > 0 ? (
                  shares.map((r) => (
                    <p key={r} data-testid="shares-row">
                      {r} · same host, same account, same quota
                    </p>
                  ))
                ) : (
                  <p className="sv-sub">no other root uses it</p>
                )}
              </div>
            </section>
          )}
        </>
      )}
      {mu.sheet}
    </main>
  );
}
