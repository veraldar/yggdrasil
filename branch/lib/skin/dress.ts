/** One page, not two (R1230-2, owner 12-29 08:28). A skinned page is dressed in pieces: the theme, the skin's words, the root's name
 *  and the figure each come with an answer of their own. Until all of them are in, a loading screen in the root's colours stands over
 *  the page (`data-skin-wait` on <html>, styles/brand.css § one page); then it goes, once. It never comes back on the same page: a poll,
 *  a skin picked on the settings page or a stage that restarts is not an opening. And it never stays: after DRESS_MAX_MS the page
 *  is shown as it is.
 *
 *  The provider (components/skin/skin-provider.tsx) says what it knows; whatever else belongs to the first look holds the screen
 *  with `useDressHold` (the figure's stage, a MAIN page's name). No skin worn: nothing here ever shows. */
import { useLayoutEffect, useSyncExternalStore } from 'react';

export const DRESS_MAX_MS = 8_000;

/** wait: a skin is worn (or was, last time) and something of it is missing · unknown: nobody can say yet, the page stays as it is ·
 *  ready: dressed, or nothing to wear */
export type Dress = 'wait' | 'unknown' | 'ready';
export type VeilIo = {
  show: () => void;
  hide: (late: boolean) => void;
  /** after the next painted frame; returns its cancel. What a commit brings in (the figure of a name that just came) can still hold */
  settle: (f: () => void) => () => void;
  timer: (f: () => void, ms: number) => () => void;
};

/** the loading screen's one decision; `up` = the pre-paint script has already put it there */
export function dressVeil(io: VeilIo, up = false, maxMs = DRESS_MAX_MS) {
  let page: string | null = null;
  let done = false;
  let cap: (() => void) | null = null;
  let closing: (() => void) | null = null;
  const stop = () => {
    cap?.();
    closing?.();
    cap = closing = null;
  };
  const finish = (late: boolean) => {
    stop();
    done = true;
    if (up) {
      up = false;
      io.hide(late);
    }
  };
  return {
    set(nextPage: string, dress: Dress) {
      if (nextPage !== page) {
        stop();
        page = nextPage;
        done = false;
      }
      if (done) return;
      if (dress !== 'ready') {
        closing?.();
        closing = null;
      }
      if (dress === 'wait' && !up) {
        up = true;
        io.show();
      }
      if (up) cap ??= io.timer(() => finish(true), maxMs);
      if (dress === 'ready') closing ??= io.settle(() => finish(false));
    },
    stop,
  };
}

const holds = new Set<object>();
const subs = new Set<() => void>();
const tell = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** a part of the page that is not there yet keeps the loading screen up; it never puts one up on a page that wears no skin */
export function useDressHold(on: boolean): void {
  useLayoutEffect(() => {
    if (!on) return;
    const k = {};
    holds.add(k);
    tell();
    return () => {
      holds.delete(k);
      tell();
    };
  }, [on]);
}

export const useDressHeld = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => holds.size > 0,
    () => false
  );
