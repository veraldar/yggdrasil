'use client';

/** One artifact's keys (the artifacts page): open · link · rename · delete, whose it is and what other
 *  roots may do with it. Rename and delete are the root's own brain's doing (lib/permissions.ts):
 *  delete is there only once it is turned on for that root, and asks first; a root that is off is
 *  read-only, and nothing waits to happen later. A change shows only once the root did it; one whose
 *  answer is lost is never said as "nothing happened" — the page reads the list again. */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { useCopyLink } from '@/lib/copy-link';
import { othersMay, seenAgo, writeOutcome } from '@/lib/permissions';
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
  onLost,
}: {
  file: PanelFile;
  src: string;
  onOpen: () => void;
  onRenamed: (name: string) => void;
  onDeleted: () => void;
  /** a change went unanswered (`to`: the new name of a rename): the page reads the list again and
   *  says what it shows, also when this file is no longer there to hold the line */
  onLost: (to?: string) => void;
}) {
  const { answer } = usePermissions(file.root);
  const p = answer?.kind === 'ok' ? answer.p : null;
  const offAnswer =
    answer?.kind === 'off' ? answer.seen : answer?.kind === 'ok' ? answer.off?.seen : null;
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
  /** does home hold a copy of this file? asked when the confirm or the rename box opens */
  const [homeCopy, setHomeCopy] = useState<{ held: boolean | null; label: string } | null>(null);
  const changing = ask || name !== null;
  useEffect(() => {
    if (!changing) return;
    let live = true;
    setHomeCopy(null);
    fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8_000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d) setHomeCopy(d);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [changing, url]);
  const kept = homeCopy?.held === true ? homeCopy.label : '';

  async function send(method: 'PATCH' | 'DELETE', body?: { name: string }) {
    setBusy(true);
    setError('');
    const verb = method === 'DELETE' ? 'deleted' : 'renamed';
    let status: number | null = null;
    let d: { error?: unknown; unsupported?: unknown } | null = null;
    try {
      const r = await fetch(url, {
        method,
        ...(body && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        // longer than the app's own route waits
        signal: AbortSignal.timeout(40_000),
      });
      status = r.status;
      d = await r.json().catch(() => null);
    } catch {
      /* no answer: it may or may not have been done */
    } finally {
      setBusy(false);
    }
    const outcome = writeOutcome(status, d);
    if (outcome === 'done') return true;
    if (outcome === 'unknown') onLost(body?.name);
    else if (outcome === 'off') setError(`${file.label} is off — nothing was ${verb}.`);
    else if (d?.unsupported === true) setError(`${file.label} needs an update for this.`);
    else
      setError(
        `Not ${verb}: ${typeof d?.error === 'string' && d.error ? d.error : `${file.label} refused it (${status})`}`
      );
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
    <div
      className="oz-file"
      data-testid="file-panel"
      data-name={file.name}
      data-off={off ? '' : undefined}
    >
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
          <button
            type="button"
            className="oz-k"
            disabled={off}
            data-testid="file-open"
            onClick={onOpen}
          >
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
            <button
              type="submit"
              className="oz-k ok"
              disabled={busy || off}
              data-testid="file-save"
            >
              {busy ? 'saving…' : 'save'}
            </button>
            <button
              type="button"
              className="oz-k"
              disabled={busy}
              data-testid="file-cancel"
              onClick={() => setName(null)}
            >
              cancel
            </button>
          </div>
          {kept && (
            <p className="why" data-testid="file-copy">
              A copy stays on {kept} under the old name.
            </p>
          )}
        </form>
      )}

      {ask && mayDelete && !off && (
        <div
          className="oz-box p-3"
          role="alertdialog"
          aria-label={`Delete ${file.name}?`}
          data-testid="file-confirm"
        >
          <p className="mb-2.5 text-[12.5px] [overflow-wrap:anywhere]">
            Delete {file.name}?{' '}
            {kept
              ? `It goes from ${file.label}; a copy stays on ${kept}.`
              : // "for good" without saying where only once home said it has no copy
                homeCopy?.held === false
                ? 'It is gone for good.'
                : `It is gone from ${file.label} for good.`}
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
            <button
              type="button"
              className="oz-k flex-1"
              disabled={busy}
              data-testid="file-keep"
              onClick={() => setAsk(false)}
            >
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
