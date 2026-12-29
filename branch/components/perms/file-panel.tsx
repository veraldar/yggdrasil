'use client';

/** One artifact's keys (the artifacts page): open · link · rename · delete, whose it is and what other
 *  roots may do with it. Rename and delete are the root's own brain's doing (lib/permissions.ts):
 *  delete is there only once it is turned on for that root, and asks first; a root that is off is
 *  read-only, and nothing waits to happen later. A change shows only once the root did it. */
import { useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { useCopyLink } from '@/lib/copy-link';
import { othersMay, seenAgo } from '@/lib/permissions';
import { usePermissions } from '@/lib/permissions-client';

export type PanelFile = {
  name: string;
  /** the root it belongs to: its id and what it is called */
  root: string;
  label: string;
  off: boolean;
  builtin: boolean;
};

/** why a new name will not do, or '' */
export function badName(from: string, to: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(to) || to.includes('..'))
    return 'Letters, digits, “.”, “-” and “_” only.';
  const ext = (n: string) => (n.includes('.') ? n.slice(n.lastIndexOf('.')).toLowerCase() : '');
  if (ext(from) !== ext(to)) return `Keep the ${ext(from) || 'same'} ending.`;
  return '';
}

export function FilePanel({
  file,
  src,
  onOpen,
  onRenamed,
  onDeleted,
  onUnknown,
}: {
  file: PanelFile;
  src: string;
  onOpen: () => void;
  onRenamed: (name: string) => void;
  onDeleted: () => void;
  /** a change went unanswered: the list is read again */
  onUnknown: () => void;
}) {
  const { answer } = usePermissions(file.root);
  const p = answer?.kind === 'ok' ? answer.p : null;
  const offAnswer = answer?.kind === 'off' ? answer.seen : answer?.kind === 'ok' ? answer.off?.seen : null;
  const off = file.off || offAnswer != null;
  const old = answer?.kind === 'unsupported';
  const { copied, copy } = useCopyLink(src);
  const [name, setName] = useState<string | null>(null); // the rename box
  const [ask, setAsk] = useState(false); // "Delete <name>?"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const can = !off && !old && !file.builtin && !!p && !busy;
  const mayDelete = !!p?.phone.delete_artifacts;
  const url = `/api/roots/${encodeURIComponent(file.root)}/artifacts/${encodeURIComponent(file.name)}`;

  async function send(method: 'PATCH' | 'DELETE', body?: { name: string }) {
    setBusy(true);
    setError('');
    const verb = method === 'DELETE' ? 'deleted' : 'renamed';
    try {
      const r = await fetch(url, {
        method,
        ...(body && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.ok) return true;
      const d = (await r.json().catch(() => null)) as {
        error?: unknown;
        offline?: unknown;
        unsupported?: unknown;
      } | null;
      setError(
        d?.offline === true
          ? `${file.label} is off — nothing was ${verb}.`
          : d?.unsupported === true
            ? `${file.label} needs an update for this.`
            : `Not ${verb}: ${typeof d?.error === 'string' && d.error ? d.error : `${file.label} refused it (${r.status})`}`
      );
    } catch {
      setError(`${file.label} did not answer — cannot tell if it was ${verb}.`);
      onUnknown();
    } finally {
      setBusy(false);
    }
    return false;
  }

  const rename = async (to: string) => {
    if (to === file.name) return setName(null);
    const bad = badName(file.name, to);
    if (bad) return setError(bad);
    if (await send('PATCH', { name: to })) {
      setName(null);
      onRenamed(to);
    }
  };

  return (
    <div className="oz-file" data-testid="file-panel" data-name={file.name} data-off={off ? '' : undefined}>
      <h2 className={off ? 'oz-gone' : ''}>{file.name}</h2>
      <div>
        <p className="who" data-testid="file-root">
          {file.label} · {off ? `last seen ${seenAgo(offAnswer || 0) || 'never'}` : 'on'}
        </p>
        <p className="text-[13px]" data-testid="file-made">
          {file.builtin ? 'Part of the app.' : `Made by ${file.label}.`}
        </p>
        <p className="text-[13px]" data-testid="file-others">
          {off ? <b>read-only</b> : p ? othersMay(p) : ''}
        </p>
      </div>

      {name === null ? (
        <div className={`keys ${off ? 'oz-gone' : ''}`}>
          <button type="button" className="oz-k" disabled={off} data-testid="file-open" onClick={onOpen}>
            <LineIcon name="external" size={14} />
            open
          </button>
          <button
            type="button"
            className={`oz-k ${copied ? 'ok' : ''}`}
            disabled={off}
            data-testid="file-link"
            onClick={copy}
          >
            <LineIcon name={copied ? 'check' : 'copy'} size={14} />
            {copied ? 'copied' : 'link'}
          </button>
          {!file.builtin && (
            <button
              type="button"
              className="oz-k"
              disabled={!can}
              data-testid="file-rename"
              onClick={() => {
                setError('');
                setAsk(false);
                setName(file.name);
              }}
            >
              rename
            </button>
          )}
          {!file.builtin && mayDelete && !off && (
            <button
              type="button"
              className="oz-k red"
              disabled={!can}
              data-testid="file-delete"
              onClick={() => {
                setError('');
                setAsk(true);
              }}
            >
              delete
            </button>
          )}
        </div>
      ) : (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void rename(name.trim());
          }}
        >
          <input
            className="oz-field"
            value={name}
            autoFocus
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="new name"
            data-testid="file-name"
            disabled={busy}
            onChange={(e) => {
              setError('');
              setName(e.target.value);
            }}
          />
          <div className="keys">
            <button type="submit" className="oz-k ok" disabled={busy || off} data-testid="file-save">
              {busy ? 'saving…' : 'save'}
            </button>
            <button type="button" className="oz-k" disabled={busy} data-testid="file-cancel" onClick={() => setName(null)}>
              cancel
            </button>
          </div>
        </form>
      )}

      {ask && mayDelete && !off && (
        <div className="oz-box p-3" role="alertdialog" aria-label={`Delete ${file.name}?`} data-testid="file-confirm">
          <p className="mb-2.5 text-[12.5px] [overflow-wrap:anywhere]">
            Delete {file.name}? It is gone for good.
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="oz-k red flex-1"
              disabled={busy}
              data-testid="file-delete-yes"
              onClick={async () => {
                if (await send('DELETE')) onDeleted();
                else setAsk(false);
              }}
            >
              {busy ? 'deleting…' : 'Delete'}
            </button>
            <button type="button" className="oz-k flex-1" disabled={busy} data-testid="file-keep" onClick={() => setAsk(false)}>
              Keep
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="bad" role="alert" data-testid="file-error">
          {error}
        </p>
      )}
      {old && !file.builtin && (
        <p className="why" data-testid="file-old">
          {file.label} needs an update to rename or delete.
        </p>
      )}
      {p && !off && !file.builtin && !mayDelete && (
        <p className="why" data-testid="file-delete-off">
          delete is off on {file.label} ·{' '}
          <Link href={`/roots/${encodeURIComponent(file.root)}/permissions`}>permissions ›</Link>
        </p>
      )}
    </div>
  );
}
