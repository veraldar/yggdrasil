'use client';

/** /skin — the chain composer (plan §5). Pick a state and an emotion, add the step, play; the chain
 *  lives in the address (`/skin#chain=happy/work,confused/idle,angry/idle`), so MAIN can send one to
 *  watch. The skin itself is the same slot the hands-free screen shows (components/skin). Without an
 *  installed skin pack the page says so; nothing else in the app changes. Test hook: `?t=<seconds>`
 *  holds the chain clock at that time. */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { skinHost } from '@/components/skin/skin-host';
import { SkinSlot, type SkinSlotStatus } from '@/components/skin/skin-slot';
import { useHomeHref } from '@/lib/home-path';
import { EMOS, type Emo } from '@/lib/mood-tags';
import { chainHash, parseChain } from '@/lib/skin3d/chain';
import { type SkinParts, fetchSkin, resolveParts } from '@/lib/skin3d/pack';
import {
  type Chain,
  DEFAULT_HOLD_MS,
  EXTRA_FACES,
  type Face,
  SKIN_STATES,
  type SkinState,
  type Step,
} from '@/lib/skin3d/types';

/** the owner's words on the chips (plan §5); the chain keeps the tags */
const STATE_WORD: Record<SkinState, string> = {
  idle: 'idle',
  work: 'working',
  deleg: 'delegating',
  done: 'done',
  err: 'error',
  in: 'file in',
  out: 'file out',
};
const EMO_WORD: Record<Emo, string> = {
  calm: 'calm',
  curious: 'confused',
  focused: 'focused',
  determined: 'determined',
  frustrated: 'angry',
  proud: 'proud',
  happy: 'happy',
};

