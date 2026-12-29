'use client';

/** /roots/[root]/head — the head a root's skin wears, on its own page (owner 12-27: "choice of head should be in a new page"):
 *  the worn head live at the top, then one row per head of the pack. A tap wears it on that root at once; the theme stays.
 *  Reached from the skin block of the settings page (home's and each root's). The header is the title only, as on the settings
 *  pages: the phone's back is the way out. */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { IncognitoMark } from '@/components/perms/incognito';
import { useRootIdentity } from '@/components/root-identity';
import {
  skinChanged,
  useSkinScope,
  useSkinSettled,
  useWornSkin,
} from '@/components/skin/skin-provider';
import { HeadPreview } from '@/components/skin/skin-stage';
import { headLine, headName } from '@/lib/skin/head-names';
import { wearSkin } from '@/lib/skin/wear';
import { type WorldId, cachedRootTheme, useScopedTheme } from '@/lib/worlds';

export default function HeadPage(_: { params: Promise<{ root: string }> }) {
  const root = useRootIdentity().id;
  return <Heads key={root} rootId={root} />;
}

function Heads({ rootId }: { rootId: string }) {
  const ident = useRootIdentity();
  const rootName = ident.label;
  // home or a joined root: the tree says (undefined: not heard yet, and no skin is worn on the page until then)
  const [isHome, setIsHome] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ home?: { name?: string } }>) : null))
      .then((t) => {
        if (live && t) setIsHome(t.home?.name === rootId);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [rootId]);

  // the page wears this root, as its settings do: its world, then its skin
  const [world, setWorld] = useState<WorldId | null | undefined>(undefined);
  useEffect(() => {
    if (isHome !== undefined) setWorld(isHome ? null : cachedRootTheme(rootId));
  }, [rootId, isHome]);
  useScopedTheme(world);
  useSkinScope(isHome === undefined ? undefined : isHome ? null : rootId);

  const worn = useWornSkin();
  const settled = useSkinSettled();
  // what was tapped, until the tree says it too (a joined root's choice comes with the next peer poll)
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (picked && worn?.look === picked) setPicked('');
  }, [picked, worn?.look]);

  const looks = worn?.manifest.looks ?? [];
  const on = picked || worn?.look || '';

  const wear = async (look: string) => {
    if (busy || !worn || look === on) return;
    setBusy(true);
    setErr('');
    const r = await wearSkin(rootId, rootName, { id: worn.id, sha256: worn.sha, look });
    if (r.ok) {
      setPicked(look);
      skinChanged();
    } else setErr(r.old ? `${rootName}'s brain is too old for skins` : r.error);
    setBusy(false);
  };

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="head-page"
      data-root={rootId}
    >
      <header className="oz-head oz-head2" data-testid="head-head">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="head-title">
          <IncognitoMark root={rootId} label={rootName} />
          head
          <span className="text-[var(--oz-dim)]">
            {' '}
            · <span className="uppercase">{rootName}</span>
          </span>
        </h1>
      </header>

      {worn && looks.length > 1 ? (
        <section className="oz-blk" data-testid="head-block">
          <h2>{worn.manifest.name || worn.id}</h2>
          <HeadPreview worn={{ ...worn, look: on }} />
          <ul className="plist" data-testid="skin-looks">
            {looks.map((l) => (
              <li className="prow" key={l}>
                <button
                  type="button"
                  className={l === on ? 'oz-k bar on' : 'oz-k bar'}
                  data-testid="skin-look"
                  data-look={l}
                  aria-pressed={l === on}
                  disabled={busy}
                  onClick={() => void wear(l)}
                  style={{ height: 'auto', minHeight: 48, justifyContent: 'space-between', gap: 8 }}
                >
                  <span style={{ minWidth: 0, textAlign: 'left' }}>
                    <b data-testid="head-name">{headName(worn.id, l)}</b>
                    {headLine(worn.id, l) && (
                      <small style={{ display: 'block', opacity: 0.7 }}>
                        {headLine(worn.id, l)}
                      </small>
                    )}
                  </span>
                  {l === on && <small style={{ flex: 'none' }}>current</small>}
                </button>
              </li>
            ))}
          </ul>
          {err && (
            <p className="note" role="alert" data-testid="head-err">
              {err}
            </p>
          )}
        </section>
      ) : (
        settled &&
        isHome !== undefined && (
          <section className="oz-blk" data-testid="head-none">
            <p className="note" style={{ paddingTop: 12 }}>
              {rootName} wears no skin with more than one head.
            </p>
            <div>
              <Link
                href={`/roots/${encodeURIComponent(ident.slug)}/settings`}
                className="oz-k bar"
                data-testid="head-settings-link"
              >
                settings ›
              </Link>
            </div>
          </section>
        )
      )}
    </main>
  );
}
