'use client';

/** The skin slots (spec §4, §5): `dock` (the presence file in the hands-free strip), `home` (the small round figure of the
 *  roots bar and MAIN's text) and `main` (all of MAIN's page, behind the app's UI). Owner 12-26: outside hands-free the
 *  skin is only a small round figure at the right of MAIN's text, the lines run round it — never in the header, never behind the chat.
 *
 *  <SkinFeed> (one per page, renders nothing) turns the page's signals into the ygg-skin/1 snapshot
 *  (lib/skin/snapshot.ts = the contract's code) and publishes it; <TextFigure> / <SkinDock> / <SkinMainLayer> show the worn pack's
 *  stage in a frame the app does not trust and keep it fed:
 *    drawn → <iframe sandbox="allow-same-origin">, no script (CSP from app/api/skin/[sha]/[...path]); the app
 *            writes the §4.1 attributes on its <html>, --v/--m every frame, and §4.4 text.
 *    live  → <iframe sandbox="allow-scripts">, the sealed frame, inside an envelope of ours (lib/skin/envelope.ts: its
 *            CSP lets that frame load this one file and go nowhere else); fed by postMessage: §4.2 messages only, never
 *            text. It says {kind:'ready'} when it draws and {kind:'perf', fps} once a second.
 *  Not loaded in 15 s, not drawn 3 s after load, under 15 fps for 10 s (a `main` stage that sends no perf for 10 s
 *  too), or any error → that place shows today's UI (the theme stays). pointer-events:none: taps stay the app's. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SessionsIcon } from '@/components/app/header-parts';
import { diagEvent } from '@/lib/diag';
import { useSiteAppOpen } from '@/lib/mods-open';
import { type RootCaps } from '@/lib/skin/choice';
import { STAGE_FRAME_ID, behindRelay, stageEnvelope } from '@/lib/skin/envelope';
import { errorSignal } from '@/lib/skin/error-signal';
import {
  type Slot,
  faceMoved,
  onFaceMoved,
  publishSnapshot,
  setFaceSpot,
  setSlotOff,
  setSlotReady,
  useFaceSpot,
  useSlotOff,
  useSlotReady,
  useSnapshot,
} from '@/lib/skin/feed';
import { micLevel } from '@/lib/skin/levels';
import { clearListFromMain, markListFromMain } from '@/lib/skin/nav';
import { hasSlot, stagePath } from '@/lib/skin/pack';
import { type PageNow, ReadMood, readSink } from '@/lib/skin/read-mood';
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
import { getCaption, mouthLevel, mouthShape, subscribeCaption } from '@/lib/speech';
import { useDressHold } from '@/lib/skin/dress';
import { type Worn, useUiSet, useWornSkin } from './skin-provider';

/** the stage must draw within 3 s of its bytes being in (the frame's load event); the bytes themselves get
 *  15 s (a live stage is ~13 MB on the first visit, then cached) — spec §4.5 */
const READY_MS = 3000;
const FETCH_MS = 15000;
const LINE_H = 48; // the line under the figure in hands-free (.oz-freeline)
export const HOME_SIZE = 54; // MAIN's figure in the home roots bar (ruling 1)
/** MAIN's figure in its header (hands-free with the keyboard open); a set may ask for a smaller one (styles/brand.css) */
const FACE_SIZE = 'var(--oz-head-face, 36px)';
const FACE_GAP = 'var(--oz-head-face-gap, 4px)';
/** The figure in MAIN's text (outside hands-free; owner 12-26 17:52: "no cricle aeouns it should be better integrated witht he rest of
 *  the us and you choose a size that looks good"): no plate and no ring, the figure stands on the page itself. About 128 px wide on a
 *  phone, a little less on a narrow one: a drawn pack shows its larger drawing (`presence`, 16 : 12.4) without its ground, a `main`
 *  stage is a bust that fades out into the page, and a pack with only a small `home` stage of its own ground a square that fades too.
 *  The clear space round it, and how far under the header it stands. */
