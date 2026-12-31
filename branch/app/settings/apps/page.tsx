'use client';

/** /settings/apps — the app library (drawing D1), on home: every app, its version and the root that built it; one tap moves
 *  every root that has it on to a newer version; and the way to ask for a new one, which only writes the start of the
 *  message into MAIN's box (D1A). No repo, version or "add" field anywhere: you ask a root. */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppIcon } from '@/components/apps/app-icon';
import { AppSheet } from '@/components/apps/app-sheet';
import { HOME_ROOT_KEY, type Tree } from '@/components/roots-sheet';
import { type ModInfo, behind, draftWithAsk, fileUrl, newestOf, updatable, updateNews, wantsLine } from '@/lib/mods';
import { putRootMods, useLibrary } from '@/lib/mods-client';
import { rootLabel, rowsOfTree, type NamedRoot } from '@/lib/root-names';

export default function AppLibraryPage() {
  const router = useRouter();
  const { lib, reload } = useLibrary();
  const [home, setHome] = useState('');
  const [rows, setRows] = useState<NamedRoot[]>([]);
  const [ask, setAsk] = useState<ModInfo | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      setHome(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
    void fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Tree>) : null))
      .then((t) => {
        if (!t) return;
        if (t.home?.name) setHome(t.home.name);
        setRows(rowsOfTree(t));
      })
      .catch(() => {});
  }, []);

  const askRoot = () => {
    try {
      localStorage.setItem('oz-draft:main', draftWithAsk(localStorage.getItem('oz-draft:main') || ''));
    } catch {
      /* private mode: MAIN opens with an empty box */
    }
    router.push('/session/main');
  };

  async function update(m: ModInfo) {
    setAsk(null);
    setBusy(m.id);
    setError('');
    const failed: string[] = [];
    for (const root of behind(m)) {
      const a = await putRootMods(root, { op: 'on', id: m.id, sha256: newestOf(m).sha256 });
      if (!a.ok) failed.push(a.error);
    }
    setError(failed.join(' · '));
    setBusy('');
    reload();
  }

  const onRoots = (m: ModInfo) => behind(m).map((r) => rootLabel(r, rows)).join(', ');

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6" data-testid="app-library">
      <header className="oz-head oz-head2">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]">app library</h1>
      </header>
      {lib && !lib.available && <p className="oz-app-crumb">this root needs an update for apps</p>}
      {lib?.available && (
        <>
          {lib.mods.length > 0 && (
            <section className="oz-blk oz-apps" data-testid="library-installed">
              <h2>installed</h2>
              <ul className="oz-app-list">
                {lib.mods.map((m) => (
                  <li key={m.id} className="oz-app-row" data-testid={`library-${m.id}`}>
                    <span className="oz-k sm oz-app-box">
                      <AppIcon src={fileUrl(m.sha256, m.icon)} />
                    </span>
                    <span className="nm">
                      <b>{m.name}</b> {versionOf(m)}
                      <small>
                        {updatable(m) ? `${newestOf(m).version} ready${m.update ? '' : ` for ${onRoots(m)}`} · ` : ''}built by {rootLabel(m.built_by, rows)}
                      </small>
                    </span>
                    {updatable(m) ? (
                      <button
                        type="button"
                        className="oz-k sm ok"
                        data-testid={`update-${m.id}`}
                        disabled={busy === m.id}
                        onClick={() => (updateNews(m).length ? setAsk(m) : void update(m))}
                      >
                        update
                      </button>
                    ) : (
                      <span className="cv">up to date</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="oz-blk" data-testid="library-new">
            <h2>a new one</h2>
            <p className="oz-app-say">Ask a root for it, in your own words.</p>
            <div className="oz-app-ask">
              <button type="button" className="oz-k sm ok" data-testid="ask-root" disabled={!home} onClick={askRoot}>
                ask {home || '…'}
              </button>
            </div>
          </section>
        </>
      )}
      {error && (
        <p className="oz-app-crumb text-[var(--oz-danger)]" role="alert" data-testid="library-error">
          {error}
        </p>
      )}
      {ask && (
        <AppSheet label={`update ${ask.name}`} testId="app-update" onClose={() => setAsk(null)}>
          <p className="pq">
            update <b>{ask.name}</b> on <b>{onRoots(ask)}</b>?
          </p>
          <p className="pw">
            {newestOf(ask).version} · built by {rootLabel(ask.built_by, rows)}
            <br />
            New: it <b>{wantsLine(newWants(ask), newSites(ask), home)}</b>. You are asked about that the first time it opens.
          </p>
          <div className="pbs">
            <button type="button" className="oz-k sm ok" data-testid="update-yes" onClick={() => void update(ask)}>
              update
            </button>
            <button type="button" className="oz-k sm" onClick={() => setAsk(null)}>
              not now
            </button>
          </div>
          <p className="pn">asked by bifrost; a root can’t tap this for you</p>
        </AppSheet>
      )}
    </main>
  );
}

/** the version the row names: the one a root is still on */
const versionOf = (m: ModInfo) => (m.update ? m.version : (m.roots[behind(m)[0]]?.version ?? m.version));
const newWants = (m: ModInfo) => updateNews(m).filter((p) => !p.startsWith('net.read:'));
const newSites = (m: ModInfo) => updateNews(m).filter((p) => p.startsWith('net.read:')).map((p) => p.slice('net.read:'.length));
