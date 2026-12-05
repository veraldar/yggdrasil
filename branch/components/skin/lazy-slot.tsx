'use client';

/** The skin slot, loaded on first use: a plain import() (no next/dynamic, whose loader would grow the
 *  page's own chunk). Nothing renders until it arrives — and nothing at all without a skin pack. */
import { useEffect, useState } from 'react';
import type { ComponentProps } from 'react';
import type { SkinSlot as Slot } from './skin-slot';

export function LazySkinSlot(props: ComponentProps<typeof Slot>) {
  const [C, setC] = useState<typeof Slot | null>(null);
  useEffect(() => {
    let live = true;
    import('./skin-slot').then((m) => live && setC(() => m.SkinSlot)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return C ? <C {...props} /> : null;
}
