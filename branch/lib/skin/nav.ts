/** Where a tap on a root goes, and how the way between MAIN and the session list is walked (contract §5, rev 4).
 *
 *  · A root that wears a skin whose flow is `main` opens on its MAIN; every other root opens on its session list (today).
 *  · `sessions` on MAIN pushes the list; the MAIN bar on that list goes BACK when MAIN is the entry before it, else it
 *    pushes — so back, back, back from a session is: list, MAIN, root list. */
import { readSkinChoice } from '@/lib/skin/choice';
import { currentSkinOff } from '@/lib/skin/flag';
import { manifestOf } from '@/lib/skin/manifest';

/** does a tap on a root with this `skin` value open its MAIN? (a pack that does not load: no, the list, as today) */
export async function rootOpensMain(skin: unknown): Promise<boolean> {
  const c = readSkinChoice(skin);
  if (!c || currentSkinOff()) return false;
  const m = await Promise.race([
    manifestOf(c.sha256),
    new Promise<null>((r) => setTimeout(() => r(null), 3000)),
  ]);
  return !!m && m.flow === 'main';
}

const KEY = 'oz-list-from-main';
const set = (v: string | null) => {
  try {
    if (v) sessionStorage.setItem(KEY, v);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: the bar pushes, as it always did */
  }
};

/** the `sessions` key was tapped on MAIN: the entry before the list is MAIN */
export const markListFromMain = () => set('1');
/** the owner is somewhere else than that pair now (MAIN's page mounted, or a root was tapped) */
export const clearListFromMain = () => set(null);
/** the MAIN bar on the list: true = MAIN is the previous entry (go back), and the mark is spent */
export function takeListFromMain(): boolean {
  try {
    const v = sessionStorage.getItem(KEY) === '1';
    if (v) set(null);
    return v;
  } catch {
    return false;
  }
}