const TEXT_FIG = {
  drawn: { w: 'min(128px, 36vw)', h: 'calc(min(128px, 36vw) * .775)' },
  home: { w: 'min(96px, 27vw)', h: 'min(96px, 27vw)' },
  bust: { w: 'min(128px, 36vw)', h: 'calc(min(128px, 36vw) * 1.125)' },
};
const TEXT_FIG_GAP = 8;
const TEXT_FIG_TOP = 6;
/** the head page's live figure: twice the one in the text */
const HEAD_PREVIEW = { w: 'min(256px, 72vw)', h: 'calc(min(256px, 72vw) * 1.125)' };
/** A `main` stage in the text (a pack without a `home` stage): the same frame, kept a portrait — so the stage keeps the
 *  composition it has on the whole page, head and shoulders in the upper half (contract §5) — and only its head shows. In
 *  percent of the box, so the crop is the same at every phone width; the frame is then about 192 × 257 px, a fifth of the page's
 *  pixels to draw. */
const FACE_CROP: React.CSSProperties = {
  position: 'absolute',
  width: '150%',
  height: '179%',
  left: '-25%',
  top: '-16%',
};
/** its ground fades out into the page: there is no edge to see, the head stands in its own light */
const FADE_SHAPE =
  'radial-gradient(ellipse 50% 47% at 50% 47%, #000 44%, rgba(0, 0, 0, .55) 70%, transparent 100%)';
const FADE: React.CSSProperties = { maskImage: FADE_SHAPE, WebkitMaskImage: FADE_SHAPE };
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
  /** the owner's turn that failed without a banner (a spoken one): its message id, else '' */
  failedRun?: string;
  /** the last reply as the model wrote it: a live figure shows its feelings while it is read (lib/skin/read-mood.ts) */
  reply?: PageNow['reply'];
  shown?: boolean;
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

/** the feeling on the audio clock: the `ygg:mood` event (lib/skin/mood-queue.ts domSink). `face` = the model's own word */
function useMood() {
  const [m, setM] = useState<{ emo: string | null; stance: string | null; face: string | null }>({
    emo: null,
    stance: null,
    face: null,
  });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const emo = typeof d.emo === 'string' ? d.emo : null;
      const stance = typeof d.stance === 'string' && d.stance !== 'sincere' ? d.stance : null;
      const face = typeof d.face === 'string' ? d.face : null;
      setM((p) =>
        p.emo === emo && p.stance === stance && p.face === face ? p : { emo, stance, face }
      );
    };
    const end = () => setM({ emo: null, stance: null, face: null });
    window.addEventListener('ygg:mood', on);
    window.addEventListener('ygg:mood-end', end);
    return () => {
      window.removeEventListener('ygg:mood', on);
      window.removeEventListener('ygg:mood-end', end);
    };
  }, []);
  return m;
}

