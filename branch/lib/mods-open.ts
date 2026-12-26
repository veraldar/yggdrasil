'use client';

/** The one app page that is open (APPS-BUILD: one at a time). The header's key opens it; the page's header draws it; while
 *  an app that reads a site is open, nothing else on the page runs a script (a live skin shows its picture, spec §11.3). */
import { useSyncExternalStore } from 'react';

export type OpenApp = { root: string; id: string; site: boolean } | null;
let open: OpenApp = null;
const subs = new Set<() => void>();
const set = (v: OpenApp) => {
  open = v;
  for (const f of subs) f();
};
export const openApp = (root: string, id: string, site: boolean) => set({ root, id, site });
export const closeApp = () => {
  if (open) set(null);
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useOpenApp = (): OpenApp => useSyncExternalStore(subscribe, () => open, () => null);
/** an app that may reach a site is open */
export const useSiteAppOpen = (): boolean => useSyncExternalStore(subscribe, () => !!open?.site, () => false);
