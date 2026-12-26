'use client';

/** The apps block of a root's settings page (APPS-BUILD, drawing D2): every app of the library, on or off for this root, and
 *  under its name what it may read. A tap on the switch is the owner's own turn-on. Nothing at all while there is no app. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AppIcon } from '@/components/apps/app-icon';
import { type ModInfo, blockLine, fileUrl } from '@/lib/mods';
import { type RootAnswer, getRootMods, putRootMods, useLibrary } from '@/lib/mods-client';

export function AppsBlock({
  root,
  label,
  slug,
  reachable,
}: {
  root: string;
  label: string;
  /** the root's address segment */
  slug: string;
  reachable: boolean;
}) {
  const { lib } = useLibrary();
  const [mine, setMine] = useState<RootAnswer | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const any = !!lib?.mods.length;
  const load = useCallback(async () => setMine(await getRootMods(root)), [root]);
  useEffect(() => {
    if (any) void load();
  }, [any, load, lib]);

  if (!lib || !any || !mine) return null;

  async function flip(m: ModInfo, on: boolean) {
    setBusy(m.id);
    setError('');
    const a = await putRootMods(root, on ? { op: 'on', id: m.id, sha256: m.update?.sha256 ?? m.sha256 } : { op: 'off', id: m.id });
    if (a.ok) setMine(a);
    else setError(a.error);
    setBusy('');
  }

  return (
    <section className={`oz-blk oz-apps ${reachable ? '' : 'oz-gone'}`} data-testid="apps-block">
      <h2>apps</h2>
      {!mine.ok ? (
        <p className="note" data-testid="apps-error">
          {mine.error}
        </p>
      ) : (
        <ul className="oz-app-list">
          {lib.mods.map((m) => {
            const on = mine.data.mods[m.id] ?? null;
            const newest = m.update?.sha256 ?? m.sha256;
            // what that root has: the newer pack's words when it is on it (or is not on at all)
            const pack = m.update && (!on || on.sha256 === m.update.sha256) ? m.update : m;
            const name = (
              <>
                <b>{m.name}</b> {on?.version ?? pack.version}
                <small>{blockLine(pack, on)}</small>
              </>
            );
            return (
              <li key={m.id} className="oz-app-row" data-testid={`app-row-${m.id}`}>
                <span className="oz-k sm oz-app-box">
                  <AppIcon src={fileUrl(on?.sha256 ?? newest, m.icon)} />
                </span>
                {on ? (
                  <Link className="nm" href={`/roots/${slug}/apps/${m.id}`} data-testid={`app-perms-${m.id}`}>
                    {name}
                  </Link>
                ) : (
                  <span className="nm">{name}</span>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={!!on}
                  aria-label={`${m.name} on ${label}`}
                  className="oz-tgl"
                  data-testid={`app-switch-${m.id}`}
                  disabled={!reachable || busy === m.id}
                  onClick={() => void flip(m, !on)}
                >
                  <i />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p className="note text-[var(--oz-danger)]" role="alert" data-testid="apps-save-error">
          {error}
        </p>
      )}
    </section>
  );
}
