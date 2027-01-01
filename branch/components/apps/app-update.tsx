'use client';

/** The key that moves one root to an app's newest version. It stands where the app is: in the bar over its open page and on
 *  its page in the root's settings (12-31: an update taken on one root left the other with "up to date" and no key). A
 *  version that asks for nothing new goes on by itself (the brain, mods.rs `catch_up`), so what waits here mostly asks for
 *  more: it names it first, and the tap is the owner's. */
import { useState } from 'react';
import { AppSheet } from '@/components/apps/app-sheet';
import { type NextPack, wantsLine } from '@/lib/mods';
import { putRootMods } from '@/lib/mods-client';

export function AppUpdate({ root, label, id, name, next }: { root: string; label: string; id: string; name: string; next: NextPack }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function update() {
    setAsk(false);
    setBusy(true);
    setError('');
    const a = await putRootMods(root, { op: 'on', id, sha256: next.sha256 });
    setBusy(false);
    if (!a.ok) setError(a.error);
  }

  return (
    <>
      <button
        type="button"
        className="oz-k sm ok"
        data-testid="app-update-key"
        disabled={busy}
        onClick={() => (next.wants.length + next.sites.length ? setAsk(true) : void update())}
      >
        update to {next.version}
      </button>
      {error && (
        <small className="text-[var(--oz-danger)]" role="alert">
          {error}
        </small>
      )}
      {ask && (
        <AppSheet label={`update ${name}`} testId="app-update" onClose={() => setAsk(false)}>
          <p className="pq">
            update <b>{name}</b> on <b>{label}</b>?
          </p>
          <p className="pw">
            {next.version}
            <br />
            New: it <b>{wantsLine(next.wants, next.sites, label)}</b>. You are asked about that the first time it opens.
          </p>
          <div className="pbs">
            <button type="button" className="oz-k sm ok" data-testid="update-yes" onClick={() => void update()}>
              update
            </button>
            <button type="button" className="oz-k sm" onClick={() => setAsk(false)}>
              not now
            </button>
          </div>
          <p className="pn">asked by bifrost; a root can’t tap this for you</p>
        </AppSheet>
      )}
    </>
  );
}
