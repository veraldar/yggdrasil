'use client';

/** Skins phase 0: the presence slot. Rendered ONLY when the flag is on (lib/skin/flag.ts) — with it off,
 *  none of this mounts and the page is today's page.
 *
 *  <SkinPresence> turns the page's signals into the ygg-skin/1 snapshot (lib/skin/snapshot.ts) and hands
 *  it to <SkinStage>, which shows the worn skin's stage in a frame the app does not trust:
 *    drawn → <iframe sandbox="allow-same-origin">, no script (CSP from app/api/skin/[name]); the app writes
 *            the pose classes on its <html> and --v (mouth) / --m (mic) every frame.
 *    live  → <iframe sandbox="allow-scripts">, the sealed frame; fed by postMessage: states, levels,
 *            feelings, counts — never text (liveMessage). It says {kind:'ready'} when it draws.
 *  Not loaded in 15 s, not drawn 3 s after load, or any error → no stage at all (today's look).
 *  pointer-events:none: taps stay the app's. */
import { useEffect, useRef, useState } from 'react';
import { diagEvent } from '@/lib/diag';
import { SKINS, type SkinId } from '@/lib/skin/flag';
import { micLevel } from '@/lib/skin/levels';
import {
  type MoodSig,
  type Signals,
  type Snapshot,
  type Stamps,
  buildSnapshot,
  drawnClasses,
  liveMessage,
  nextChangeIn,
  nextStamps,
  snapKey,
} from '@/lib/skin/snapshot';
import { mouthLevel } from '@/lib/speech';

/** the stage must draw within 3 s of its bytes being in (the frame's load event); the bytes themselves get
 *  15 s (a live stage is ~13 MB on the first visit, then cached by its ETag) */
const READY_MS = 3000;
const FETCH_MS = 15000;
/** test rigs only: `?skinwait=<ms>` stretches both deadlines on an overloaded host (software GL at load 50+);
 *  a phone never carries it. Capped at 120 s. */
function waitScale(ms: number): number {
  if (typeof window === 'undefined') return ms;
  const w = Number(new URLSearchParams(window.location.search).get('skinwait'));
  return Number.isFinite(w) && w > ms ? Math.min(w, 120000) : ms;
}
export const STAGE_H = 172;

type TreeLite = {
  agent?: string;
  busy?: boolean;
  archived?: boolean;
  card?: { needs?: string; status?: string; deferred?: unknown } | null;
};

/** what the page passes: the voice and its own busy/error/attachments; the rest the presence reads itself */
export type PageSignals = Pick<Signals, 'busy' | 'error' | 'filesIn' | 'voice'>;

/** sub-sessions working and cards asking, from the brain's tree (the page loads it only on its own
 *  turns; the brain does not pass tree.updated on — so the presence polls while it is shown) */
function useTreeCounts(): { subs: number; needs: number } {
  const [c, setC] = useState({ subs: 0, needs: 0 });
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch('/api/tree', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((rows: TreeLite[] | null) => {
          if (!live || !Array.isArray(rows)) return;
          const open = rows.filter((r) => !r.archived);
          const subs = open.filter((r) => r.busy && r.agent !== 'coordinator').length;
          const needs = open.filter(
            (r) => (r.card?.needs || '').trim() && r.card?.status !== 'done' && !r.card?.deferred
          ).length;
          setC((p) => (p.subs === subs && p.needs === needs ? p : { subs, needs }));
        })
        .catch(() => {});
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return c;
}

/** artifacts the home has (file out = one more) */
function useArtifactCount(): number {
  const [n, setN] = useState(-1);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch('/api/artifact', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
        .then((r) => r.json())
        .then((a) => {
          if (live && Array.isArray(a)) setN(a.length);
        })
        .catch(() => {});
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return n;
}

/** the feeling on the audio clock: the `ygg:mood` event (lib/skin/mood-queue.ts domSink) */
function useMood(): MoodSig {
  const [m, setM] = useState<MoodSig>({ emo: null, stance: null });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const emo = typeof d.emo === 'string' ? d.emo : null;
      const stance = typeof d.stance === 'string' && d.stance !== 'sincere' ? d.stance : null;
      setM((p) => (p.emo === emo && p.stance === stance ? p : { emo, stance }));
    };
    const end = () => setM({ emo: null, stance: null });
    window.addEventListener('ygg:mood', on);
    window.addEventListener('ygg:mood-end', end);
    return () => {
      window.removeEventListener('ygg:mood', on);
      window.removeEventListener('ygg:mood-end', end);
    };
  }, []);
  return m;
}

