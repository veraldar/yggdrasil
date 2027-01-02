'use client';

/**
 * Home's own list of trusted devices and roots (lib/home-proof.ts, trunk/src/v1/home.rs):
 * `HomeAsks`, mounted once in the layout, puts the question "a new device wants in" on any page the
 * owner has open; `HomeTrustBlock` is the list itself, in settings. Nothing where home keeps none.
 */
import { useCallback, useEffect, useState } from 'react';
import { type HomeEntry, type HomeList, homeList, proveHome, sayHome } from '@/lib/home-proof';

const LOOK_MS = 10_000;
/** the pass lives 15 min: renewed before that, so that what cannot ask twice (an image, a stream) never meets its end */
const PROVE_MS = 10 * 60_000;

/** the door, pairing and sign-in pages have their own words */
const own = () =>
  /^\/(pair|login|api)(\/|$)/.test(location.pathname) ||
  !!document.documentElement.dataset.pairPage;

export function HomeAsks() {
  const [list, setList] = useState<HomeList | null>(null);
  const [later, setLater] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let proved = Date.now();
    const look = async () => {
      clearTimeout(timer);
      if (gone || document.visibilityState !== 'visible' || own()) return;
      try {
        const l = await homeList();
        if (gone) return;
        if (!l) {
          // no list here: never asked again on this page, not at a return to it either
          document.removeEventListener('visibilitychange', seen);
          return;
        }
        setList(l);
        // a device taken over at the start brings its key on its first visit; afterwards renew before the 15-min pass ends
        const needsKey = l.devices.some((d) => d.id === l.me && !d.key);
        if (needsKey || Date.now() - proved > PROVE_MS) {
          proved = Date.now();
          void proveHome(window.fetch.bind(window));
        }
      } catch {
        /* the next look */
      }
      if (!gone) timer = setTimeout(() => void look(), LOOK_MS);
    };
    const seen = () => void look();
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);

  const ask = list?.asks.find((a) => !later.includes(a.code));
  if (!ask) return null;
  const what = ask.kind === 'root' ? 'root' : 'device';
  const title = ask.again ? `This ${what} has a new key` : `A new ${what} wants in`;
  const say = async (w: 'yes' | 'no') => {
    setBusy(true);
    setErr('');
    try {
      setList(await sayHome(w, ask.code));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div
        className="sv-veil"
        onClick={() => setLater((l) => [...l, ask.code])}
        aria-hidden="true"
      />
      <div className="sv-sheet" role="alertdialog" aria-label={title} data-testid="home-ask">
        <h3>{title}</h3>
        <p data-testid="home-ask-name">{ask.name}</p>
        {what === 'device' && (
          <p className="text-center text-3xl tracking-[.15em]" data-testid="home-ask-code">
            {ask.code}
          </p>
        )}
        <p className="dim">
          {what === 'device'
            ? 'Say yes only if you are adding it now and its screen shows this number.'
            : 'Say yes only if you added this root yourself.'}
        </p>
        {err && (
          <p className="dim" role="alert">
            {err}
          </p>
        )}
        <div className="two">
          <button
            type="button"
            className="oz-k red"
            data-testid="home-ask-no"
            disabled={busy}
            onClick={() => void say('no')}
          >
            no
          </button>
          <button
            type="button"
            className="oz-k"
            data-testid="home-ask-yes"
            disabled={busy}
            onClick={() => void say('yes')}
          >
            yes
          </button>
        </div>
      </div>
    </>
  );
}

export function HomeTrustBlock() {
  const [list, setList] = useState<HomeList | null>(null);
  const [sure, setSure] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    homeList()
      .then(setList)
      .catch(() => {});
  }, []);
  const forget = useCallback(async (id: string) => {
    setErr('');
    try {
      setList(await sayHome('forget', id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    setSure('');
  }, []);
  if (!list) return null;
  const row = (e: HomeEntry) => (
    <li key={e.id} className="prow flex items-center justify-between gap-3">
      <span className="min-w-0 flex-1 truncate" title={e.id}>
        {e.name || e.id}
        <span className="opacity-60">
          {' '}
          ·{' '}
          {e.id === list.me
            ? 'this one'
            : new Date(e.added).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
        </span>
      </span>
      {e.id !== list.me && (
        <button
          type="button"
          className={sure === e.id ? 'oz-k red' : 'oz-k'}
          data-testid={`home-forget-${e.id}`}
          onClick={() => (sure === e.id ? void forget(e.id) : setSure(e.id))}
        >
          {sure === e.id ? 'yes, remove' : 'remove'}
        </button>
      )}
    </li>
  );
  return (
    <section className="oz-blk" data-testid="home-trust">
      <h2>trusted by home</h2>
      <ul className="plist">{list.devices.map(row)}</ul>
      {list.roots.length > 0 && <h3>roots</h3>}
      {list.roots.length > 0 && <ul className="plist">{list.roots.map(row)}</ul>}
      {err && (
        <p className="note" role="alert">
          {err}
        </p>
      )}
      <p className="note">Anything new waits for a yes on one of these devices.</p>
    </section>
  );
}