export default function SkinComposer() {
  const homeHref = useHomeHref();
  const [steps, setSteps] = useState<Step[]>([]);
  const [loop, setLoop] = useState(false);
  const [pick, setPick] = useState<{ state: SkinState; emo: Emo; face: Face | null }>({
    state: 'idle',
    emo: 'calm',
    face: null,
  });
  const [playing, setPlaying] = useState<Chain | null>(null);
  const [playKey, setPlayKey] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<SkinSlotStatus>('poster');
  const [posterMs, setPosterMs] = useState<number | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  // the parts the pack offers and the user's pick (the root's skinParts; a tap saves it)
  const [offer, setOffer] = useState<{ head: string[]; hair: string[]; face: string[] } | null>(
    null
  );
  const [parts, setParts] = useState<SkinParts | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    fetchSkin(ac.signal)
      .then((r) => {
        const P = r.pack?.parts;
        if (!P) return;
        setOffer({
          head: Object.keys(P.head ?? {}),
          hair: Object.keys(P.hair ?? {}),
          face: Object.keys(P.face ?? {}),
        });
        const res = r.pack ? resolveParts(r.pack, r.parts) : null;
        if (res) setParts({ head: res.head.id, hair: res.hair.id, face: res.face.id });
      })
      .catch(() => {});
    return () => ac.abort();
  }, []);
  const wear = (slot: 'head' | 'hair' | 'face', id: string | null) => {
    const next = { ...(parts ?? {}), [slot]: id };
    setParts(next);
    void fetch('/api/skin/parts', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
  };

  // the address is the chain: read it on open and when it changes (a link from MAIN)
  useEffect(() => {
    const read = () => {
      const { chain, errors: errs } = parseChain(window.location.hash);
      setErrors(errs);
      const t = new URLSearchParams(window.location.search).get('t');
      setClock(t != null && Number.isFinite(+t) ? +t : null);
      if (!chain.steps.length) return;
      setSteps(chain.steps);
      setLoop(chain.loop);
      setPlaying(chain);
      setPlayKey((k) => k + 1);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const chain: Chain = useMemo(() => ({ steps, loop }), [steps, loop]);
  const share = steps.length
    ? `${typeof window === 'undefined' ? '' : window.location.origin}/skin${chainHash(chain)}`
    : '';

  const play = () => {
    if (!steps.length) return;
    history.replaceState(null, '', chainHash(chain));
    setPlaying(chain);
    setPlayKey((k) => k + 1);
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      <header className="oz-head justify-start gap-2.5">
        <Link href={homeHref} className="oz-k sm">
          <LineIcon name="back" size={13} /> back
        </Link>
        <span className="text-[13px]">skin</span>
      </header>

      <section className="oz-blk">
        <h2>stage</h2>
        <div
          className="relative h-[52dvh] p-0"
          data-testid="skin-stage"
          data-status={status}
          data-poster-ms={posterMs ?? undefined}
        >
          <SkinSlot
            host={skinHost}
            state={playing ? (playing.steps[0]?.state ?? 'idle') : pick.state}
            chain={playing}
            chainKey={playKey}
            clock={clock}
            parts={parts}
            onStatus={(s, d) => (s === 'poster' ? setPosterMs(Number(d)) : setStatus(s))}
          />
          {status === 'none' && (
            <p
              className="note absolute inset-0 grid place-items-center text-center"
              data-testid="skin-none"
            >
              no skin is installed on this computer
            </p>
          )}
        </div>
      </section>

      {offer &&
        (['head', 'face', 'hair'] as const).map(
          (slot) =>
            (offer[slot].length > 0 || slot === 'hair') && (
              <section className="oz-blk" key={slot}>
                <h2>{slot}</h2>
                <div
                  className="oz-chips"
                  role="group"
                  aria-label={slot}
                  data-testid={`skin-part-${slot}`}
                >
                  {(slot === 'hair' || slot === 'face') && (
                    <button
                      type="button"
                      aria-pressed={!parts?.[slot]}
                      onClick={() => wear(slot, null)}
                    >
                      {slot === 'hair' ? 'none' : 'plate'}
                    </button>
                  )}
                  {offer[slot].map((id) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={parts?.[slot] === id}
                      onClick={() => wear(slot, id)}
                    >
                      {id}
                    </button>
                  ))}
                </div>
              </section>
            )
        )}

      <section className="oz-blk">
        <h2>state</h2>
        <div className="oz-chips" role="group" aria-label="state">
          {SKIN_STATES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={pick.state === s}
              onClick={() => setPick((p) => ({ ...p, state: s }))}
            >
              {STATE_WORD[s]}
            </button>
          ))}
        </div>
      </section>

      <section className="oz-blk">
        <h2>emotion</h2>
        <div className="oz-chips" role="group" aria-label="emotion">
          {EMOS.map((e) => (
            <button
              key={e}
              type="button"
              aria-pressed={pick.emo === e}
              onClick={() => setPick((p) => ({ ...p, emo: e }))}
            >
              {EMO_WORD[e]}
            </button>
          ))}
        </div>
      </section>

      <section className="oz-blk">
        <h2>face</h2>
        <div className="oz-chips" role="group" aria-label="face">
          <button
            type="button"
            aria-pressed={pick.face === null}
            onClick={() => setPick((p) => ({ ...p, face: null }))}
          >
            the emotion&apos;s
          </button>
          {EXTRA_FACES.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={pick.face === f}
              onClick={() => setPick((p) => ({ ...p, face: f }))}
            >
              {f.replace('_', ' ')}
            </button>
          ))}
        </div>
      </section>

      <section className="oz-blk">
        <h2>chain</h2>
        <div className="oz-chips" data-testid="skin-steps">
          {steps.map((st, i) => (
            <button
              key={i}
              type="button"
              aria-label={`remove step ${i + 1}`}
              onClick={() => setSteps((x) => x.filter((_, j) => j !== i))}
            >
              <span className="b">{i + 1}</span>
              {st.face ? st.face.replace('_', ' ') : EMO_WORD[st.emo]} / {STATE_WORD[st.state]} ×
            </button>
          ))}
          {!steps.length && <span>no steps yet</span>}
        </div>
        <div className="oz-chips">
          <button
            type="button"
            data-testid="skin-add"
            onClick={() =>
              setSteps((x) => [
                ...x,
                {
                  state: pick.state,
                  emo: pick.emo,
                  holdMs: DEFAULT_HOLD_MS,
                  ...(pick.face ? { face: pick.face } : {}),
                },
              ])
            }
          >
            add step
          </button>
          <button type="button" data-testid="skin-play" disabled={!steps.length} onClick={play}>
            play
          </button>
          <button type="button" aria-pressed={loop} onClick={() => setLoop((l) => !l)}>
            loop
          </button>
          <button type="button" disabled={!steps.length} onClick={() => setSteps([])}>
            clear
          </button>
        </div>
        {errors.length > 0 && <p className="note">{errors.join(' · ')}</p>}
        {share && (
          <p className="note break-all">
            <button
              type="button"
              className="mr-2 underline"
              onClick={() =>
                void navigator.clipboard?.writeText(share).then(
                  () => setCopied(true),
                  () => setCopied(false)
                )
              }
            >
              {copied ? 'copied' : 'copy link'}
            </button>
            <span data-testid="skin-share">{share}</span>
          </p>
        )}
      </section>
    </main>
  );
}
