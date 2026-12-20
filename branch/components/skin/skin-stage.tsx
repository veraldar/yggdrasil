'use client';

/** The skin slots (spec §4, §5): the presence above MAIN's chat and the hands-free dock.
 *
 *  <SkinFeed> (one per page, renders nothing) turns the page's signals into the ygg-skin/1 snapshot
 *  (lib/skin/snapshot.ts) and publishes it; <SkinStage> shows the worn pack's stage in a frame the app does
 *  not trust and keeps it fed:
 *    drawn → <iframe sandbox="allow-same-origin">, no script (CSP from app/api/skin/[sha]/[...path]); the app
 *            writes the §4.1 attributes on its <html>, --v/--m every frame, and §4.4 text.
 *    live  → <iframe sandbox="allow-scripts">, the sealed frame; fed by postMessage: §4.2 messages only, never
 *            text. It says {kind:'ready'} when it draws.
 *  Not loaded in 15 s, not drawn 3 s after load, or any error → no stage at all (today's look).
 *  pointer-events:none: taps stay the app's. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { diagEvent } from '@/lib/diag';
import { type RootCaps } from '@/lib/skin/choice';
import { type Slot, publishSnapshot, setSlotReady, useSnapshot } from '@/lib/skin/feed';
import { micLevel } from '@/lib/skin/levels';
import { runSignals, subscribeRunSignals } from '@/lib/skin/run-lines';
import {
  ALL_CAPS,
  type Caps,
  DRAWN_ATTR_KEYS,
  type Signals,
  type Snapshot,
  type Stamps,
  buildSnapshot,
  drawnAttrs,
  liveHello,
  liveLevels,
  liveMessage,
  nextChangeIn,
  nextStamps,
  snapKey,
} from '@/lib/skin/snapshot';
import { getCaption, mouthLevel } from '@/lib/speech';
import { type Worn } from './skin-provider';

/** the stage must draw within 3 s of its bytes being in (the frame's load event); the bytes themselves get
 *  15 s (a live stage is ~13 MB on the first visit, then cached) — spec §4.5 */
const READY_MS = 3000;
const FETCH_MS = 15000;
export const STAGE_H = 172; // the presence, at 360 px width (spec §5)
export const DOCK_H = 96; // the hands-free dock (spec §5)

type TreeLite = {
  agent?: string;
  busy?: boolean;
  archived?: boolean;
  card?: { needs?: string; status?: string; deferred?: unknown } | null;
};

