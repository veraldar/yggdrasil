'use client';

/** The skin slots (spec §4, §5): `presence` above MAIN's chat, `dock` (the same file in the hands-free strip), `home`
 *  (the small round figure of the roots bar and MAIN's header) and `main` (all of MAIN's page, behind the app's UI).
 *
 *  <SkinFeed> (one per page, renders nothing) turns the page's signals into the ygg-skin/1 snapshot
 *  (lib/skin/snapshot.ts = the contract's code) and publishes it; <SkinStage> / <SkinMainLayer> show the worn pack's
 *  stage in a frame the app does not trust and keep it fed:
 *    drawn → <iframe sandbox="allow-same-origin">, no script (CSP from app/api/skin/[sha]/[...path]); the app
 *            writes the §4.1 attributes on its <html>, --v/--m every frame, and §4.4 text.
 *    live  → <iframe sandbox="allow-scripts">, the sealed frame, inside an envelope of ours (lib/skin/envelope.ts: its
 *            CSP lets that frame load this one file and go nowhere else); fed by postMessage: §4.2 messages only, never
 *            text. It says {kind:'ready'} when it draws and {kind:'perf', fps} once a second.
 *  Not loaded in 15 s, not drawn 3 s after load, under 15 fps for 10 s (a `main` stage that sends no perf for 10 s
 *  too), or any error → that place shows today's UI (the theme stays). pointer-events:none: taps stay the app's. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SessionsIcon } from '@/components/app/header-parts';
import { diagEvent } from '@/lib/diag';
import { type RootCaps } from '@/lib/skin/choice';
import { STAGE_FRAME_ID, behindRelay, stageEnvelope } from '@/lib/skin/envelope';
import { errorSignal } from '@/lib/skin/error-signal';
import {
  type Slot,
  publishSnapshot,
  setSlotReady,
  useSlotReady,
  useSnapshot,
} from '@/lib/skin/feed';
import { micLevel } from '@/lib/skin/levels';
import { clearListFromMain, markListFromMain } from '@/lib/skin/nav';
import { hasSlot, stagePath } from '@/lib/skin/pack';
import { runSignals, subscribeRunSignals } from '@/lib/skin/run-lines';
import {
  ALL_CAPS,
  type Caps,
  DRAWN_ATTR_KEYS,
  type Motion,
  type Signals,
  type Snapshot,
  type Stamps,
  buildSnapshot,
  drawnAttrs,
  liveHello,
  liveLevels,
  liveMessage,
  liveMood,
  nextChangeIn,
  nextStamps,
  snapKey,
} from '@/lib/skin/snapshot';
import {
  LEVEL_TICK_MS,
  levelLoopOn,
  levelWriter,
  mainLayerVisibility,
} from '@/lib/skin/stage-cost';
import { type StageGate, type StageState, stageGate } from '@/lib/skin/stage-gate';
import { getCaption, mouthLevel, subscribeCaption } from '@/lib/speech';
import { type Worn, useUiSet, useWornSkin } from './skin-provider';

/** the stage must draw within 3 s of its bytes being in (the frame's load event); the bytes themselves get
 *  15 s (a live stage is ~13 MB on the first visit, then cached) — spec §4.5 */
const READY_MS = 3000;
const FETCH_MS = 15000;
export const STAGE_H = 172; // the presence, at 360 px width (spec §5)
export const DOCK_H = 130; // the hands-free dock: the presence stage at 130 px (addendum 1, ruling 3)
export const HOME_SIZE = 54; // MAIN's figure in the home roots bar (ruling 1)
const FPS_MIN = 15; // under this for 10 s and the stage is dropped (spec §4.5)
const FPS_WINDOW_MS = 10_000;

type TreeLite = {
  agent?: string;
  busy?: boolean;
  archived?: boolean;
  card?: { needs?: string; status?: string; deferred?: unknown } | null;
};

/** what the page passes: the voice and its own busy/error/attachments; the rest the feed reads itself */
export type PageSignals = Pick<Signals, 'busy' | 'error' | 'filesIn' | 'voice'> & {
  title?: string;
  /** which error the page shows (one banner = one key): an error the run started under is not that run's (lib/skin/error-signal.ts) */
  errorKey?: string;
};

/** the caps the snapshot reports: what the root's brain says it sends, plus what the app can still poll for
 *  on the home root (the phase-0 fallback for an old brain) */
