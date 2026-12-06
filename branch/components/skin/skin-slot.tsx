'use client';

/** Where a skin shows. The still picture first (the pack's ≤ 60 KB poster, from a manifest cached in
 *  localStorage, so it paints without a round trip), then the 3D fades in over it (components/skin/
 *  skin3d.tsx, a lazy chunk); on any 3D failure the pack's 2D loop for the state. No pack installed
 *  (or none known yet): renders NOTHING — the app looks exactly as it does without skins. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  type PackManifest,
  type SkinParts,
  fallbackFor,
  fetchSkin,
  packUrl,
  posterFor,
  readCachedSkin,
} from '@/lib/skin3d/pack';
import type { Chain, SkinState } from '@/lib/skin3d/types';
import type { Skin3DStatus } from './skin3d';
import type { SkinHost } from './skin-host';

const Skin3D = dynamic(() => import('./skin3d'), { ssr: false, loading: () => null });

export type SkinSlotStatus = 'none' | 'poster' | Skin3DStatus;

export function SkinSlot({
  host,
  state,
  chain = null,
  chainKey = 0,
  clock = null,
  parts: partsOverride,
  className,
  onStatus,
}: {
  /** the app's services (components/skin/skin-host.ts): passed in, never imported here */
  host: SkinHost;
  state: SkinState;
  chain?: Chain | null;
  chainKey?: number;
  clock?: number | null;
  /** the parts to wear now (the composer's pick); otherwise the root's setting */
  parts?: SkinParts | null;
  className?: string;
  onStatus?: (s: SkinSlotStatus, detail?: string) => void;
}) {
  const [skin, setSkin] = useState<{ pack: PackManifest; hash: string } | null>(null);
  const [picked, setPicked] = useState<SkinParts>({});
  const [mode, setMode] = useState<'poster' | 'loading' | 'live' | 'fallback'>('poster');
  const timing = useRef({ mountedAt: 0, posterMs: null as number | null });
  const report = useRef(onStatus);
  // the pack the slot wears right now (null: none), set as soon as that is known — a 3D child's late
  // report (its first frame landing before React drops it) must not undo a 'none'
  const wearing = useRef<string | null>(null);
  useEffect(() => {
    report.current = onStatus;
  });

  useLayoutEffect(() => {
    timing.current = { mountedAt: performance.now(), posterMs: null };
    const cached = readCachedSkin();
    if (cached) {
      wearing.current = cached.pointer.pack;
      setSkin({ pack: cached.pack, hash: cached.pointer.pack });
      setPicked(cached.parts ?? {});
    }
    const ac = new AbortController();
    // the cached skin shows meanwhile; a failed lookup is asked again (3 s, 6 s, 9 s) so a passing
    // error does not keep a skin the root has changed or taken off until the next visit
    let tries = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const retry = () => {
      if (cached && tries < 3 && !ac.signal.aborted) again = setTimeout(lookup, 3000 * ++tries);
    };
    const lookup = () =>
      fetchSkin(ac.signal)
        .then((r) => {
          if (r.pack && r.pointer) {
            const hash = r.pointer.pack;
            wearing.current = hash;
            setSkin((s) => (s?.hash === hash ? s : { pack: r.pack!, hash }));
            setPicked(r.parts ?? {});
          } else if (!r.error) {
            wearing.current = null;
            setSkin(null);
            report.current?.('none');
          } else {
            if (!cached) report.current?.('none', r.error);
            retry();
          }
        })
        .catch(() => {
          if (!cached) report.current?.('none', 'offline');
          retry();
        });
    void lookup();
    return () => {
      ac.abort();
      clearTimeout(again);
    };
  }, []);

  // a new pack starts over: its poster first, then its 3D (a fallback was the old pack's)
  const hash = skin?.hash;
  useEffect(() => {
    setMode('poster');
  }, [hash]);

  if (!skin) return null;
  const poster = posterFor(skin.pack, state);
  const loop = mode === 'fallback' ? fallbackFor(skin.pack, state) : null;
  return (
    <div
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className ?? ''}`}
      data-testid="skin-slot"
      data-skin={mode}
      aria-hidden
    >
      {poster && (
        // eslint-disable-next-line @next/next/no-img-element -- an immutable blob URL, sized by CSS; next/image adds nothing here
        <img
          src={packUrl(poster)}
          alt=""
          decoding="async"
          fetchPriority="high"
          data-testid="skin-poster"
          className="absolute inset-0 h-full w-full object-contain transition-opacity duration-300"
          style={{ opacity: mode === 'live' ? 0 : 1 }}
          onLoad={() => {
            if (timing.current.posterMs == null) {
              timing.current.posterMs = Math.round(performance.now() - timing.current.mountedAt);
              report.current?.('poster', `${timing.current.posterMs}`);
            }
          }}
        />
      )}
      {loop && (
        // eslint-disable-next-line @next/next/no-img-element -- an animated WebP loop from the pack
        <img
          src={packUrl(loop)}
          alt=""
          decoding="async"
          data-testid="skin-fallback"
          className="absolute inset-0 h-full w-full object-contain"
        />
      )}
      {mode !== 'fallback' && (
        <Skin3D
          host={host}
          pack={skin.pack}
          packHash={skin.hash}
          state={state}
          chain={chain}
          chainKey={chainKey}
          clock={clock}
          parts={partsOverride ?? picked}
          timing={timing.current}
          onStatus={(s, d) => {
            if (wearing.current !== skin.hash) return; // a pack the slot no longer wears
            setMode(s);
            report.current?.(s, d);
          }}
        />
      )}
    </div>
  );
}