export function useSkinSnapshot(page: PageSignals): Snapshot {
  const tree = useTreeCounts();
  const arts = useArtifactCount();
  const mood = useMood();
  const sig: Signals = {
    ...page,
    subs: tree.subs,
    needs: tree.needs,
    filesOut: Math.max(0, arts),
    mood,
  };
  const prev = useRef<Signals | null>(null);
  const stamps = useRef<Stamps>({});
  const since = useRef({ key: '', at: Date.now() });
  const [, bump] = useState(0);
  const now = Date.now();
  // the first artifact count is a baseline, never a "file out"
  if (arts >= 0) {
    stamps.current = nextStamps(prev.current, sig, stamps.current, now);
    prev.current = sig;
  }
  const snap = buildSnapshot(sig, stamps.current, now, since.current.at);
  const key = snapKey(snap);
  if (key !== since.current.key) {
    since.current = { key, at: now };
    snap.state.since = now;
  }
  const wait = nextChangeIn(stamps.current, now);
  useEffect(() => {
    if (wait == null) return;
    const t = setTimeout(() => bump((n) => n + 1), wait + 20);
    return () => clearTimeout(t);
  }, [wait]);
  return snap;
}

export function SkinStage({
  skin,
  snap,
  recede = false,
}: {
  skin: SkinId;
  snap: Snapshot;
  recede?: boolean;
}) {
  const kind = SKINS[skin].kind;
  const frame = useRef<HTMLIFrameElement>(null);
  const [st, setSt] = useState<'loading' | 'ready' | 'failed'>('loading');
  const stRef = useRef(st);
  stRef.current = st;
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const t0 = useRef(0);
  const keyboard = useKeyboardUp();

  const fail = (why: string) => {
    if (stRef.current === 'failed') return;
    diagEvent('skin', `${skin} stage off: ${why}`);
    setSt('failed');
  };
  const ready = () => {
    if (stRef.current !== 'loading') return;
    diagEvent('skin', `${skin} stage ready in ${Math.round(performance.now() - t0.current)} ms`);
    setSt('ready');
  };

  // the fallbacks (15 s for the bytes, then 3 s to draw), and the live frame's "ready"
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = (ms: number, why: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => stRef.current === 'loading' && fail(why), ms);
  };
  useEffect(() => {
    t0.current = performance.now();
    arm(waitScale(FETCH_MS), `not loaded in ${waitScale(FETCH_MS)} ms`);
    const onMsg = (e: MessageEvent) => {
      if (kind !== 'live' || e.source !== frame.current?.contentWindow) return;
      const d = e.data;
      if (d && d.ygg === 'skin/1' && d.kind === 'ready') ready();
    };
    window.addEventListener('message', onMsg);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      window.removeEventListener('message', onMsg);
    };
  }, [skin]); // eslint-disable-line react-hooks/exhaustive-deps

  const onLoad = () => {
    const f = frame.current;
    if (!f) return;
    diagEvent('skin', `${skin} stage loaded in ${Math.round(performance.now() - t0.current)} ms`);
    if (kind === 'live') {
      arm(waitScale(READY_MS), `not ready ${waitScale(READY_MS)} ms after load`);
      f.contentWindow?.postMessage({ ygg: 'skin/1', kind: 'hello' }, '*');
      return;
    }
    try {
      const html = f.contentDocument?.documentElement;
      if (!html || html.dataset.kind !== 'drawn') return fail('not a drawn stage');
      html.className = drawnClasses(snapRef.current);
      ready();
    } catch (e) {
      fail(`frame unreadable: ${String(e)}`);
    }
  };

  // the snapshot: drawn → classes on its <html>; live → one message per change, never text
  const key = snapKey(snap);
  useEffect(() => {
    if (st !== 'ready') return;
    const f = frame.current;
    if (!f) return;
    try {
      if (kind === 'drawn') {
        const html = f.contentDocument?.documentElement;
        if (html) html.className = drawnClasses(snapRef.current);
      } else {
        f.contentWindow?.postMessage(liveMessage(snapRef.current), '*');
      }
    } catch (e) {
      fail(`write: ${String(e)}`);
    }
  }, [key, st, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // levels, read each frame: drawn → CSS variables; live → a small message when they move
  useEffect(() => {
    if (st !== 'ready') return;
    let raf = 0;
    let lv = -1;
    let lm = -1;
    let quietSent = false;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const f = frame.current;
      if (!f) return;
      const v = Math.round(mouthLevel() * 100) / 100;
      const m = Math.round(micLevel() * 100) / 100;
      if (v === lv && m === lm) return;
      lv = v;
      lm = m;
      try {
        if (kind === 'drawn') {
          const s = f.contentDocument?.documentElement.style;
          s?.setProperty('--v', String(v));
          s?.setProperty('--m', String(m));
        } else {
          const quiet = v === 0 && m === 0;
          if (quiet && quietSent) return;
          quietSent = quiet;
          f.contentWindow?.postMessage({ ygg: 'skin/1', kind: 'levels', mouth: v, mic: m }, '*');
          // rigs read the last level sent (a number, as the frame got it)
          if (f.parentElement) f.parentElement.dataset.mouth = String(v);
        }
      } catch {
        /* a skin never breaks the page */
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st, kind]);

  if (st === 'failed') return null;
  const iframe = (
    <iframe
      ref={frame}
      title={`${SKINS[skin].name} skin`}
      src={`/api/skin/${skin}`}
      sandbox={kind === 'live' ? 'allow-scripts' : 'allow-same-origin'}
      onLoad={onLoad}
      onError={() => fail('frame error')}
      tabIndex={-1}
      style={{
        width: '100%',
        height: '100%',
        border: 0,
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
  if (SKINS[skin].slot === 'main') {
    // the whole page behind MAIN's UI: fixed, under every in-flow box, never takes a tap
    return (
      <div
        className="oz-skin-main"
        data-testid="skin-stage"
        data-skin={skin}
        data-slot="main"
        data-state={st}
        data-pose={snap.state.pose}
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: -1,
          pointerEvents: 'none',
          opacity: st === 'ready' ? 1 : 0,
          transition: 'opacity .4s',
        }}
      >
        {iframe}
        <div
          data-testid="skin-scrim"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            transition: 'background .3s',
            background: recede
              ? 'linear-gradient(to bottom, rgba(6,6,14,0) 0, rgba(6,6,14,0) 62%, rgba(6,6,14,.55) 84%, rgba(6,6,14,.8) 100%)'
              : keyboard
                ? 'linear-gradient(to bottom, rgba(6,6,14,.55), rgba(6,6,14,.82) 40%, rgba(6,6,14,.92))'
                : 'linear-gradient(to bottom, rgba(6,6,14,.55) 0, rgba(6,6,14,.3) 12%, rgba(6,6,14,.42) 40%, rgba(6,6,14,.7) 70%, rgba(6,6,14,.9) 100%)',
          }}
        />
      </div>
    );
  }
  return (
    <div
      className="oz-skin-stage"
      data-testid="skin-stage"
      data-skin={skin}
      data-slot="presence"
      data-state={st}
      data-pose={snap.state.pose}
      aria-hidden="true"
      style={{
        pointerEvents: 'none',
        height: STAGE_H,
        margin: '4px 0 6px',
        borderRadius: 18,
        overflow: 'hidden',
        flex: 'none',
        opacity: st === 'ready' ? 1 : 0,
        transition: 'opacity .25s',
      }}
    >
      {iframe}
    </div>
  );
}

/** the on-screen keyboard is up when the visual viewport is much shorter than the layout one */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setUp(vv.height < window.innerHeight * 0.75);
    vv.addEventListener('resize', on);
    on();
    return () => vv.removeEventListener('resize', on);
  }, []);
  return up;
}

/** the slot itself: snapshot + stage (mounted only with the flag on) */
export function SkinPresence({
  skin,
  page,
  recede = false,
}: {
  skin: SkinId;
  page: PageSignals;
  /** main slot: the page's UI has stepped back (she speaks full screen) → no scrim over her face */
  recede?: boolean;
}) {
  const snap = useSkinSnapshot(page);
  return <SkinStage skin={skin} snap={snap} recede={recede} />;
}
