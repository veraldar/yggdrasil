'use client';

/** Session signals → the skin's body state (lib/skin3d/feeds.ts), keeping the edge timestamps
 *  (a turn finishing, an error, a file in, a file out) and re-rendering when a hold runs out. */
import { useEffect, useRef, useState } from 'react';
import { nextChangeIn, skinStateOf } from '@/lib/skin3d/feeds';
import type { SkinState } from '@/lib/skin3d/types';

export function useSkinState(sig: {
  busy: boolean;
  processing?: boolean;
  error?: boolean;
  filesIn?: number;
  filesOut?: number;
}): SkinState {
  const stamps = useRef<{ doneAt?: number; errorAt?: number; inAt?: number; outAt?: number }>({});
  const prev = useRef(sig);
  const [, bump] = useState(0);

  useEffect(() => {
    const p = prev.current;
    const now = Date.now();
    const edge: { doneAt?: number; errorAt?: number; inAt?: number; outAt?: number } = {};
    if (p.busy && !sig.busy && !sig.error) edge.doneAt = now;
    if (!p.error && sig.error) edge.errorAt = now;
    if ((sig.filesIn ?? 0) > (p.filesIn ?? 0)) edge.inAt = now;
    if ((sig.filesOut ?? 0) > (p.filesOut ?? 0)) edge.outAt = now;
    prev.current = sig;
    if (Object.keys(edge).length) {
      Object.assign(stamps.current, edge);
      bump((n) => n + 1);
    }
  }, [sig.busy, sig.processing, sig.error, sig.filesIn, sig.filesOut]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = {
    busy: sig.busy,
    processing: sig.processing,
    error: sig.error,
    ...stamps.current,
    now: Date.now(),
  };
  const wait = nextChangeIn(s);
  useEffect(() => {
    if (wait == null) return;
    const t = setTimeout(() => bump((n) => n + 1), wait + 20);
    return () => clearTimeout(t);
  }, [wait]);
  return skinStateOf(s);
}
