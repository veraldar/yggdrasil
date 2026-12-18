'use client';

/** /roots/[root]/roles — every role on this root (storyboard A9/H5): `[TAG] name` + `default` or
 *  `set here`, the harness and model under it, and why a role will not start. Roles my defaults
 *  carry that this root lacks sit greyed with "add". A row opens the full editor. */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LineIcon } from '@/components/line-icon';
import { SharedPrompt } from '@/components/shared-prompt';
import { SvHead } from '@/components/sv';
import { byRole, roleTag } from '@/lib/agents';
import { harnessLabel, roleWarning } from '@/lib/harnesses';
import { missingRoles, resetBody, roleState } from '@/lib/role-defaults';
import { useRootIdentity } from '@/components/root-identity';
import { useRootBundle } from '@/lib/use-root-bundle';

export default function Page(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <Roles key={root} rootId={root} />;
}

function Roles({ rootId }: { rootId: string }) {
  const enc = encodeURIComponent(rootId);
  const ident = useRootIdentity();
  const rootName = ident.label;
  const hs = encodeURIComponent(ident.slug);
  const router = useRouter();
  const b = useRootBundle(rootId, { rows: true, defaults: true });
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  const roles = useMemo(() => [...(b.settings?.roles ?? [])].sort(byRole), [b.settings?.roles]);
  const defs = b.defaults?.roles ?? null;
  const missingSorted = useMemo(
    () => missingRoles(defs, roles).sort((x, y) => byRole({ name: x }, { name: y })),
    [defs, roles]
  );
  const setHere = roles.filter((r) => roleState(r, defs?.[r.name]) === 'set here').length;
  const rootDefault = b.rows?.find((r) => r.name === 'root')?.default_model || null;

  async function add(role: string) {
    const d = defs?.[role];
    if (!d) return;
    setBusy(role);
    setErr('');
    try {
      const r = await fetch(`/api/roots/${enc}/agent/${encodeURIComponent(role)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(resetBody(d)),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) return setErr(j?.error || `${rootName} did not add it (${r.status})`);
      await b.reload();
    } catch {
      setErr(`${rootName} did not answer`);
    } finally {
      setBusy('');
    }
  }

  const ok = /^[A-Za-z0-9_-]{1,40}$/.test(name.trim());
  const create = () => {
    const n = name.trim();
    if (!ok) return;
    router.push(`/roots/${hs}/roles/${n}${roles.some((r) => r.name === n) ? '' : '?new=1'}`);
  };

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="roles-page"
      data-root={rootId}
    >
      <SvHead href={`/roots/${hs}/settings`} back="settings" what="roles" root={rootName} />

      {!b.settings && (
        <p className="pt-6 text-center text-xs text-[var(--oz-dim)]">
          {b.settingsErr || 'loading…'}
        </p>
      )}

      {b.settings && (
        <>
          {!b.reachable && !b.isHome && (
            <p className="note" data-testid="root-off">
              {rootName} is off: last known
            </p>
          )}
          <section className={`oz-blk ${b.reachable ? '' : 'oz-gone'}`}>
            <h2 className="hd">
              roles
              <span className="r" data-testid="roles-count">
                {roles.length}
                {defs ? (setHere ? ` · ${setHere} set here` : ' · same on every root') : ''}
              </span>
            </h2>
            <ul className="sv-list" data-testid="roles-list">
              {roles.map((r) => {
                const h = r.harness || 'root';
                const state = roleState(r, defs?.[r.name]);
                const model =
                  r.model ||
                  b.rows?.find((x) => x.name === h)?.default_model ||
                  (h === 'root' ? rootDefault : null) ||
                  'default';
                const why = roleWarning(r.harness, b.rows, rootId);
                const label = r.name === 'coordinator' ? 'main' : r.name;
                return (
                  <li
                    key={r.name}
                    data-testid="role-row"
                    data-role={r.name}
                    data-state={state ?? ''}
                  >
                    <Link href={`/roots/${hs}/roles/${encodeURIComponent(r.name)}`}>
                      <span className="sv-r1">
                        <span className="nm">
                          <span className="opacity-60" aria-hidden="true">
                            [{roleTag(r.name)}]
                          </span>{' '}
                          {label}
                        </span>
                        {state && (
                          <span
                            className={`sv-tag ${state === 'set here' ? 'set' : ''}`}
                            data-testid="role-state"
                          >
                            {state}
                          </span>
                        )}
                        <span className="go dim">›</span>
                      </span>
                      <span className="sv-sub" data-testid="role-line">
                        {harnessLabel(h)} · {model}
                      </span>
                    </Link>
                    {why && (
                      <p className="sv-warn" data-testid="role-warn">
                        {label} {why}
                      </p>
                    )}
                  </li>
                );
              })}
              {missingSorted.map((m) => (
                <li key={m} className="sv-gone" data-testid="role-missing" data-role={m}>
                  <span className="sv-r1">
                    <span className="nm">
                      <span className="opacity-60">[{roleTag(m)}]</span>{' '}
                      {m === 'coordinator' ? 'main' : m}
                    </span>
                    <span className="sv-tag">not on this root</span>
                    <button
                      type="button"
                      className="oz-k sm ok ml-auto"
                      disabled={!b.reachable || busy === m}
                      data-testid={`role-add-${m}`}
                      onClick={() => void add(m)}
                    >
                      {busy === m ? 'adding…' : 'add'}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            {err && (
              <p role="alert" className="note text-[var(--oz-danger)]!" data-testid="save-error">
                {err}
              </p>
            )}
            {naming ? (
              <div className="flex gap-1.5">
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && create()}
                  placeholder="name — letters, digits, - _"
                  aria-label="new role name"
                  className="oz-field"
                />
                <button
                  onClick={create}
                  disabled={!ok}
                  className="oz-k ok px-3 disabled:opacity-40"
                >
                  create
                </button>
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setNaming(true)}
                  disabled={!b.reachable}
                  data-testid="new-role"
                  className="oz-k ok h-9 w-full justify-start px-3 text-[12px]"
                >
                  <LineIcon name="plus" size={13} /> new role
                </button>
              </div>
            )}
          </section>
          {b.isHome && <SharedPrompt />}
          <p className="sv-foot px-1" data-testid="defaults-note">
            {defs
              ? 'defaults = my defaults: kept at home, copied to every root · roles and prompts only, never a key'
              : ''}
          </p>
        </>
      )}
    </main>
  );
}
