'use client';

/** The offer card of a root's MAIN (drawings D1B, D1D) and the turn-on sheet it opens (D1C). Drawn only from the home
 *  brain's own record (GET /mods/offers), never from a message: words alone cannot make one. Only the owner's tap on
 *  bifrost's sheet turns anything on. */
import { useCallback, useEffect, useState } from 'react';
import { AppIcon } from '@/components/apps/app-icon';
import { AppSheet } from '@/components/apps/app-sheet';
import { type Offer, askedAtOpen, fileUrl, offersFor, wantsLine } from '@/lib/mods';
import { dismissOffer, getOffers, onAppsChanged, putRootMods } from '@/lib/mods-client';

const EVERY_MS = 20_000;

/** The open offers this root's MAIN shows: the ones made for it, and the ones it made for another root (D1D). */
export function useOffers(root: string, stamp: unknown): { offers: Offer[]; reload: () => void } {
  const [all, setAll] = useState<Offer[]>([]);
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    if (!root) return;
    let gone = false;
    void getOffers().then((o) => {
      if (!gone && o) setAll((was) => (JSON.stringify(was) === JSON.stringify(o) ? was : o));
    });
    return () => {
      gone = true;
    };
  }, [root, stamp, n]);
  useEffect(() => {
    if (!root) return;
    const tick = () => !document.hidden && reload();
    const t = setInterval(tick, EVERY_MS);
    document.addEventListener('visibilitychange', tick);
    const off = onAppsChanged(reload);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
      off();
    };
  }, [root, reload]);
  return { offers: offersFor(all, root), reload };
}

export function OfferCard({ offer, label, onDone }: { offer: Offer; label: (root: string) => string; onDone: () => void }) {
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = label(offer.for);
  const reads = wantsLine(offer.wants, offer.sites, target);
  const asked = askedAtOpen(offer.wants, offer.sites, target);

  async function turnOn() {
    setBusy(true);
    setError('');
    const a = await putRootMods(offer.for, { op: 'on', id: offer.id, sha256: offer.sha256 });
    setBusy(false);
    if (!a.ok) return setError(a.error);
    setSheet(false);
    onDone();
  }

  async function notNow() {
    setSheet(false);
    await dismissOffer(offer.oid);
    onDone();
  }

  return (
    <div className="oz-offer" data-testid="app-offer" data-app={offer.id} data-for={offer.for}>
      <span className="oz-k sm oz-app-box">
        <AppIcon src={fileUrl(offer.sha256, 'icon.svg')} />
      </span>
      <span className="nm">
        <b>{offer.name}</b> {offer.version}
        <small>
          built by {label(offer.built_by)} · for {target}
          <br />
          {reads}
        </small>
      </span>
      <button type="button" className="oz-k sm ok" data-testid="offer-turn-on" onClick={() => setSheet(true)}>
        turn on…
      </button>
      {sheet && (
        <AppSheet label={`turn on ${offer.name}`} testId="app-turn-on" onClose={() => setSheet(false)}>
          <p className="pq">
            turn on <b>{offer.name}</b> for <b>{target}</b>?
          </p>
          <p className="pw">
            built by {label(offer.built_by)} · {offer.version}
            <br />
            {asked ? (
              <>
                It wants to <b>{asked}</b>. You are asked about that the first time it opens.
              </>
            ) : (
              'It reads nothing of yours.'
            )}
          </p>
          <div className="pbs">
            <button type="button" className="oz-k sm ok" data-testid="turn-on-yes" disabled={busy} onClick={() => void turnOn()}>
              turn on
            </button>
            <button type="button" className="oz-k sm" data-testid="turn-on-no" onClick={() => void notNow()}>
              not now
            </button>
          </div>
          {error && (
            <p className="pn text-[var(--oz-danger)]" role="alert" data-testid="turn-on-error">
              {error}
            </p>
          )}
          <p className="pn">asked by bifrost; a root can’t tap this for you</p>
        </AppSheet>
      )}
    </div>
  );
}
