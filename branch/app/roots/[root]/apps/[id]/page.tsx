'use client';

/** /roots/<root>/apps/<id> — one app on one root (drawing D8): each permission it holds there, × takes it back at once, and
 *  the switch that turns the app off on this root. */
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { AppUpdate } from '@/components/apps/app-update';
import { IncognitoMark } from '@/components/perms/incognito';
import { useRootIdentity } from '@/components/root-identity';
import { useSkinScope } from '@/components/skin/skin-provider';
import { HOME_ROOT_KEY } from '@/components/roots-sheet';
import { nextFor, notYet, packAt, permRow, since } from '@/lib/mods';
import { type RootAnswer, getRootMods, putRootMods, rememberGranted, useLibrary } from '@/lib/mods-client';

export default function RootAppPage() {
  const ident = useRootIdentity();
  const root = ident.id;
  const id = String(useParams<{ id: string }>().id || '');
  const router = useRouter();
  const { lib } = useLibrary();
  const [mine, setMine] = useState<RootAnswer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isHome, setIsHome] = useState(false);
  useEffect(() => {
    try {
      setIsHome(localStorage.getItem(HOME_ROOT_KEY) === root);
    } catch {
      /* private mode */
    }
  }, [root]);
  useSkinScope(isHome ? null : root);
  const load = useCallback(async () => setMine(await getRootMods(root)), [root]);
  useEffect(() => {
    void load();
  }, [load, lib]);

  const m = lib?.mods.find((x) => x.id === id);
  const on = mine?.ok ? (mine.data.mods[id] ?? null) : null;
  const name = on?.name || m?.name || id;
  // what it asks for and does not have yet, in the version that is on here
  const pack = on && m ? packAt(m, root, on.sha256) : null;
  const next = on && m ? nextFor(m, root, on.sha256) : undefined;
  const wait = on && pack ? notYet(pack, on) : [];

  async function change(op: { op: 'revoke'; id: string; perm: string } | { op: 'off'; id: string }) {
    setBusy(true);
    setError('');
    // taken back here: the app's page then says "removed", it does not ask as if for the first time
    if (op.op === 'revoke') rememberGranted(root, id, [op.perm]);
    const a = await putRootMods(root, op);
    setBusy(false);
    if (!a.ok) return setError(a.error);
    setMine(a);
    if (op.op === 'off') router.back();
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6" data-testid="root-app-page">
      <header className="oz-head oz-head2" data-testid="settings-head">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="settings-title">
          <IncognitoMark root={ident.id} label={ident.label} />
          settings
          <span className="text-[var(--oz-dim)]">
            {' '}
            · <span className="uppercase">{ident.label}</span>
          </span>
        </h1>
      </header>
      <p className="oz-app-crumb">… apps ›</p>
      {mine && !mine.ok && (
        <p className="oz-app-crumb" data-testid="apps-error">
          {mine.error}
        </p>
      )}
      {mine?.ok && (
        <section className="oz-blk" data-testid="app-perms">
          <h2>
            {name}
            {on ? ` · ${on.version}` : ''}
          </h2>
          {next && (
            <p className="note">
              <AppUpdate root={root} label={ident.label} id={id} name={name} next={next} />
            </p>
          )}
          {on && Object.keys(on.grants).length + wait.length > 0 ? (
            <ul className="oz-app-list">
              {Object.entries(on.grants).map(([perm, g]) => (
                <li key={perm} className="oz-app-row">
                  <span className="nm">
                    {permRow(perm)}
                    <small>always · {since(g.at)}</small>
                  </span>
                  <button
                    type="button"
                    className="oz-k sm red"
                    aria-label={`remove ${permRow(perm)}`}
                    data-testid={`revoke-${perm}`}
                    disabled={busy}
                    onClick={() => void change({ op: 'revoke', id, perm })}
                  >
                    ×
                  </button>
                </li>
              ))}
              {wait.map((perm) => (
                <li key={perm} className="oz-app-row" data-testid={`wait-${perm}`}>
                  <span className="nm">
                    {permRow(perm)}
                    <small>not allowed yet · open {name} to allow it</small>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="note">{!on ? `${name} is off on ${ident.label}` : pack ? 'reads nothing of yours' : 'nothing allowed yet'}</p>
          )}
          {on && (
            <>
              <p className="note">
                built by {m?.built_by ?? '…'} · on for {ident.label}
              </p>
              <div className="oz-app-off">
                <button type="button" className="oz-k bar" data-testid="app-off" disabled={busy} onClick={() => void change({ op: 'off', id })}>
                  turn {name} off on {ident.label}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {error && (
        <p className="oz-app-crumb text-[var(--oz-danger)]" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
