'use client';

/** Small shared pieces of the Settings v2 pages (/roots/[root]/harnesses · roles): the page
 *  header, the "<root> needs an update for this" panel, and the "may use" switch with its
 *  confirm sheet (storyboard A6/A7). */
import { useState } from 'react';
import { IncognitoMark } from '@/components/perms/incognito';
import { useRootIdentityMaybe } from '@/components/root-identity';
import { type HarnessRow } from '@/lib/harnesses';
import { needsUpdate } from '@/lib/root-outdated';

/** header: "<what> · <root>" (no back key: back is the phone's back) */
export function SvHead({ what, root }: { what: string; root: string }) {
  const ident = useRootIdentityMaybe();
  return (
    <header className="oz-head justify-start gap-2.5">
      <span className="min-w-0 truncate text-[13px]">
        {ident && <IncognitoMark root={ident.id} label={ident.label} />}
        {what}
        <span className="text-[var(--oz-dim)]">
          {' '}
          · <span className="uppercase">{root}</span>
        </span>
      </span>
    </header>
  );
}

/** a part of a joined root that its brain has no route for */
export function OldNote({ root, what }: { root: string; what?: string }) {
  return (
    <p className="sv-old" data-testid="needs-update" data-part={what}>
      {needsUpdate(root)}
    </p>
  );
}

/** "may use" for one harness on one root: a switch; turning it OFF first asks, naming the roles that
 *  run on it there (A7). Returns the switch renderer and the sheet to put once on the page. */
export function useMayUse(
  rootId: string,
  rows: HarnessRow[] | null,
  onDone: () => void | Promise<void>
) {
  const enc = encodeURIComponent(rootId);
  const [ask, setAsk] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  async function put(h: string, on: boolean) {
    setBusy(h);
    setErr('');
    try {
      const r = await fetch(`/api/roots/${enc}/harness/${encodeURIComponent(h)}/may-use`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on }),
      });
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setErr(d?.error || `${rootId} did not save it (${r.status})`);
        return;
      }
      await onDone();
    } catch {
      setErr(`${rootId} did not answer`);
    } finally {
      setBusy('');
      setAsk(null);
    }
  }

  const request = (h: string, on: boolean) => (on ? void put(h, true) : setAsk(h));
  const row = rows?.find((r) => r.name === ask) || null;

  const sheet = row && (
    <>
      <div className="sv-veil" onClick={() => setAsk(null)} aria-hidden="true" />
      <div
        className="sv-sheet"
        role="alertdialog"
        aria-label={`Turn off ${row.label} on ${rootId}?`}
        data-testid="may-use-sheet"
      >
        <h3>
          Turn off {row.label} on {rootId}?
        </h3>
        <p data-testid="may-use-sheet-roles">
          {row.roles.length === 0
            ? 'No role runs on it here.'
            : `${row.roles.length} ${row.roles.length === 1 ? 'role runs' : 'roles run'} on it here. ${
                row.roles.length === 1 ? 'It' : 'They'
              } will not start until you give each one another harness in roles.`}
        </p>
        <p className="dim">{row.label} stays signed in. Other roots keep their own say.</p>
        <div className="two">
          <button
            type="button"
            className="oz-k"
            data-testid="may-use-cancel"
            onClick={() => setAsk(null)}
          >
            cancel
          </button>
          <button
            type="button"
            className="oz-k red"
            data-testid="may-use-off"
            disabled={busy === row.name}
            onClick={() => void put(row.name, false)}
          >
            turn off
          </button>
        </div>
      </div>
    </>
  );

  return { request, sheet, busy, err };
}

/** the "may use · on" switch */
export function MayUsePill({
  row,
  disabled,
  busy,
  onChange,
  long,
}: {
  row: HarnessRow;
  disabled?: boolean;
  busy?: boolean;
  onChange: (on: boolean) => void;
  long?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={row.may_use}
      aria-label={`${row.label} may use`}
      data-testid={`may-use-${row.name}`}
      className="sv-pill"
      disabled={disabled || busy}
      onClick={() => onChange(!row.may_use)}
    >
      {long ? '' : 'may use · '}
      {row.may_use ? 'on' : 'off'}
    </button>
  );
}
