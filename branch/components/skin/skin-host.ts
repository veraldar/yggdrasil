/** What the lazy skin chunks need from the app, handed to them as a prop: they must not import the
 *  app's own modules (speech, diag, the mood queue), or webpack splits those out of the chunks every
 *  route already loads into new shared chunks — the skin would cost other routes bytes. */
import { diagEvent } from '@/lib/diag';
import type { Tick } from '@/lib/skin/mood-queue';
import { onSkinTick, setSkinMounted } from '@/lib/speech';

export type SkinHost = {
  onTick: (fn: (t: Tick) => void) => () => void;
  setSkinMounted: (on: boolean) => void;
  diag: (msg: string) => void;
};

export const skinHost: SkinHost = {
  onTick: onSkinTick,
  setSkinMounted,
  diag: (msg) => diagEvent('skin3d', msg),
};
