'use client';

/** The live 3D skin (lazy chunk: three + three-vrm + the player). Only components/skin/skin-slot.tsx
 *  imports it, through next/dynamic with ssr:false, so no route's first load grows.
 *  Face = the mood queue's ticks (or a chain's clock) through the drawn face cells, body = the
 *  session state routed through the pack's clips (no mouth: talking is the 2D films' job). Any failure → onStatus('fallback') and the slot
 *  shows the 2D loops; a skin never breaks the voice (it only reads the mood queue). */
import { useEffect, useRef } from 'react';
import type { AnimationClip } from 'three';
import type { Emo } from '@/lib/mood-tags';
import type { FaceFilmsBundle } from '@/lib/skin3d/faces';
import {
  type PackFaceFilms,
  type PackManifest,
  type SkinParts,
  faceWeights,
  packUrl,
  resolveParts,
  tagTable,
} from '@/lib/skin3d/pack';
import { VantaPlayer } from '@/lib/skin3d/player';
import { type ClipLib, type Route, clipLib, route } from '@/lib/skin3d/router';
import { type FaceWeights, type Timeline, frameAt, oneHot, timeline } from '@/lib/skin3d/scheduler';
import { type Chain, ONCE_STATES, type SkinState } from '@/lib/skin3d/types';
import type { ViewsBundle } from '@/lib/skin3d/views';
import type { Tick } from '@/lib/skin/mood-queue';
import type { SkinHost } from './skin-host';

/** face-film strips kept on the GPU at once (each ~7–8 MB at half resolution) */
const FILMS_KEPT = 3;

export type Skin3DStatus = 'loading' | 'live' | 'fallback';
export type Skin3DProps = {
  /** the app's speech loop, mood queue and diagnostics (components/skin/skin-host.ts) */
  host: SkinHost;
  pack: PackManifest;
  /** sha256 of the pack manifest (the diag line names it) */
  packHash: string;
  state: SkinState;
  /** scripted mode: plays this chain instead of the live feeds */
  chain?: Chain | null;
  /** a new key restarts the chain clock */
  chainKey?: number;
  /** a fixed chain time in seconds (tests, the twin rig): no wall clock */
  clock?: number | null;
  timing?: { mountedAt: number; posterMs: number | null };
  /** the user's pick of parts (head / hair / face ids); unset slots take the pack's defaults */
  parts?: SkinParts | null;
  onStatus?: (s: Skin3DStatus, detail?: string) => void;
};

const DIAG_EVERY_MS = 5 * 60_000;
const DIAG_AFTER_MS = 30_000;
const FPS_FLOOR = 15;