/** a reply that is not spoken: its feelings on a reading clock, for a live figure (a drawn one wears a feeling only while it speaks) */
function useReadMood(on: boolean, page: PageSignals) {
  const reader = useRef<ReadMood | null>(null);
  useEffect(() => {
    if (!on) return;
    const r = (reader.current = new ReadMood(readSink));
    return () => {
      r.stop();
      reader.current = null;
    };
  }, [on]);
  const { id = '', raw = '', done = false } = page.reply ?? {};
  const shown = !!page.shown;
  const voice = page.voice.speech !== 'idle' || page.voice.mode === 'free';
  useEffect(() => {
    reader.current?.see({ reply: id ? { id, raw, done } : null, shown, busy: page.busy, voice });
  }, [on, id, raw, done, shown, page.busy, voice]);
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
  const failSig = useRef(errorSignal());
  const failed = page.failedRun ?? '';
  const spokenFail = failSig.current(page.busy, !!failed, failed);
  const sig: Signals = {
    ...page,
    error: errSig.current(page.busy, page.error, page.errorKey ?? '') || spokenFail,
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
  useReadMood(worn.manifest.kind === 'live', page);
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
function SkinFrame(props: FrameProps) {
  // while an app that reads a site is open no other script runs on the page (spec §11.3): a live skin shows its picture
  const quiet = useSiteAppOpen();
  return quiet && props.worn.manifest.kind === 'live' ? (
    <SkinStill {...props} />
  ) : (
    <SkinStageFrame {...props} />
  );
}

function SkinStill({ worn, slot, box, crop }: FrameProps) {
  return (
    <div
      className="oz-skin-stage"
      data-testid={`skin-${slot}`}
      data-skin={worn.id}
      data-look={worn.look}
      data-slot={slot}
      data-state="still"
      aria-hidden="true"
      style={{ pointerEvents: 'none', ...box }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/skin/${worn.sha}/preview.webp`}
        alt=""
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', ...crop }}
      />
    </div>
  );
}

type FrameProps = {
  worn: Worn;
  slot: Slot;
  snap: Snapshot | null;
  box: React.CSSProperties;
  size?: number;
  /** the frame's own place in the box when the box shows only a part of it (the header circle); a change of it never reloads the frame */
  crop?: React.CSSProperties;
  /** something covers this stage (a sheet): it is hidden (contract §5, `main`) and its frame rate is not judged */
  covered?: boolean;
  /** the stage this place shows, when it is not the one of its own name (the figure in the text shows the larger presence stage) */
  stage?: Slot;
  /** a drawn stage without its ground: it stands on the page */
  bare?: boolean;
};

function SkinStageFrame({
  worn,
  slot,
  snap,
  box,
  size,
  crop,
  covered = false,
  stage = slot,
  bare = false,
}: FrameProps) {
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const kind = worn.manifest.kind;
  const file = stagePath(kind, FILE_SLOT(stage) as 'presence' | 'home' | 'main');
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
  /** a stage that stands on the page itself has no strip to put the voice link's light in: it would be a dot on the page (the bars tell it) */
  const onPage = (x: Snapshot): Snapshot =>
    bare ? { ...x, voice: { ...x.voice, link: 'off' } } : x;

  /** the envelope (and a drawn stage without its ground) takes the colour scheme the frame has here: with another one the browser would
   *  paint it an opaque ground */
  const dress = () => {
    const f = frame.current;
    const root = f?.contentDocument?.documentElement;
    const scheme = f ? getComputedStyle(f).colorScheme : '';
    if (root && scheme && root.style.colorScheme !== scheme) root.style.colorScheme = scheme;
  };

  /** the theme the stage was last told: it may settle after the frame loaded (a theme that follows the phone's light/dark is read first) */
  const told = useRef('');
  const hello = () => {
    told.current = worn.theme;
    const w = frame.current?.getBoundingClientRect();
    frame.current?.contentWindow?.postMessage(
      liveHello(
        slot,
        Math.round(w?.width || size || 0),
        Math.round(w?.height || size || 0),
        motionRef.current,
        worn.look,
        worn.theme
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
    const themed = kind === 'live' || bare ? new MutationObserver(dress) : null;
    themed?.observe(document.documentElement, {
      attributeFilter: ['style', 'class', 'data-theme'],
    });
    // a `main` stage that sends no perf for 10 s is dropped too (spec §4.5). It draws nothing, and says nothing, while the page is hidden
    // (another app, the screen off), and a page that stood still itself has not read what the stage said: neither is the stage's silence
    let lastTick = Date.now();
    const watch =
      kind === 'live' && slot === 'main'
        ? setInterval(() => {
            const late = Date.now() - lastTick > 3000;
            lastTick = Date.now();
            if (gate.state !== 'ready') return;
            if (!lastPerf || coveredRef.current || document.hidden || late) {
              lastPerf = Date.now(); // not judged
              lowSince = null;
            }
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

  useDressHold(st === 'loading'); // the page is not complete without its figure (a stage that fails, or is slow past the cap, lets go)
  useEffect(() => {
    setSlotReady(slot, st === 'ready');
    setSlotOff(slot, st === 'failed');
    return () => {
      setSlotReady(slot, false);
      setSlotOff(slot, false);
    };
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
      if (snapRef.current) writeDrawn(html, onPage(snapRef.current), stage, motionRef.current);
      if (bare) {
        for (const el of [html, f.contentDocument?.body])
          el?.style.setProperty('background', 'transparent', 'important');
        dress();
      }
      gate.ready();
    } catch (e) {
      gate.fail(`frame unreadable: ${String(e)}`);
    }
  };

  // the snapshot: drawn → attributes (+ text) on its <html>; live → one message per change, never text
  const key = snap ? snapKey(snap) : '';
  const textKey = snap ? JSON.stringify(snap.text ?? {}) : '';
  const moodKey = snap ? `${snap.mood.emo}|${snap.mood.stance}|${snap.mood.face ?? ''}` : '';
  useEffect(() => {
    if (st !== 'ready' || !snapRef.current) return;
    const f = frame.current;
    if (!f) return;
    try {
      if (kind === 'drawn') {
        const doc = f.contentDocument;
        if (doc?.documentElement)
          writeDrawn(doc.documentElement, onPage(snapRef.current), stage, motion);
        if (doc && text) writeText(doc, snapRef.current, '');
      } else {
        f.contentWindow?.postMessage(liveMessage(snapRef.current), '*');
      }
    } catch (e) {
      gate.fail(`write: ${String(e)}`);
    }
  }, [key, textKey, st, kind, text, motion]); // eslint-disable-line react-hooks/exhaustive-deps

  // a live stage hears each change of feeling (with its weights), and a change of motion, size or theme (contract 1.2) again as a hello
  useEffect(() => {
    if (st !== 'ready' || kind !== 'live' || !snapRef.current) return;
    frame.current?.contentWindow?.postMessage(liveMood(snapRef.current.mood), '*');
  }, [moodKey, st, kind]);
  useEffect(() => {
    if (st !== 'ready' || kind !== 'live') return;
    hello();
  }, [motion, crop]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (st === 'ready' && kind === 'live' && told.current !== worn.theme) hello();
  }, [st, kind, worn.theme]); // eslint-disable-line react-hooks/exhaustive-deps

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
    let ls = ''; // the last mouth shape sent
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
        // a live stage hears the levels at every tick (>= every 40 ms) while one is non-zero (spec §4.2), one quiet message after.
        // The voice's mouth shape rides along while a reply is heard (contract 1.1)
        const shape = mouthShape();
        const s = shape ? `${shape.open}|${shape.wide}|${shape.round}|${shape.closed}` : '';
        if (v === lv && m === lm && s === ls && !(v || m)) return;
        lv = v;
        lm = m;
        ls = s;
        quietSent = v === 0 && m === 0 && !shape;
        f.contentWindow?.postMessage(liveLevels(v, m, shape), '*');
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
      data-testid={`skin-${slot}`}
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
          ...crop,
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

/** the voice link's light is for the dock: MAIN keeps its link warm outside hands-free too, and at this size a drawn stage puts the
 *  light on its own face (Mochi: over an eye). As the bar's figure: the pose alone tells what goes on. */
const useCalm = (snap: Snapshot | null) =>
  useMemo(
    () => (snap ? { ...snap, voice: { ...snap.voice, link: 'off' as const } } : snap),
    [snap]
  );

/** MAIN's figure in its header: in hands-free while the keyboard is open, for a pack with a `home` stage. Outside hands-free the
 *  figure is in the text (<TextFigure>, owner 12-26 16:26) and the header is as without a skin. */
export function HeadFace({
  worn,
  snap,
  free,
}: {
  worn: Worn;
  snap: Snapshot | null;
  free: boolean;
}) {
  const calm = useCalm(snap);
  if (!free || !snap?.kbd) return null;
  return (
    <SkinFigure
      worn={worn}
      snap={calm}
      size={36}
      style={{ marginInline: FACE_GAP, width: FACE_SIZE, height: FACE_SIZE }}
    />
  );
}

/** The worn head, live, on the page where heads are chosen: it stands there idle and changes with the choice (no reload: the stage
 *  is told the look). A `main` stage is cut to head and shoulders as in MAIN's text; a pack with only a small `home` stage shows that.
 *  The box keeps its height when a stage fails, so nothing below jumps. */
export function HeadPreview({ worn }: { worn: Worn }) {
  const snap = useMemo(
    () =>
      buildSnapshot(
        {
          busy: false,
          error: false,
          needs: 0,
          subs: 0,
          filesIn: 0,
          filesOut: 0,
          kbd: false,
          voice: {
            link: 'off',
            mode: 'text',
            turnOpen: false,
            holding: false,
            tone: 'idle',
            badge: '',
            speech: 'idle',
          },
          mood: { emo: null, stance: null },
        },
        {},
        Date.now(),
        0,
        { look: worn.look }
      ),
    [worn.look]
  );
  const main = hasSlot(worn.manifest, 'main');
  if (!main && !hasSlot(worn.manifest, 'home')) return null;
  return (
    <div
      data-testid="head-preview"
      style={{ display: 'flex', justifyContent: 'center', minHeight: main ? HEAD_PREVIEW.h : 160 }}
    >
      {main ? (
        <div
          style={{
            position: 'relative',
            overflow: 'hidden',
            width: HEAD_PREVIEW.w,
            height: HEAD_PREVIEW.h,
            ...FADE,
          }}
        >
          <SkinFrame
            worn={worn}
            slot="main"
            snap={snap}
            crop={FACE_CROP}
            box={{ width: '100%', height: '100%' }}
          />
        </div>
      ) : (
        <SkinFigure worn={worn} snap={snap} size={160} />
      )}
    </div>
  );
}

/** MAIN's figure outside hands-free (owner 12-26: "should not be in header, should be to right (maybe twise currwnt size) with the
 *  text going aroujd it"): at the right edge of the transcript, a float, so the messages' own lines run round its outline. It is the first child of the scroller and stays that one element (a frame that moves in the document loads again); an
 *  empty float without width before it pushes it down to where it belongs:
 *    the reader sits at the end → at the top of the visible text; a new message, a streamed line, the keyboard: there again.
 *    the reader scrolled up → it stays beside the words it stood at and scrolls with them.
 *  The pack's `home` stage, in its larger drawing (`presence`) when it has one, or — for a pack that has
 *  only `main` — the empty place <SkinMainLayer> shows its head in. Nothing, and
 *  no gap in the text, when the pack has neither or its stage was dropped. */
export function TextFigure({
  worn,
  snap,
  free,
  scroller,
  stick,
  pad,
}: {
  worn: Worn;
  snap: Snapshot | null;
  free: boolean;
  scroller: React.RefObject<HTMLDivElement | null>;
  /** the page's own word for "the reader sits at the end" */
  stick: React.RefObject<boolean>;
  /** the empty box above the messages, for a chat that stands at the bottom of the page (a full-page skin); it is given its height here */
  pad: React.RefObject<HTMLDivElement | null>;
}) {
  const home = hasSlot(worn.manifest, 'home');
  const drawn = home && worn.manifest.kind === 'drawn' && hasSlot(worn.manifest, 'presence');
  const { w, h } = TEXT_FIG[drawn ? 'drawn' : home ? 'home' : 'bust'];
  const off = useSlotOff(home ? 'home' : 'main');
  const calm = useCalm(snap);
  // A stage that was dropped stays dropped: its frame leaves with this figure, and the slot's own word "off" leaves with the frame — without
  // this one it would be made again, fail again, and so on. The next try is after hands-free, or with another pack.
  const [dropped, setDropped] = useState('');
  useEffect(() => {
    if (free) setDropped('');
    else if (off) setDropped(worn.sha);
  }, [free, off, worn.sha]);
  const show = !free && !off && dropped !== worn.sha && (home || hasSlot(worn.manifest, 'main'));
  const lead = useRef<HTMLElement>(null);
  const spot = useRef<HTMLElement | null>(null);
  const at = useRef<{ id: string; d: number } | null>(null); // the message it stands at, and how far under that message's top
  const seen = useRef('');
  const place = useRef(() => {
    const sc = scroller.current;
    const l = lead.current;
    const f = spot.current;
    if (!sc || !l || !f) return;
    const top = (el: Element) => el.getBoundingClientRect().top;
    const p = pad.current;
    /** the message it stands at now */
    const standsAt = () => {
      const y = top(f);
      let m: HTMLElement | null = null;
      for (const el of sc.querySelectorAll<HTMLElement>('[data-mid]')) {
        if (top(el) > y + 1 && m) break;
        m = el;
      }
      return m ? { id: m.dataset.mid || '', d: y - top(m) } : null;
    };
    // where the messages end, against the end of the box (0 = they fill it)
    const spare = () => {
      const last = sc.lastElementChild;
      if (!last) return 0;
      const pb = parseFloat(getComputedStyle(sc).paddingBottom) || 0;
      return Math.round(
        sc.getBoundingClientRect().bottom - pb - last.getBoundingClientRect().bottom
      );
    };
    const key = () =>
      [
        sc.scrollHeight,
        sc.clientHeight,
        sc.clientWidth,
        l.offsetHeight,
        p?.offsetHeight ?? -1,
        p && sc.scrollHeight <= sc.clientHeight ? spare() : 0,
      ].join();
    if (stick.current) {
      if (key() === seen.current) return;
      if (p) {
        // a chat shorter than the page stands at its bottom; the figure stays at the top, and only lines beside it make room for it
        p.style.height = '0px';
        l.style.height = '0px';
        for (let k = 0; k < 4 && sc.scrollHeight <= sc.clientHeight; k++) {
          const d = spare();
          if (d === 0) break;
          p.style.height = `${Math.max(0, p.offsetHeight + d)}px`;
        }
        if (sc.scrollHeight > sc.clientHeight)
          p.style.height = `${Math.max(0, p.offsetHeight - (sc.scrollHeight - sc.clientHeight))}px`;
      }
      // the lines it moves aside make the text longer, and that moves the end: a few rounds; where they do not settle (a table that
      // fits beside it or not), the round that came nearest
      const want = () => {
        const y0 = top(l) - top(sc) + sc.scrollTop;
        return Math.max(
          0,
          Math.round(sc.scrollHeight - sc.clientHeight + TEXT_FIG_TOP - TEXT_FIG_GAP - y0)
        );
      };
      let best = { h: l.offsetHeight, off: Infinity };
      let from = Infinity;
      /** how far from where it belongs it stands with this height; cut off by the header (over 4 px: her faded border) never wins */
      const at0 = (h: number) => {
        if (h !== l.offsetHeight) l.style.height = `${h}px`;
        const w = want();
        const off = w > h + 4 ? 1e4 + w - h : Math.abs(h - w);
        if (off < best.off) best = { h, off };
        from = Math.min(from, w);
        return w;
      };
      for (let k = 0, h = best.h; k < 6; k++) {
        const w = at0(h);
        if (w === h) break;
        h = k < 3 ? w : Math.round((h + w) / 2);
      }
      // a block too wide to stand beside it (a table, code) goes under it and takes the end along: then the first place further down
      // where it is whole, which is right under that block
      if (best.off > 40) {
        const step = 24;
        let h = from;
        const to = from + sc.clientHeight;
        while (h < to && at0(h) > h + 4) h += step;
        for (let lo = h - step, hi = h, k = 0; k < 3 && hi < to && lo >= from; k++) {
          const mid = Math.round((lo + hi) / 2);
          if (at0(mid) > mid + 4) lo = mid;
          else hi = mid;
        }
      }
      if (best.h !== l.offsetHeight) l.style.height = `${best.h}px`;
      sc.scrollTop = sc.scrollHeight;
      at.current = standsAt();
    } else {
      // the page opened somewhere up in the chat: it had no place yet, so it takes the one in the reader's view, and stays there
      if (!at.current) {
        l.style.height = `${Math.max(0, Math.round(top(sc) + TEXT_FIG_TOP - TEXT_FIG_GAP - top(l)))}px`;
        at.current = standsAt();
        if (!at.current) return;
      }
      const m = sc.querySelector(`[data-mid="${CSS.escape(at.current.id)}"]`);
      const h = m
        ? Math.max(0, Math.round(top(m) + at.current.d - TEXT_FIG_GAP - top(l)))
        : l.offsetHeight;
      if (Math.abs(h - l.offsetHeight) > 1) l.style.height = `${h}px`;
      else if (key() === seen.current) return;
    }
    seen.current = key();
    faceMoved();
  });
  useLayoutEffect(() => {
    const box = pad;
    if (!show) return;
    return () => {
      seen.current = '';
      if (box.current) box.current.style.height = '';
    };
  }, [show, pad]);
  // before the paint, with every render of the page: that is when messages come, grow and go
  useLayoutEffect(() => {
    if (show) place.current();
  });
  useEffect(() => {
    const sc = scroller.current;
    if (!show || !sc) return;
    const again = () => place.current();
    const ro = new ResizeObserver(again); // the keyboard, a taller composer, a turned phone
    ro.observe(sc);
    sc.addEventListener('load', again, true); // a picture in a message has its height now
    // the markdown of an answer lands after the page's own render: before that frame is painted
    const mo = new MutationObserver(again);
    mo.observe(sc, { childList: true, characterData: true, subtree: true });
    // back at the end by hand, and it was left further up: once the finger's scroll is over
    const back = () => {
      const f = spot.current?.getBoundingClientRect();
      const c = sc.getBoundingClientRect();
      if (!stick.current || !f || (f.top >= c.top && f.bottom <= c.bottom)) return;
      seen.current = '';
      place.current();
    };
    sc.addEventListener('scrollend', back);
    return () => {
      ro.disconnect();
      mo.disconnect();
      sc.removeEventListener('scrollend', back);
      sc.removeEventListener('load', again, true);
      seen.current = '';
    };
  }, [show, scroller, stick]);
  if (!show) return null;
  return (
    <>
      <i
        ref={lead}
        aria-hidden="true"
        data-testid="skin-text-lead"
        style={{ float: 'right', width: 0, height: 0, margin: `-${TEXT_FIG_GAP}px 0 0` }} // the clear space above the figure is not a step down
      />
      <span
        ref={(el) => {
          spot.current = el;
          if (!home) setFaceSpot(el);
        }}
        aria-hidden="true"
        data-testid="skin-text-spot"
        style={{
          float: 'right',
          clear: 'right',
          width: w,
          height: h,
          margin: `${TEXT_FIG_GAP}px 0 ${TEXT_FIG_GAP}px ${TEXT_FIG_GAP}px`,
          shapeOutside: `ellipse(calc(${w} / 2) calc(${h} / 2) at calc(100% - ${w} / 2) 50%)`,
          shapeMargin: TEXT_FIG_GAP,
          pointerEvents: 'none',
        }}
      >
        {home && (
          <SkinFrame
            worn={worn}
            slot="home"
            stage={drawn ? 'dock' : 'home'}
            snap={calm}
            bare
            box={{ width: '100%', height: '100%', overflow: 'hidden', ...(drawn ? null : FADE) }}
          />
        )}
      </span>
    </>
  );
}

/** the presence stage in hands-free, in place of the messages (owner 12-26 18:30): it stands on the page itself, without its ground, over
 *  the line that says what was heard or said. `covered`: the messages are back for a moment (an open search) */
export function SkinDock({ worn, covered }: { worn: Worn; covered: boolean }) {
  const snap = useSnapshot();
  if (!hasSlot(worn.manifest, 'presence')) return null;
  return (
    <SkinFrame
      worn={worn}
      slot="dock"
      snap={snap}
      bare
      covered={covered}
      box={{
        position: 'absolute',
        inset: `0 0 ${LINE_H}px`,
        overflow: 'hidden',
        visibility: covered ? 'hidden' : 'visible',
      }}
    />
  );
}

/** The `main` stage (spec §5), on MAIN's page. ONE frame for as long as the page wears the skin — a frame that moves in the
 *  document, or is made again, loads its pack again (~13 MB) — so hands-free on / off only changes where this one lies:
 *  `free` → the full page behind the UI: fixed, full width, 100lvh high (the keyboard never resizes it: `kbd` is in the
 *    snapshot, only the scrim deepens), a readable scrim below the subject. The caller gives the page `data-skin-main`.
 *  else → her head in the text, fading out into the page, over the spot <TextFigure> keeps free, cut off where the transcript is. It runs with the
 *    transcript's scrolling on the compositor (ScrollTimeline; a browser without it: the scroll event). No scrim.
 *  A pack that also has a `home` stage shows that one in the text; its main frame is made at the first hands-free and is
 *  hidden outside it. Taps pass through in both. */
export function SkinMainLayer({
  worn,
  free,
  covered = false,
  scroller,
}: {
  worn: Worn;
  free: boolean;
  covered?: boolean;
  scroller: React.RefObject<HTMLDivElement | null>;
}) {
  const snap = useSnapshot();
  const ready = useSlotReady('main');
  const spot = useFaceSpot();
  const home = hasSlot(worn.manifest, 'home');
  const mini = !free && !home;
  const clip = useRef<HTMLDivElement>(null);
  const run = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false); // scrolled out of the transcript: hidden, or the browser slows her and the fps rule drops her
  // Where the spot is, as custom properties on the clip box: written before the paint, with no render in between.
  useLayoutEffect(() => {
    const sc = scroller.current;
    const box = clip.current;
    const mv = run.current;
    const page = box?.offsetParent;
    if (!mini || !spot || !sc || !box || !mv || !page) return;
    const TL = (window as unknown as { ScrollTimeline?: new (o: object) => AnimationTimeline })
      .ScrollTimeline;
    const anim = TL
      ? mv.animate(null, {
          timeline: new TL({ source: sc, axis: 'block' }),
          fill: 'both',
        } as KeyframeAnimationOptions)
      : null;
    let max = -1;
    const byHand = () => {
      mv.style.transform = `translateY(${-sc.scrollTop}px)`;
    };
    const place = () => {
      const a = page.getBoundingClientRect();
      const c = sc.getBoundingClientRect();
      const b = spot.getBoundingClientRect();
      const set = (k: string, v: number) => box.style.setProperty(k, `${v}px`);
      set('--oz-clip-x', c.x - a.x);
      set('--oz-clip-y', c.y - a.y);
      set('--oz-clip-w', c.width);
      set('--oz-clip-h', c.height);
      set('--oz-face-x', b.x - c.x);
      set('--oz-face-y', b.y - c.y + sc.scrollTop);
      set('--oz-face-w', b.width);
      set('--oz-face-h', b.height);
      const m = sc.scrollHeight - sc.clientHeight;
      if (anim && m !== max)
        (anim.effect as KeyframeEffect).setKeyframes([
          { transform: 'translateY(0px)' },
          { transform: `translateY(${-m}px)` },
        ]);
      max = m;
      if (!anim) byHand();
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(page);
    ro.observe(sc);
    const offMoved = onFaceMoved(place);
    if (!anim) sc.addEventListener('scroll', byHand, { passive: true });
    const io = new IntersectionObserver(([e]) => setAway(!e.isIntersecting), { root: sc });
    io.observe(spot);
    return () => {
      ro.disconnect();
      io.disconnect();
      offMoved();
      sc.removeEventListener('scroll', byHand);
      anim?.cancel(); // a transform here would hold the full page's fixed frame
      mv.style.transform = '';
      setAway(false);
    };
  }, [spot, mini, scroller]);
  if (!hasSlot(worn.manifest, 'main')) return null;
  if (home && !free && !ready) return null;
  const hidden = covered || (mini ? !spot || away : !free);
  return (
    <>
      <div
        ref={clip}
        data-testid="skin-face-clip"
        style={
          mini
            ? {
                position: 'absolute',
                left: 'var(--oz-clip-x, 0px)',
                top: 'var(--oz-clip-y, 0px)',
                width: 'var(--oz-clip-w, 0px)',
                height: 'var(--oz-clip-h, 0px)',
                overflow: 'hidden',
                pointerEvents: 'none',
                zIndex: 0,
              }
            : undefined
        }
      >
        <div ref={run}>
          <SkinFrame
            worn={worn}
            slot="main"
            snap={snap}
            covered={hidden}
            crop={mini ? FACE_CROP : undefined}
            box={{
              ...(mini
                ? {
                    position: 'absolute',
                    left: 'var(--oz-face-x, 0px)',
                    top: 'var(--oz-face-y, 0px)',
                    width: 'var(--oz-face-w, 128px)',
                    height: 'var(--oz-face-h, 144px)',
                    overflow: 'hidden',
                    ...FADE,
                  }
                : {
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: '100lvh',
                    zIndex: -1,
                  }),
              // a sheet covers the page: a hidden frame stops rendering (contract §5, `main`)
              visibility: mainLayerVisibility(hidden),
            }}
          />
        </div>
      </div>
      {free && <MainScrim kbd={!!snap?.kbd} />}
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
  // the bar is on the list in every set (owner 12-26: "there is no footer to go from session list to main")
  if (!worn || !hasSlot(worn.manifest, 'home')) return null;
  return <BarFigure worn={worn} busy={busy} speaking={speaking} free={free} />;
}

function BarFigure({
  worn,
  busy,
  speaking,
  free,
}: {
  worn: Worn;
  busy: boolean;
  speaking: boolean;
  free: boolean;
}) {
  const soft = useUiSet() === 'soft';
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
      size={soft ? 46 : HOME_SIZE}
      style={{ position: 'absolute', right: soft ? 7 : 12, top: soft ? 7 : 14, zIndex: 3 }}
    />
  );
}