export function capsOf(rc: RootCaps | null, home: boolean): Caps {
  return {
    ...ALL_CAPS,
    delegating: !!rc?.delegating || home,
    fileOut: !!rc?.fileOut || home,
  };
}

/** sub-sessions working and cards asking: the brain's `tree|` lines when it sends them, else the home
 *  brain's tree polled every 3 s while the presence is shown (the page loads it only on its own turns) */
function useTreeCounts(poll: boolean): { subs: number; needs: number; asks: string[] } {
  const [c, setC] = useState({ subs: 0, needs: 0, asks: [] as string[] });
  useEffect(() => {
    if (!poll) return;
    let live = true;
    const load = () =>
      fetch('/api/tree', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((rows: TreeLite[] | null) => {
          if (!live || !Array.isArray(rows)) return;
          const open = rows.filter((r) => !r.archived);
          const subs = open.filter((r) => r.busy && r.agent !== 'coordinator').length;
          const asking = open.filter(
            (r) => (r.card?.needs || '').trim() && r.card?.status !== 'done' && !r.card?.deferred
          );
          const asks = asking.map((r) => String(r.card?.needs).trim().slice(0, 140)).slice(0, 5);
          setC((p) =>
            p.subs === subs && p.needs === asking.length && p.asks.join('\n') === asks.join('\n')
              ? p
              : { subs, needs: asking.length, asks }
          );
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
  }, [poll]);
  return c;
}

/** artifacts the home has (file out = one more): the phase-0 fallback, polled every 3 s */
function useArtifactCount(poll: boolean): number {
  const [n, setN] = useState(-1);
  useEffect(() => {
    if (!poll) return;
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
  }, [poll]);
  return n;
}

/** the feeling on the audio clock: the `ygg:mood` event (lib/skin/mood-queue.ts domSink) */
function useMood() {
  const [m, setM] = useState<{ emo: string | null; stance: string | null }>({
    emo: null,
    stance: null,
  });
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

/** the on-screen keyboard is open: the visual viewport is clearly shorter than the layout viewport (spec §3.1 `kbd`) */
function useKbd(): boolean {
  const [k, setK] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setK(vv.height < document.documentElement.clientHeight - 120);
    on();
    vv.addEventListener('resize', on);
    return () => vv.removeEventListener('resize', on);
  }, []);
  return k;
}

/** reduced motion → the stage cuts instead of cross-fading (spec §3.2); the host tells it */
function useMotion(): Motion {
  const [m, setM] = useState<Motion>('full');
  useEffect(() => {
    const q = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setM(q.matches ? 'reduce' : 'full');
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return m;
}
export { useMotion };

export function useSkinSnapshot(page: PageSignals, worn: Worn): Snapshot {
  const home = worn.rootId == null;
  const run = useSyncExternalStore(subscribeRunSignals, runSignals, runSignals);
  const caps = capsOf(worn.caps, home);
  // a brain with caps says its lines (run.line on its bus → the page's run-events): the page starts from GET /root's
  // `counts` and follows them. An older brain (no caps): the home polls its tree and artifacts, as in phase 0.
  const brainSays = !!worn.caps?.delegating;
  const pollArts = home && !worn.caps?.fileOut;
  const start = brainSays ? worn.counts : null;
  const brainNeeds = run.treeLive ? run.needs : (start?.needs ?? 0);
  // the counts come from the brain's lines; the text of the asks (the cards) is read from the tree only while
  // a card is asking, so a brain that sends lines costs no polling when nothing asks
  const tree = useTreeCounts(home && (!brainSays || brainNeeds > 0));
  const arts = useArtifactCount(pollArts);
  const mood = useMood();
  const kbd = useKbd();
  const subs = run.treeLive
    ? run.subs
    : brainSays
      ? (start?.subs ?? 0)
      : caps.delegating
        ? tree.subs
        : 0;
  const needs = run.treeLive ? run.needs : brainSays ? (start?.needs ?? 0) : tree.needs;
  const errSig = useRef(errorSignal());
  const sig: Signals = {
    ...page,
    error: errSig.current(page.busy, page.error, page.errorKey ?? ''),
    filesIn: page.filesIn + run.filesIn,
    subs,
    needs,
    filesOut: pollArts ? Math.max(0, arts) : run.filesOut,
    kbd,
    mood,
  };
  const prev = useRef<Signals | null>(null);
  const stamps = useRef<Stamps>({});
  // ?skin-debug: the signals the rule saw, when they changed (the e2e prints it when a pose step fails)
  if (typeof location !== 'undefined' && /[?&]skin-debug\b/.test(location.search)) {
    const w = window as unknown as { __ozSig?: unknown[][] };
    const row = [sig.busy, sig.error, sig.subs, sig.filesIn, sig.filesOut];
    const log = (w.__ozSig ??= []);
    if (JSON.stringify(log[log.length - 1]?.slice(1)) !== JSON.stringify(row))
      log.push([Math.round(performance.now()), ...row]);
  }
  const since = useRef({ key: '', at: Date.now() });
  const [, bump] = useState(0);
  const now = Date.now();
  // the first artifact count is a baseline, never a "file out"
  if (!pollArts || arts >= 0) {
    stamps.current = nextStamps(prev.current, sig, stamps.current, now);
    prev.current = sig;
  }
  const text = { title: page.title, asks: needs > 0 ? tree.asks : [] };
  const snap = buildSnapshot(sig, stamps.current, now, 0, {
    look: worn.look,
    caps,
    text,
  });
  // `since` is the time of the last change of what the stage sees: the key leaves it out (it would change with
  // every render, and the page publishes on a change of the key)
  const key = snapKey(snap);
  if (key !== since.current.key) since.current = { key, at: now };
  snap.state.since = since.current.at;
  const wait = nextChangeIn(stamps.current, now);
  useEffect(() => {
    if (wait == null) return;
    const t = setTimeout(() => bump((n) => n + 1), wait + 20);
    return () => clearTimeout(t);
  }, [wait]);
  return snap;
}

/** one per page: builds the snapshot and publishes it for the slots (renders nothing) */
export function SkinFeed({ worn, page }: { worn: Worn; page: PageSignals }) {
  const snap = useSkinSnapshot(page, worn);
  // published only when something a slot shows has changed: the page itself reads the snapshot too (the keyboard
  // folds the presence into the header), and a new object per render would be a render loop
  const key = `${snapKey(snap)}|${JSON.stringify(snap.text ?? {})}`;
  const latest = useRef(snap);
  latest.current = snap;
  useEffect(() => {
    publishSnapshot(latest.current);
  }, [key]);
  useEffect(() => () => publishSnapshot(null), []);
  return null;
}

/** write the §4.1 attributes (and the counts) on a drawn stage's <html>; attributes the snapshot no longer
 *  has (emo/stance after speech, needs, kbd) are removed; `data-kind` is the skin's own and never touched */
function writeDrawn(html: HTMLElement, snap: Snapshot, slot: Slot, motion: Motion) {
  const w = drawnAttrs(snap, { slot, motion });
  for (const k of DRAWN_ATTR_KEYS) {
    if (k in w.attrs) {
      if (html.getAttribute(k) !== w.attrs[k]) html.setAttribute(k, w.attrs[k]);
    } else if (html.hasAttribute(k)) html.removeAttribute(k);
  }
  for (const [k, v] of Object.entries(w.vars)) html.style.setProperty(k, v);
}

/** §4.4: elements with data-ygg-text get their textContent set — never HTML */
function writeText(doc: Document, snap: Snapshot, caption: string) {
  const t = snap.text ?? {};
  const put = (kind: string, v: string) => {
    for (const el of Array.from(doc.querySelectorAll(`[data-ygg-text="${kind}"]`)))
      if (el.textContent !== v) el.textContent = v;
  };
  put('title', t.title ?? '');
  put('asks', (t.asks ?? []).join('\n'));
  put('caption', caption);
}

const FILE_SLOT = (slot: Slot) => (slot === 'dock' ? 'presence' : slot);

/** The frame of one slot: the stage file, its readiness and fallbacks, and its feed. `box` is the wrapper's
 *  style (each slot has its own place); the wrapper carries the test hooks. Renders nothing for a slot the
 *  pack does not claim, and nothing once the stage has failed. */
function SkinFrame({
  worn,
  slot,
  snap,
  box,
  size,
  covered = false,
}: {
  worn: Worn;
  slot: Slot;
  snap: Snapshot | null;
  box: React.CSSProperties;
  size?: number;
  /** something covers this stage (a sheet): it is hidden (contract §5, `main`) and its frame rate is not judged */
  covered?: boolean;
}) {
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const kind = worn.manifest.kind;
  const file = stagePath(kind, FILE_SLOT(slot) as 'presence' | 'home' | 'main');
  const src = `/api/skin/${worn.sha}/${file}`;
  // a live stage stands in its envelope: `frame` is then the envelope's window, which relays the ygg-skin/1 messages both ways
  const envelope = useMemo(
    () =>
      kind === 'live' && typeof location !== 'undefined'
        ? stageEnvelope(location.origin, src)
        : undefined,
    [kind, src]
  );
  const motion = useMotion();
  const motionRef = useRef(motion);
  motionRef.current = motion;
  // the text channel is for drawn stages (spec §4.4) — and never for the full page
  const text = kind === 'drawn' && slot !== 'main' && !!worn.manifest.channels?.includes('text');
  const frame = useRef<HTMLIFrameElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<StageState>('loading');
  const t0 = useRef(0);
  // the gate decides (lib/skin/stage-gate.ts), `st` only draws what it said: no render can put an old word back
  const gateRef = useRef<StageGate | null>(null);
  gateRef.current ??= stageGate((next, why) => {
    diagEvent(
      'skin',
      next === 'ready'
        ? `${worn.id} ${slot} stage ready in ${Math.round(performance.now() - t0.current)} ms`
        : `${worn.id} ${slot} stage off: ${why}`
    );
    setSt(next);
  });
  const gate = gateRef.current;
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const name = worn.manifest.name || worn.id;

  /** the envelope takes the colour scheme the frame has here: with another one the browser would paint it an opaque ground */
  const dress = () => {
    const f = frame.current;
    const root = f?.contentDocument?.documentElement;
    const scheme = f ? getComputedStyle(f).colorScheme : '';
    if (root && scheme && root.style.colorScheme !== scheme) root.style.colorScheme = scheme;
  };

  const hello = () => {
    const w = wrap.current?.getBoundingClientRect();
    frame.current?.contentWindow?.postMessage(
      liveHello(
        slot,
        Math.round(w?.width || size || 0),
        Math.round(w?.height || size || 0),
        motionRef.current
      ),
      '*'
    );
  };

  // the fallbacks (15 s for the bytes, then 3 s to draw), the live frame's "ready" and its frame rate
  useEffect(() => {
    t0.current = performance.now();
    gate.within(FETCH_MS, `not loaded in ${FETCH_MS} ms`);
    let lowSince: number | null = null;
    let lastPerf = 0;
    const onMsg = (e: MessageEvent) => {
      if (kind !== 'live' || e.source !== frame.current?.contentWindow) return;
      const d = e.data;
      if (!d || d.ygg !== 'skin/1') return;
      if (d.kind === 'ready') {
        dress();
        gate.ready();
      } else if (d.kind === 'perf' && typeof d.fps === 'number') {
        lastPerf = Date.now();
        if (coveredRef.current) {
          lowSince = null;
          return;
        }
        if (d.fps < FPS_MIN) {
          lowSince ??= lastPerf;
          if (lastPerf - lowSince >= FPS_WINDOW_MS) gate.fail(`under ${FPS_MIN} fps for 10 s`);
        } else lowSince = null;
      }
    };
    window.addEventListener('message', onMsg);
    const themed = kind === 'live' ? new MutationObserver(dress) : null;
    themed?.observe(document.documentElement, {
      attributeFilter: ['style', 'class', 'data-theme'],
    });
    // a `main` stage that sends no perf for 10 s is dropped too (spec §4.5)
    const watch =
      kind === 'live' && slot === 'main'
        ? setInterval(() => {
            if (gate.state !== 'ready') return;
            if (!lastPerf || coveredRef.current) lastPerf = Date.now(); // a hidden frame is not judged
            if (Date.now() - lastPerf >= FPS_WINDOW_MS) gate.fail('no perf for 10 s');
          }, 1000)
        : null;
    return () => {
      gate.stop();
      if (watch) clearInterval(watch);
      themed?.disconnect();
      window.removeEventListener('message', onMsg);
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setSlotReady(slot, st === 'ready');
    return () => setSlotReady(slot, false);
  }, [slot, st]);

  const onLoad = () => {
    const f = frame.current;
    if (!f) return;
    diagEvent(
      'skin',
      `${worn.id} ${slot} stage loaded in ${Math.round(performance.now() - t0.current)} ms`
    );
    if (kind === 'live') {
      const envelope = f.contentWindow;
      gate.within(READY_MS, `not ready ${READY_MS} ms after load`, (verdict) =>
        envelope ? behindRelay(window, envelope, verdict) : verdict()
      );
      dress();
      // the stage's frame loads once: a second load is a stage that went somewhere else (the envelope let it reach nothing)
      f.contentDocument
        ?.getElementById(STAGE_FRAME_ID)
        ?.addEventListener('load', () => gate.fail('the stage left its page'));
      hello();
      return;
    }
    try {
      const html = f.contentDocument?.documentElement;
      if (!html || html.dataset.kind !== 'drawn') return gate.fail('not a drawn stage');
      if (snapRef.current) writeDrawn(html, snapRef.current, slot, motionRef.current);
      gate.ready();
    } catch (e) {
      gate.fail(`frame unreadable: ${String(e)}`);
    }
  };

  // the snapshot: drawn → attributes (+ text) on its <html>; live → one message per change, never text
  const key = snap ? snapKey(snap) : '';
  const textKey = snap ? JSON.stringify(snap.text ?? {}) : '';
  const moodKey = snap ? `${snap.mood.emo}|${snap.mood.stance}` : '';
  useEffect(() => {
    if (st !== 'ready' || !snapRef.current) return;
    const f = frame.current;
    if (!f) return;
    try {
      if (kind === 'drawn') {
        const doc = f.contentDocument;
        if (doc?.documentElement) writeDrawn(doc.documentElement, snapRef.current, slot, motion);
        if (doc && text) writeText(doc, snapRef.current, '');
      } else {
        f.contentWindow?.postMessage(liveMessage(snapRef.current), '*');
      }
    } catch (e) {
      gate.fail(`write: ${String(e)}`);
    }
  }, [key, textKey, st, kind, text, motion]); // eslint-disable-line react-hooks/exhaustive-deps

  // a live stage hears each change of feeling (with its weights) and a change of motion / size again as a hello
  useEffect(() => {
    if (st !== 'ready' || kind !== 'live' || !snapRef.current) return;
    frame.current?.contentWindow?.postMessage(liveMood(snapRef.current.mood), '*');
  }, [moodKey, st, kind]);
  useEffect(() => {
    if (st !== 'ready' || kind !== 'live') return;
    hello();
  }, [motion]); // eslint-disable-line react-hooks/exhaustive-deps

  // The host's level loop: drawn → CSS variables; live → a small message. It exists only while something can move (the mouth, the
  // mic, a caption line) on a visible, uncovered stage — a main-thread frame every 16 ms makes Blink restyle every element with a
  // running CSS animation, which is most of a drawn skin's cost. Otherwise there is NO scheduled callback; the zero levels are
  // written once when it stops, so the stage never freezes mid-mouth. While it runs: a 40 ms timer (25 Hz, the live rate).
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const f = () => setHidden(document.hidden);
    f();
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  const [capOn, setCapOn] = useState(false);
  useEffect(() => {
    if (!text) return setCapOn(false);
    const f = () => setCapOn(!!getCaption());
    f();
    return subscribeCaption(f);
  }, [text]);
  const loopOn = levelLoopOn({
    ready: st === 'ready',
    hidden,
    covered,
    pose: snap?.state.pose ?? 'idle',
    handsFree: snap?.voice.mode === 'free' && snap.voice.link === 'ready',
    caption: capOn,
  });
  useEffect(() => {
    if (st !== 'ready') return;
    let lv = -1;
    let lm = -1;
    let cap = '';
    let quietSent = false;
    const writeDrawn = levelWriter();
    const debug = /[?&]skin-debug\b/.test(location.search); // a tick counter for the e2e probe, only under ?skin-debug
    const settle = () => {
      const f = frame.current;
      if (!f) return;
      try {
        if (text && cap && f.contentDocument && snapRef.current) {
          cap = '';
          writeText(f.contentDocument, snapRef.current, '');
        }
        if (kind === 'drawn') writeDrawn(f.contentDocument, 0, 0);
        else if (!quietSent) {
          quietSent = true;
          f.contentWindow?.postMessage(liveLevels(0, 0), '*');
        }
      } catch {
        /* a skin never breaks the page */
      }
    };
    if (!loopOn) {
      settle();
      return;
    }
    const tick = () => {
      if (debug) {
        const w = window as unknown as { __ozTicks?: number };
        w.__ozTicks = (w.__ozTicks ?? 0) + 1;
      }
      const f = frame.current;
      if (!f) return;
      try {
        if (text && snapRef.current) {
          const c = getCaption();
          const line = c ? c.text.slice(c.sentence.start, c.sentence.end).trim() : '';
          if (line !== cap && f.contentDocument) {
            cap = line;
            writeText(f.contentDocument, snapRef.current, line);
          }
        }
        if (kind === 'drawn') {
          // contract §4.1: quantised to 1/64, written on the element marked `data-levels` (else <html>), and only when it moved
          writeDrawn(f.contentDocument, mouthLevel(), micLevel());
          return;
        }
        const v = Math.round(mouthLevel() * 100) / 100;
        const m = Math.round(micLevel() * 100) / 100;
        // a live stage hears the levels at every tick (>= every 40 ms) while one is non-zero (spec §4.2), one quiet message after
        if (v === lv && m === lm && !(v || m)) return;
        lv = v;
        lm = m;
        quietSent = v === 0 && m === 0;
        f.contentWindow?.postMessage(liveLevels(v, m), '*');
      } catch {
        /* a skin never breaks the page */
      }
    };
    tick();
    const id = setInterval(tick, LEVEL_TICK_MS);
    return () => {
      clearInterval(id);
      settle();
    };
  }, [st, kind, text, loopOn]);

  if (st === 'failed') return null;
  return (
    <div
      ref={wrap}
      className="oz-skin-stage"
      data-testid={
        slot === 'dock' ? 'skin-dock' : slot === 'presence' ? 'skin-stage' : `skin-${slot}`
      }
      data-skin={worn.id}
      data-look={worn.look}
      data-slot={slot}
      data-state={st}
      data-pose={snap?.state.pose ?? 'idle'}
      aria-hidden="true"
      style={{
        pointerEvents: 'none',
        opacity: st === 'ready' ? 1 : 0,
        transition: 'opacity .25s',
        ...box,
      }}
    >
      <iframe
        ref={frame}
        title={`${name} skin`}
        src={kind === 'live' ? undefined : src}
        srcDoc={envelope}
        sandbox={kind === 'live' ? 'allow-scripts allow-same-origin' : 'allow-same-origin'}
        onLoad={onLoad}
        onError={() => gate.fail('frame error')}
        tabIndex={-1}
        style={{
          width: '100%',
          height: '100%',
          border: 0,
          display: 'block',
          pointerEvents: 'none',
          background: 'transparent',
        }}
      />
    </div>
  );
}

/** a small figure (home, spec §5): MAIN's face in the roots bar and the header. A circle of `size` CSS px. */
export function SkinFigure({
  worn,
  snap,
  size = HOME_SIZE,
  style,
}: {
  worn: Worn;
  snap: Snapshot | null;
  size?: number;
  style?: React.CSSProperties;
}) {
  if (!hasSlot(worn.manifest, 'home')) return null;
  return (
    <SkinFrame
      worn={worn}
      slot="home"
      snap={snap}
      size={size}
      box={{
        width: size,
        height: size,
        borderRadius: '50%',
        overflow: 'hidden',
        flex: 'none',
        ...style,
      }}
    />
  );
}

/** the presence above MAIN's chat (172 px) or, in the hands-free strip, the same file at the dock's height */
export function SkinStage({ worn, slot }: { worn: Worn; slot: 'presence' | 'dock' }) {
  const snap = useSnapshot();
  if (!hasSlot(worn.manifest, 'presence')) return null;
  return (
    <SkinFrame
      worn={worn}
      slot={slot}
      snap={snap}
      box={
        slot === 'dock'
          ? { position: 'absolute', inset: 0, height: '100%', borderRadius: 18, overflow: 'hidden' }
          : {
              height: STAGE_H,
              margin: '4px 0 6px',
              borderRadius: 18,
              overflow: 'hidden',
              flex: 'none',
            }
      }
    />
  );
}

/** the full page behind MAIN's session page (spec §5 `main`): a fixed frame, full width and 100lvh high — the keyboard
 *  never resizes it (`kbd` is in the snapshot, only the scrim deepens) — under the app's UI, with a readable scrim
 *  below the subject. Taps pass through. The caller gives the page `data-skin-main`. */
export function SkinMainLayer({ worn, covered = false }: { worn: Worn; covered?: boolean }) {
  const snap = useSnapshot();
  if (!hasSlot(worn.manifest, 'main')) return null;
  return (
    <>
      <SkinFrame
        worn={worn}
        slot="main"
        snap={snap}
        covered={covered}
        box={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100%',
          height: '100lvh',
          zIndex: -1,
          // a sheet covers the page: a hidden frame stops rendering (contract §5, `main`)
          visibility: mainLayerVisibility(covered),
        }}
      />
      <MainScrim kbd={!!snap?.kbd} />
    </>
  );
}

/** the scrim: clear over the subject (the upper half), deepening towards the chat; deeper still with the keyboard.
 *  Only shown while the stage is ready (an unready or failed one leaves the page as it was). */
function MainScrim({ kbd }: { kbd: boolean }) {
  const ok = useSlotReady('main');
  if (!ok) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="skin-main-scrim"
      data-kbd={kbd ? '1' : undefined}
      style={{
        position: 'fixed',
        inset: 0,
        height: '100lvh',
        zIndex: -1,
        pointerEvents: 'none',
        background: `linear-gradient(to bottom, transparent 0%, transparent 38%, color-mix(in srgb, var(--oz-bg) ${kbd ? 90 : 62}%, transparent) 62%, color-mix(in srgb, var(--oz-bg) ${kbd ? 96 : 84}%, transparent) 100%)`,
        transition: 'background .25s',
      }}
    />
  );
}

/** The labelled `sessions` key (contract §5, rev 4): the way from MAIN to the session list while a skin is worn — the
 *  first key of MAIN's header group and of the stepped-back control row while a reply is spoken. The count badge is
 *  how many sessions of this root ask for the owner. It is the app's, never the skin's. */
export function SessionsKey({
  needs,
  where,
  href = '/',
  fromMain = true,
}: {
  needs: number;
  where: 'header' | 'deck';
  /** tapped on a MAIN page: the list's MAIN bar may then go back (lib/skin/nav.ts). From another session the entry before the list is that session, not MAIN */
  fromMain?: boolean;
  /** this root's session list (the home screen `/<home root>`); `/` forwards to the root list */
  href?: string;
}) {
  // an icon since rev 2.7 (addendum 15, H4): the bulleted list, the asks count as its badge
  return (
    <SessionsIcon
      needs={needs}
      href={href}
      testId={`sessions-key-${where}`}
      onClick={fromMain ? markListFromMain : clearListFromMain}
    />
  );
}

/** MAIN's figure in the roots bar at the bottom of a root's front page (home slot, ~54 px, at the right end): the
 *  root's face, fed by what the bar knows. Nothing at all when no skin is worn, or the skin has no `home` stage. */
export function RootsBarFigure({
  busy,
  speaking,
  free,
}: {
  busy: boolean;
  speaking: boolean;
  free: boolean;
}) {
  const worn = useWornSkin();
  // the bar is the plain list's (sets have no bar: the list's back pill is gone, rev 2.8), so MAIN's face is the bar's alone
  if (!worn || !hasSlot(worn.manifest, 'home')) return null;
  return <BarFigure worn={worn} busy={busy} speaking={speaking} free={free} />;
}

function BarFigure({
  worn,
  busy,
  speaking,
  free,
  size,
  inline = false,
}: {
  worn: Worn;
  busy: boolean;
  speaking: boolean;
  free: boolean;
  size?: number;
  inline?: boolean;
}) {
  const snap = useSkinSnapshot(
    {
      busy,
      error: false,
      filesIn: 0,
      title: 'MAIN',
      voice: {
        link: free ? 'ready' : 'off',
        mode: free ? 'free' : 'text',
        turnOpen: false,
        holding: false,
        tone: speaking ? 'speaking' : 'idle',
        badge: speaking ? 'speaking' : '',
        speech: speaking ? 'playing' : 'idle',
      },
    },
    worn
  );
  return (
    <SkinFigure
      worn={worn}
      snap={snap}
      size={size}
      style={inline ? undefined : { position: 'absolute', right: 12, top: 14, zIndex: 3 }}
    />
  );
}