export default function Skin3D(props: Skin3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const { pack, packHash } = props;
  const applyPartsRef = useRef<(() => void) | null>(null);
  const partsKey = JSON.stringify(props.parts ?? {});
  useEffect(() => {
    applyPartsRef.current?.();
  }, [partsKey]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const status = (s: Skin3DStatus, d?: string) => latest.current.onStatus?.(s, d);
    let disposed = false;
    let fell = false;
    let shown = false;
    let firstFrameMs: number | null = null;
    let lastDiag = -Infinity; // performance.now() starts at the page load: 0 would mute the first 5 minutes
    let lowFps = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const ac = new AbortController();
    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-testid', 'skin3d-canvas');
    canvas.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity .25s ease';
    el.appendChild(canvas);

    let player: VantaPlayer | null = null;
    let offTick: (() => void) | null = null;
    let mounted = false;
    const ro = new ResizeObserver(() => resize());
    const io = new IntersectionObserver((es) => {
      const vis = es.some((e) => e.isIntersecting);
      if (!player?.vrm) return;
      if (vis && !player.running) player.start();
      else if (!vis && player.running) player.stop();
    });

    let partsLine = '';
    let applyPartsLive: (() => void) | null = null;
    // a pick that changes while the model is still loading must not be lost: noted, applied after the load
    let partsChangedEarly = false;
    applyPartsRef.current = () => {
      if (applyPartsLive) applyPartsLive();
      else partsChangedEarly = true;
    };
    const diag = (why: string, reason?: string) => {
      const s = player?.stats();
      const t = latest.current.timing;
      const parts = [
        `${why}`,
        `load_ms=${firstFrameMs ?? 'none'}`,
        `first_paint_ms=${t?.posterMs ?? 'none'}`,
        s ? `fps_med=${s.fps_med} fps_p5=${s.fps_p5} frames=${s.frames}` : '',
        s
          ? `gpu="${s.gpu.replace(/"/g, "'")}" tex_mb=${s.tex_mb}${s.views_mb != null ? ` views_mb=${s.views_mb}` : ''}${s.films_mb != null ? ` films_mb=${s.films_mb}` : ''} tris=${s.triangles} calls=${s.draw_calls}`
          : '',
        `dpr=${typeof devicePixelRatio === 'number' ? Math.min(devicePixelRatio, 2) : 1}`,
        `pack=${packHash.slice(0, 8)} model_kb=${pack.model.bytes >> 10}`,
        partsLine ? `parts=${partsLine}` : '',
        reason ? `reason=${reason}` : '',
      ];
      latest.current.host.diag(parts.filter(Boolean).join(' '));
      lastDiag = performance.now();
    };
    const diagMaybe = (why: string) => {
      if (shown && !fell && performance.now() - lastDiag > DIAG_EVERY_MS) diag(why);
    };
    const onHide = () => {
      if (document.hidden) diagMaybe('hidden');
    };

    const teardown = () => {
      for (const t of timers) {
        clearTimeout(t);
        clearInterval(t);
      }
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onHide);
      offTick?.();
      offTick = null;
      if (mounted) latest.current.host.setSkinMounted(false);
      mounted = false;
      ac.abort();
      try {
        player?.dispose();
      } catch {
        /* already gone */
      }
      player = null;
      canvas.remove();
    };
    const fail = (reason: string) => {
      if (fell || disposed) return;
      fell = true;
      diag('fallback', reason.replace(/\s+/g, '_').slice(0, 120));
      status('fallback', reason);
      teardown();
    };

    function resize() {
      if (!player?.vrm) return;
      const r = el!.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      player.setSize(Math.round(r.width), Math.round(r.height));
      player.frameFullBody({ fov: pack.view?.fov, margin: pack.view?.margin });
    }

    try {
      player = new VantaPlayer({ canvas, antialias: true, alpha: true });
    } catch (e) {
      fail(`webgl: ${String((e as Error)?.message || e)}`);
      return () => teardown();
    }
    if (!player.renderer.capabilities.isWebGL2) {
      fail('no webgl2');
      return () => teardown();
    }
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      fail('webgl context lost');
    });
    status('loading');
    let tick: Tick | null = null;
    offTick = latest.current.host.onTick((t) => {
      tick = t;
    });
    latest.current.host.setSkinMounted(true);
    mounted = true;
    document.addEventListener('visibilitychange', onHide);

    // the body: clips by name, the route the body is on, the clip playing
    const clips = new Map<string, AnimationClip>();
    let lib: ClipLib | null = null;
    let body: SkinState = 'idle';
    let bodyRoute: Route | null = null;
    let routeAt = 0;
    let playing: string | null = null;
    let tl: Timeline | null = null;
    let tlKey: unknown = undefined;
    let chainT0 = 0;

    const play = (clip: string | undefined, loop: boolean, from = 0) => {
      if (!player || !clip || clip === playing) return;
      const c = clips.get(clip);
      if (!c) return;
      player.playClip(c, { loop, fade: 0.2, from });
      playing = clip;
    };
    // `from`: where the state's loop starts (a reversed transfer ends on its last movie key; a chain
    // keeps its loops on the timeline's phase)
    const drive = (
      target: SkinState,
      segs: { clip: string; at: number }[] | null,
      settled: boolean,
      from = 0
    ) => {
      if (!lib) return;
      if (segs && segs.length) play(segs[segs.length - 1].clip, false);
      else if (settled) play(lib.loop[target], !ONCE_STATES.has(target), from);
    };
    // where the body's loop is now (the router waits for a transfer's join key from there)
    const phaseOf = (state: SkinState) => {
      const t = player?.clipTime();
      return lib && t && playing && playing === lib.loop[state] ? t.time : null;
    };
    // the accents: each emotion's additive layer, weighing the emotion
    const accents = (w: Partial<Record<Emo, number>>) => {
      if (!lib || !player) return;
      for (const [emo, name] of Object.entries(lib.accent)) {
        const c = clips.get(name);
        if (c) player.setAccent(c, w[emo as Emo] ?? 0);
      }
    };

    (async () => {
      const p = player!;
      await p.load(packUrl(pack.model), { signal: ac.signal });
      if (disposed || fell) return;
      let known = new Set(p.describe().expressions);
      // the tag table for the face that is on (the pack's own, else derived from the face's names)
      let live = { ...pack, expressions: tagTable(pack, (n) => known.has(n)) };
      const refreshKnown = () => {
        known = new Set([...p.describe().expressions, ...(p.faces?.faces ?? [])]);
        live = { ...pack, expressions: tagTable(pack, (n) => known.has(n)) };
      };
      // the face films (bundle now; each strip when its face first shows, the atlas cell until then)
      const filmUrls = new Map<string, string>();
      const filmLoading = new Set<string>();
      const filmShown = new Map<string, number>();
      const setFace = async (ff: PackFaceFilms | null, on: 'plate' | 'rig' = 'plate') => {
        filmUrls.clear();
        if (!p.faces) return;
        if (!ff) {
          p.faces.setFilms(null);
        } else {
          try {
            const bundle = (await (
              await fetch(packUrl(ff.bundle), { signal: ac.signal })
            ).json()) as FaceFilmsBundle;
            if (disposed || fell) return;
            p.faces.setFilms(bundle, { on });
            for (const [f, file] of Object.entries(ff.strips)) filmUrls.set(f, packUrl(file));
          } catch (e) {
            if (disposed || fell) return;
            diag('films', String((e as Error)?.message || e).slice(0, 80));
          }
        }
        refreshKnown();
      };
      // the parts (plan rev 2 §7): the user's pick or the pack's defaults; a change swaps only that slot
      const wearing: {
        head?: string | null;
        hair?: string | null;
        face?: string | null;
        films?: string | null;
      } = {};
      const applyParts = async () => {
        const r = resolveParts(pack, latest.current.parts);
        const want = { head: r.head.file, hair: r.hair.file, face: r.face.rig };
        for (const slot of ['head', 'hair', 'face'] as const) {
          const file = want[slot];
          const key = file?.hash ?? null;
          if (key === wearing[slot]) continue;
          try {
            await p.setPart(slot, file ? packUrl(file) : null, ac.signal);
            wearing[slot] = key;
          } catch (e) {
            if (disposed || fell) return;
            diag('parts', `${slot} ${String((e as Error)?.message || e).slice(0, 70)}`);
          }
          if (disposed || fell) return;
        }
        // the films: a rig's extras (on the rig) or the plate's (on the head's plate)
        const fkey = r.face.file ? `${r.face.on}:${r.face.file.bundle.hash}` : null;
        if (fkey !== wearing.films) {
          await setFace(r.face.file, r.face.on);
          wearing.films = fkey;
        }
        refreshKnown(); // a rigged face brings its own expression names
        partsLine = `head:${r.head.id ?? '-'},hair:${r.hair.id ?? '-'},face:${r.face.id ?? '-'}`;
        // what the slot wears, once it does (tests and film rigs wait on this, not on a timer); a slot
        // whose swap failed reads `?`
        const worn = (slot: 'head' | 'hair' | 'face') =>
          wearing[slot] === (want[slot]?.hash ?? null) ? (r[slot].id ?? '-') : '?';
        canvas.dataset.parts = `head:${worn('head')},hair:${worn('hair')},face:${worn('face')}`;
      };
      await applyParts();
      if (disposed || fell) return;
      let partsQueue: Promise<void> = Promise.resolve();
      applyPartsLive = () => {
        partsQueue = partsQueue.then(async () => {
          await applyParts();
          if (disposed || fell) return;
          // a swap puts the body at rest: pose, look and the playing clip again
          p.setPose(pack.view?.pose ?? 'apose');
          p.setLook(pack.view?.look ?? null);
          p.settleSprings();
          playing = null;
          resize(); // fit the new look, as a reload would
        });
      };
      // the pick changed during the first load (the page's own lookup answering meanwhile): wear it now
      if (partsChangedEarly) applyPartsLive();
      const loadFilms = () => {
        const faces = p.faces;
        if (!faces || !filmUrls.size) return;
        const now = performance.now();
        for (const f of faces.showing()) filmShown.set(f, now);
        for (const f of faces.wanted()) {
          const url = filmUrls.get(f);
          if (!url || filmLoading.has(f)) continue;
          filmLoading.add(f);
          fetch(url, { signal: ac.signal })
            .then((r) => r.blob())
            .then((b) =>
              createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
            )
            .then((bmp) => {
              if (disposed || fell) return;
              faces.addFilm(f, bmp);
              // at most FILMS_KEPT strips on the GPU: the least recently shown goes
              const showing = new Set(faces.showing());
              const loaded = faces.loaded().filter((x) => !showing.has(x));
              loaded.sort((x, y) => (filmShown.get(x) ?? 0) - (filmShown.get(y) ?? 0));
              while (faces.loaded().length > FILMS_KEPT && loaded.length)
                faces.removeFilm(loaded.shift()!);
              // the strips on the GPU now (tests wait on this, not on a timer)
              canvas.dataset.films = faces.loaded().join(',');
            })
            .catch((e) => {
              if (!disposed)
                diag('films', `${f} ${String((e as Error)?.message || e).slice(0, 60)}`);
            })
            .finally(() => filmLoading.delete(f));
        }
      };
      if (pack.views) {
        // the drawn views on the head and hair; without them the model's own textures show
        try {
          const [bundle, atlas] = await Promise.all([
            fetch(packUrl(pack.views.bundle), { signal: ac.signal }).then((r) => r.json()),
            fetch(packUrl(pack.views.atlas), { signal: ac.signal })
              .then((r) => r.blob())
              .then((b) =>
                createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
              ),
          ]);
          if (disposed || fell) return;
          p.setViews(bundle as ViewsBundle, atlas);
        } catch (e) {
          if (disposed || fell) return;
          diag('views', String((e as Error)?.message || e).slice(0, 80));
        }
      }
      p.setPose(pack.view?.pose ?? 'apose');
      p.setLook(pack.view?.look ?? null);
      p.settleSprings();
      if (pack.clips) {
        try {
          const res = await fetch(packUrl(pack.clips), { signal: ac.signal });
          const j = (await res.json()) as {
            clips?: Record<string, Parameters<VantaPlayer['bindClipJSON']>[0]>;
          };
          const dur: Record<string, number> = { ...(pack.clips.durations ?? {}) };
          for (const [name, cj] of Object.entries(j.clips ?? {})) {
            const c = p.bindClipJSON(cj);
            clips.set(name, c);
            dur[name] ??= c.duration;
          }
          lib = clipLib(pack.clips.names, dur, {
            keys: pack.clips.keys,
            joins: pack.clips.joins,
            leads: pack.clips.leads,
          });
        } catch (e) {
          diag('clips', String((e as Error)?.message || e).slice(0, 80));
        }
      }
      if (disposed || fell) return;
      resize();
      ro.observe(el);
      io.observe(el);
      p.beforeFrame = () => {
        const P = latest.current;
        let face: Partial<Record<Emo, number>>;
        let faces: FaceWeights = {};
        if (P.chain && P.chain.steps.length) {
          const key = `${P.chainKey ?? 0}`;
          if (!tl || tlKey !== key || tl.chain !== P.chain) {
            tl = timeline(P.chain, lib);
            tlKey = key;
            chainT0 = performance.now();
          }
          const fr = frameAt(tl, P.clock ?? (performance.now() - chainT0) / 1000);
          face = fr.weights;
          faces = fr.faces;
          drive(fr.state, fr.segments, fr.arrived, fr.loopTime ?? 0);
          p.markActive();
        } else {
          tl = null;
          face = tick?.weights ?? oneHot('calm');
          if (P.state !== body) {
            bodyRoute = route(body, P.state, lib, { phase: phaseOf(body) });
            routeAt = performance.now();
            body = P.state;
            p.markActive();
          }
          const local = (performance.now() - routeAt) / 1000;
          const segs = bodyRoute
            ? bodyRoute.segments.filter((s) => local >= s.at && local < s.at + s.dur)
            : [];
          drive(body, segs, !bodyRoute || local >= bodyRoute.settle, bodyRoute?.loopFrom ?? 0);
        }
        // faces only: talking stays the 2D films' job (owner, 12-05), so no mouth morph is driven
        p.setExpressions(faceWeights(live, face, (n) => known.has(n), faces));
        accents(face);
        loadFilms();
      };
      p.onFrame = () => {
        if (shown) return;
        shown = true;
        canvas.style.opacity = '1';
        const t0 = latest.current.timing?.mountedAt;
        firstFrameMs = t0 ? Math.round(performance.now() - t0) : null;
        status('live');
        timers.push(setTimeout(() => diagMaybe('live'), DIAG_AFTER_MS));
        // e2e only (not a setting): tests on a software renderer (SwiftShader: a real pack runs at ~2 fps
        // there) hold the fps watchdog off
        const watchdog = (() => {
          try {
            return localStorage.getItem('skin3d.e2e.noWatchdog') !== '1';
          } catch {
            return true;
          }
        })();
        timers.push(
          setInterval(() => {
            const s = player?.stats();
            if (!watchdog || !s || document.hidden || s.frames < 60 || s.fps_p5 == null) return;
            lowFps = s.fps_p5 < FPS_FLOOR ? lowFps + 1 : 0;
            if (lowFps >= 2) fail(`slow fps_p5=${s.fps_p5}`);
          }, 5000)
        );
      };
      p.start();
    })().catch((e) => {
      if (!disposed) fail(`load: ${String((e as Error)?.message || e)}`);
    });

    return () => {
      disposed = true;
      diagMaybe('unmount');
      teardown();
    };
  }, [pack, packHash]);

  return <div ref={host} className="absolute inset-0" data-testid="skin3d" />;
}
