'use client';

/** /roots/[root]/harnesses — what runs a session on this root (storyboard A2/A8/H2): `root` first
 *  (built-in · runs on the root's own providers · providers ›), then each program with its sign-in
 *  state and a "may use" switch; programs this host lacks collapse into one line. Roles that will
 *  not start (their harness is absent, signed out or off) are listed under it. */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { MayUsePill, OldNote, SvHead, useMayUse } from '@/components/sv';
import { byRole, roleTag } from '@/lib/agents';
import { absentLine, harnessState, roleWarning } from '@/lib/harnesses';
import { normalizeProvidersResponse } from '@/lib/providers';
import { mergeProviders } from '@/lib/uses';
import { useRootIdentity } from '@/components/root-identity';
import { useRootBundle } from '@/lib/use-root-bundle';

export default function Page(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <Harnesses key={root} rootId={root} />;
}

function Harnesses({ rootId }: { rootId: string }) {
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const b = useRootBundle(rootId, { rows: true });
  const [provNames, setProvNames] = useState<string[] | null>(null);
  const mu = useMayUse(rootId, b.rows, b.reload);

  useEffect(() => {
    fetch(`/api/roots/${enc}/provider`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setProvNames(mergeProviders(normalizeProvidersResponse(d).providers).map(({ p }) => p.name)))
      .catch(() => setProvNames(null));
  }, [enc]);

  const rows = b.rows;
  const installed = (rows ?? []).filter((r) => r.name !== 'root' && r.installed);
  const absent = absentLine(rows ?? []);
  const roles = useMemo(() => [...(b.settings?.roles ?? [])].sort(byRole), [b.settings?.roles]);
  const stuck = roles
    .map((r) => ({ r, why: roleWarning(r.harness, rows, rootId) }))
    .filter((x) => x.why);

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="harnesses-page"
      data-root={rootId}
    >
      <SvHead what="harnesses" root={rootName} />

      {!rows && (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">
          {b.settingsErr || 'loading…'}
        </p>
      )}

      {rows && (
        <>
          {!b.reachable && !b.isHome && (
            <p className="note" data-testid="root-off">
              {rootName} is off: last known
            </p>
          )}
          <section className={`oz-blk ${b.reachable ? '' : 'oz-gone'}`}>
            <h2 className="hd">
              harnesses<span className="r">what runs a session</span>
            </h2>
            <ul className="sv-list" data-testid="harness-list">
              <li data-testid="harness-row" data-harness="root">
                <Link href={`/roots/${hs}/harnesses/root`} data-testid="harness-root">
                  <span className="sv-r1">
                    <b className="font-normal">root</b>
                    <span className="sv-tag">built-in</span>
                    <span className="go">providers ›</span>
                  </span>
                  <span className="sv-sub" data-testid="root-provider-names">
                    runs on {rootName}&apos;s own providers
                    {provNames && provNames.length > 0 ? `: ${provNames.join(' · ')}` : ''}
                  </span>
                </Link>
              </li>
              {installed.map((h) => {
                const st = harnessState(h);
                return (
                  <li key={h.name} data-testid="harness-row" data-harness={h.name}>
                    <div className="sv-r1">
                      <Link
                        href={`/roots/${hs}/harnesses/${h.name}`}
                        className="nm flex-1"
                        data-testid={`harness-${h.name}`}
                      >
                        {h.label}
                      </Link>
                      <MayUsePill
                        row={h}
                        disabled={!b.reachable}
                        busy={mu.busy === h.name}
                        onChange={(on) => mu.request(h.name, on)}
                      />
                    </div>
                    <span className={`sv-st ${st.kind}`} data-testid="harness-state">
                      <i className={`sv-dot ${st.kind}`} />
                      {st.text}
                    </span>
                  </li>
                );
              })}
              {absent && (
                <li>
                  <span className="sv-fold" data-testid="harness-absent">
                    {absent}
                  </span>
                </li>
              )}
            </ul>
            <p className="sv-foot">
              sign-ins stay inside each program on this host · Bifrost keeps none
            </p>
            {mu.err && (
              <p role="alert" className="note text-[var(--oz-danger)]!" data-testid="save-error">
                {mu.err}
              </p>
            )}
            {b.rowsFallback && (
              <div>
                <OldNote root={rootName} what="sign-ins" />
              </div>
            )}
          </section>

          {stuck.length > 0 && (
            <section className="oz-blk" data-testid="stuck-roles">
              <h2 className="hd">roles</h2>
              <ul className="flex flex-col gap-2.5">
                {stuck.map(({ r, why }) => (
                  <li key={r.name}>
                    <Link
                      href={`/roots/${hs}/roles/${encodeURIComponent(r.name)}`}
                      className="oz-k bar flex w-full justify-start px-3"
                    >
                      <span className="truncate">
                        <span className="opacity-60">[{roleTag(r.name)}]</span>{' '}
                        {r.name === 'coordinator' ? 'main' : r.name}
                        {' · '}
                        {rows.find((x) => x.name === (r.harness || 'root'))?.label}
                        {r.model ? ` · ${r.model}` : ''}
                      </span>
                    </Link>
                    <p className="sv-warn" data-testid="role-warn">
                      {r.name === 'coordinator' ? 'main' : r.name} {why}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {mu.sheet}
    </main>
  );
}
