'use client';

/** /join?r=<req> — the owner's phone approves a NEW machine joining this hub's
 *  tree (docs/spec-join.md). The machine shows this URL as a QR plus a code;
 *  the phone shows the same code — compare them, then add or refuse. Needs a
 *  paired device: without one the phone is sent to pair first. */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { useHomeHref } from '@/lib/home-path';

type View = {
  req: string;
  name: string;
  os: string;
  host: string;
  code: string;
  /** the fingerprint of the WireGuard key approving pins (null: an older machine) */
  wg_fp: string | null;
  /** 'home': approving shares the home root's model, key included, with this machine */
  model?: 'home' | null;
  status: 'pending' | 'approved' | 'refused' | 'expired' | 'delivered';
  expires_at: string;
  root_id: string | null;
};

const SAID: Record<View['status'], string> = {
  pending: '',
  approved: 'added — the machine is collecting its keys',
  delivered: 'added — the machine has its keys',
  refused: 'refused — the machine was told no',
  expired: 'this request expired — run join again on the machine',
};

export default function JoinPage() {
  const homeHref = useHomeHref();
  const [req, setReq] = useState('');
  const [view, setView] = useState<View | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function load(id: string, retried = false) {
    const r = await fetch(`/api/roots/join/${encodeURIComponent(id)}/view`, { cache: 'no-store' });
    if (r.status === 401) {
      const hint = await r.json().catch(() => ({}));
      if (hint?.reauth === 'refresh' && !retried) {
        const ok = await fetch('/api/pair/refresh', { method: 'POST' }).then((x) => x.ok);
        if (ok) return load(id, true);
      }
      setStatus('this phone is not paired with the box — pair it first');
      location.replace('/pair?unpaired=1');
      return;
    }
    if (!r.ok) {
      setStatus(
        r.status === 404
          ? 'no such join request — run join again on the machine'
          : 'could not load the request'
      );
      return;
    }
    const v = (await r.json()) as View;
    setView(v);
    setStatus(
      v.root_id && v.status !== 'refused' ? `${SAID[v.status]} (as ${v.root_id})` : SAID[v.status]
    );
  }

  useEffect(() => {
    const id = new URLSearchParams(location.search).get('r') || '';
    setReq(id);
    if (id) void load(id);
    else setStatus('');
    // once, on mount: the request id comes from the URL
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll while pending or expired: an in-place renewal revives this same req id automatically.
  const viewStatus = view?.status;
  useEffect(() => {
    if (!req || busy || (viewStatus !== 'pending' && viewStatus !== 'expired')) return;
    const t = setInterval(() => {
      if (!document.hidden) void load(req);
    }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, busy, viewStatus]);

  async function decide(what: 'approve' | 'refuse') {
    setBusy(true);
    setStatus(what === 'approve' ? 'adding…' : 'refusing…');
    const r = await fetch(`/api/roots/join/${encodeURIComponent(req)}/${what}`, { method: 'POST' });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setStatus(out.error || `${what} failed`);
      return;
    }
    await load(req);
  }

  const pending = view?.status === 'pending';

  // scan-to-join: an invite a NEW machine can use without the second tap (POST /api/roots/invite)
  const [inv, setInv] = useState<{ url: string; command: string; qr: string; exp: string } | null>(
    null
  );
  async function makeInvite() {
    setBusy(true);
    setStatus('making an invite…');
    const r = await fetch('/api/roots/invite', { method: 'POST' });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setStatus(out.error || 'could not make an invite');
      return;
    }
    const QR = await import('qrcode');
    const qr = await QR.toDataURL(out.url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
    setInv({
      url: out.url,
      command: out.command,
      qr,
      exp: new Date(Date.now() + out.expires_in * 1000).toLocaleTimeString(),
    });
    setStatus('');
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      <header className="oz-head justify-start gap-2.5">
        <Link href={homeHref} className="oz-k sm">
          <LineIcon name="back" size={13} /> back
        </Link>
        <span className="text-[13px]">join a machine</span>
      </header>

      {view && (
        <section className="oz-blk">
          <h2>{pending ? 'add this machine to your tree?' : 'join request'}</h2>
          <ul className="oz-kv">
            <li>
              <span>name</span>
              <span data-testid="join-name" className="break-all">
                {view.name}
              </span>
              <span />
            </li>
            <li>
              <span>system</span>
              <span data-testid="join-os">{view.os || '—'}</span>
              <span />
            </li>
            <li>
              <span>host</span>
              <span data-testid="join-host" className="break-all">
                {view.host || '—'}
              </span>
              <span />
            </li>
            {view.model === 'home' && (
              <li>
                <span>model</span>
                <span data-testid="join-model">{"the home root's model and key"}</span>
                <span />
              </li>
            )}
          </ul>
          <p
            data-testid="join-code"
            className="my-4 text-center font-mono text-3xl tracking-[0.2em]"
            aria-label="comparison code"
          >
            {view.code}
          </p>
          {view.wg_fp && (
            <p className="note text-center">
              tunnel key{' '}
              <span data-testid="join-wg-fp" className="font-mono">
                {view.wg_fp}
              </span>
            </p>
          )}
          {pending && (
            <>
              <p className="note">
                same code on the machine? · expires {new Date(view.expires_at).toLocaleTimeString()}
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  className="oz-k"
                  data-testid="join-approve"
                  disabled={busy}
                  onClick={() => decide('approve')}
                >
                  Add to my tree
                </button>
                <button
                  className="oz-k"
                  data-testid="join-refuse"
                  disabled={busy}
                  onClick={() => decide('refuse')}
                >
                  Refuse
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {!req && (
        <section className="oz-blk">
          <h2>add a new root without a second tap</h2>
          {inv ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                data-testid="invite-qr"
                src={inv.qr}
                alt="invite QR"
                className="mx-auto my-3 w-56"
              />
              <p className="note">
                on the new machine: <span className="font-mono break-all">{inv.command}</span>
              </p>
              <p className="note">
                single use · expires {inv.exp} · anyone holding this can add one machine to your
                tree until then — do not share or save it
              </p>
            </>
          ) : (
            <button className="oz-k" data-testid="invite-make" disabled={busy} onClick={makeInvite}>
              Make an invite
            </button>
          )}
        </section>
      )}

      {status && (
        <section className="oz-blk">
          <p data-testid="join-status" className="note">
            {status}
          </p>
        </section>
      )}
    </main>
  );
}