/** what the page passes: the voice and its own busy/error/attachments; the rest the feed reads itself */
export type PageSignals = Pick<Signals, 'busy' | 'error' | 'filesIn' | 'voice'> & {
  title?: string;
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
  const subs = run.treeLive
    ? run.subs
    : brainSays
      ? (start?.subs ?? 0)
      : caps.delegating
        ? tree.subs
        : 0;
  const needs = run.treeLive ? run.needs : brainSays ? (start?.needs ?? 0) : tree.needs;
  const sig: Signals = {
    ...page,
    filesIn: page.filesIn + run.filesIn,
    subs,
    needs,
    filesOut: pollArts ? Math.max(0, arts) : run.filesOut,
    mood,
  };
  const prev = useRef<Signals | null>(null);
  const stamps = useRef<Stamps>({});
  const since = useRef({ key: '', at: Date.now() });
  const [, bump] = useState(0);
  const now = Date.now();
  // the first artifact count is a baseline, never a "file out"
  if (!pollArts || arts >= 0) {
    stamps.current = nextStamps(prev.current, sig, stamps.current, now);
    prev.current = sig;
  }
  const text = { title: page.title, asks: needs > 0 ? tree.asks : [] };
  const snap = buildSnapshot(sig, stamps.current, now, since.current.at, {
    look: worn.look,
    caps,
    text,
  });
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

/** one per page: builds the snapshot and publishes it for the slots (renders nothing) */
export function SkinFeed({ worn, page }: { worn: Worn; page: PageSignals }) {
  const snap = useSkinSnapshot(page, worn);
  useEffect(() => {
    publishSnapshot(snap);
  });
  useEffect(() => () => publishSnapshot(null), []);
  return null;
}

/** write the §4.1 attributes (and the counts) on a drawn stage's <html>; attributes the snapshot no longer
 *  has (emo/stance after speech) are removed; `data-kind` is the skin's own and never touched */
function writeDrawn(html: HTMLElement, snap: Snapshot) {
  const w = drawnAttrs(snap);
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

export function SkinStage({ worn, slot }: { worn: Worn; slot: Slot }) {
  const snap = useSnapshot();
  const kind = worn.manifest.kind;
  const file = worn.manifest.slots.presence; // the dock shows the same file in a smaller frame (spec §5)
  const src = `/api/skin/${worn.sha}/${file}`;
  const text = kind === 'drawn' && !!worn.manifest.channels?.includes('text');
  const frame = useRef<HTMLIFrameElement>(null);
  const [st, setSt] = useState<'loading' | 'ready' | 'failed'>('loading');
  const stRef = useRef(st);
  stRef.current = st;
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const t0 = useRef(0);
  const name = worn.manifest.name || worn.id;

  const fail = (why: string) => {
    if (stRef.current === 'failed') return;
    diagEvent('skin', `${worn.id} ${slot} stage off: ${why}`);
    setSt('failed');
  };
  const ready = () => {
    if (stRef.current !== 'loading') return;
    diagEvent(
      'skin',
      `${worn.id} ${slot} stage ready in ${Math.round(performance.now() - t0.current)} ms`
    );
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
    arm(FETCH_MS, `not loaded in ${FETCH_MS} ms`);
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
      arm(READY_MS, `not ready ${READY_MS} ms after load`);
      f.contentWindow?.postMessage(liveHello(), '*');
      return;
    }
    try {
      const html = f.contentDocument?.documentElement;
      if (!html || html.dataset.kind !== 'drawn') return fail('not a drawn stage');
      if (snapRef.current) writeDrawn(html, snapRef.current);
      ready();
    } catch (e) {
      fail(`frame unreadable: ${String(e)}`);
    }
  };

  // the snapshot: drawn → attributes (+ text) on its <html>; live → one message per change, never text
  const key = snap ? snapKey(snap) : '';
  const textKey = snap ? JSON.stringify(snap.text ?? {}) : '';
  useEffect(() => {
    if (st !== 'ready' || !snapRef.current) return;
    const f = frame.current;
    if (!f) return;
    try {
      if (kind === 'drawn') {
        const doc = f.contentDocument;
        if (doc?.documentElement) writeDrawn(doc.documentElement, snapRef.current);
        if (doc && text) writeText(doc, snapRef.current, '');
      } else {
        f.contentWindow?.postMessage(liveMessage(snapRef.current), '*');
      }
    } catch (e) {
      fail(`write: ${String(e)}`);
    }
  }, [key, textKey, st, kind, text]); // eslint-disable-line react-hooks/exhaustive-deps

  // levels, read each frame: drawn → CSS variables; live → a small message when they move
  useEffect(() => {
    if (st !== 'ready') return;
    let raf = 0;
    let lv = -1;
    let lm = -1;
    let cap = '';
    let quietSent = false;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const f = frame.current;
      if (!f) return;
      const v = Math.round(mouthLevel() * 100) / 100;
      const m = Math.round(micLevel() * 100) / 100;
      try {
        if (text && snapRef.current) {
          const c = getCaption();
          const line = c ? c.text.slice(c.sentence.start, c.sentence.end).trim() : '';
          if (line !== cap && f.contentDocument) {
            cap = line;
            writeText(f.contentDocument, snapRef.current, line);
          }
        }
        if (v === lv && m === lm) return;
        lv = v;
        lm = m;
        if (kind === 'drawn') {
          const s = f.contentDocument?.documentElement.style;
          s?.setProperty('--v', String(v));
          s?.setProperty('--m', String(m));
        } else {
          const quiet = v === 0 && m === 0;
          if (quiet && quietSent) return;
          quietSent = quiet;
          f.contentWindow?.postMessage(liveLevels(v, m), '*');
        }
      } catch {
        /* a skin never breaks the page */
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st, kind, text]);

  if (st === 'failed') return null;
  return (
    <div
      className="oz-skin-stage"
      data-testid={slot === 'dock' ? 'skin-dock' : 'skin-stage'}
      data-skin={worn.id}
      data-look={worn.look}
      data-slot={slot}
      data-state={st}
      data-pose={snap?.state.pose ?? 'idle'}
      aria-hidden="true"
      style={{
        pointerEvents: 'none',
        height: slot === 'dock' ? DOCK_H : STAGE_H,
        margin: slot === 'dock' ? 0 : '4px 0 6px',
        borderRadius: 18,
        overflow: 'hidden',
        flex: 'none',
        opacity: st === 'ready' ? 1 : 0,
        transition: 'opacity .25s',
        ...(slot === 'dock' ? { position: 'absolute', inset: 0, height: '100%', margin: 0 } : {}),
      }}
    >
      <iframe
        ref={frame}
        title={`${name} skin`}
        src={src}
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
    </div>
  );
}
