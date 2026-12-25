'use client';

import { useEffect, useRef } from 'react';
import { registerOverlay } from '@/lib/overlay-history';

/** while `open`, the overlay owns one history entry: the phone's back calls `close` (lib/overlay-history.ts) */
export function useOverlayEntry(open: boolean, close: () => void) {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!open) return;
    return registerOverlay(() => ref.current());
  }, [open]);
}
