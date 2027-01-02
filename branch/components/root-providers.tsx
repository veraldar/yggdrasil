'use client';

/** The providers of ONE root (storyboard A3/A4): its model servers, one line each — a server saved twice (at install and again by hand) is
 *  one line, under the saved one's name. A line is its address and what its computer is called; a tap opens its own page
 *  (/roots/<root>/providers/<id>: state, memory, models, edit). "add provider" is the form with start-from chips. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { ProviderEdit } from '@/components/provider-edit';
import { useRootIdentityMaybe } from '@/components/root-identity';
import { OldNote } from '@/components/sv';
import { type ProvidersState, normalizeProvidersResponse } from '@/lib/providers';
import { address, mergeProviders } from '@/lib/uses';

/** what a page left behind for the list to say (a provider was removed there) */
export const PROVIDER_SAID = 'oz-provider-said';

export function RootProviders({
  rootId,
  reachable,
  onLoaded,
}: {
  rootId: string;
  reachable: boolean;
  onLoaded?: (s: ProvidersState) => void;
}) {
  const endpoint = `/api/roots/${encodeURIComponent(rootId)}/provider`;
  const slug = encodeURIComponent(useRootIdentityMaybe()?.slug ?? rootId);
  const [state, setState] = useState<ProvidersState | null>(null);
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState('');

  const load = useCallback(async () => {
    const d = await fetch(endpoint, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const s = normalizeProvidersResponse(d);
    setState(s);
    onLoaded?.(s);
    return s;
  }, [endpoint, onLoaded]);

  useEffect(() => {
    void load();
    try {
      const said = sessionStorage.getItem(PROVIDER_SAID);
      if (said) setSaved(said);
      sessionStorage.removeItem(PROVIDER_SAID);
    } catch {
      /* private mode */
    }
  }, [load]);

  const lines = mergeProviders(state?.providers ?? []);
  const unavailable = state && !state.available;

  return (
    <section className={`oz-blk ${reachable ? '' : 'oz-gone'}`} data-testid="providers-block">
      <h2 className="hd">
        providers{!adding && <span className="r">kept on {rootId}</span>}
      </h2>

      {!state ? (
        <p className="note pt-3!">loading providers…</p>
      ) : unavailable ? (
        <div>
          <OldNote root={rootId} what="providers" />
        </div>
      ) : !adding ? (
        <>
          {lines.length > 0 ? (
            <ul className="sv-list" data-testid="providers-list">
              {lines.map(({ p }) => (
                <li
                  key={p.id}
                  data-testid="provider-row"
                  data-provider={p.id}
                  data-reachable={p.reachable === true ? 'yes' : p.reachable === false ? 'no' : 'unknown'}
                >
                  <Link href={`/roots/${slug}/providers/${encodeURIComponent(p.id)}`}>
                    <span className="sv-r1">
                      <span className="nm">{p.name}</span>
                      {p.env && <span className="sv-tag ok">picked at install</span>}
                      {p.lan && <span className="sv-tag">LAN</span>}
                      <span className={`go ${p.reachable === true ? '' : 'dim'}`}>
                        {p.reachable === true ? (
                          'reachable ✓'
                        ) : p.reachable === false ? (
                          <span className="text-[var(--oz-danger)]">unreachable ✗</span>
                        ) : (
                          'not checked'
                        )}{' '}
                        ›
                      </span>
                    </span>
                    <span className="sv-sub block" data-testid="provider-line">
                      {[address(p.baseURL) || 'no url', p.runsOn ? `on ${p.runsOn}` : ''].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="note pt-3!" data-testid="providers-empty">
              no providers on {rootId} yet
            </p>
          )}
          {saved && (
            <p className="note text-[var(--oz-success)]!" data-testid="provider-saved">
              {saved}
            </p>
          )}
          <div>
            <button
              type="button"
              disabled={!reachable}
              onClick={() => {
                setSaved('');
                setAdding(true);
              }}
              className="oz-k ok h-11 w-full justify-start px-3 text-[12px]"
              data-testid="add-provider-btn"
            >
              <LineIcon name="plus" size={13} /> add provider
            </button>
          </div>
        </>
      ) : (
        <ProviderEdit
          rootId={rootId}
          reachable={reachable}
          editing={null}
          onCancel={() => setAdding(false)}
          onSaved={async (said) => {
            setSaved(said);
            setAdding(false);
            await load();
          }}
        />
      )}
    </section>
  );
}
