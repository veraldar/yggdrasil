/** The header (addendum 15, wireframes rev 2.7): one header on MAIN, the session list and a session —
 *  `[roots] [back] title … [artifacts] [sessions] [⋮]` — in every UI set (plain, soft, edge).
 *  Rule (H1): a key that would lead where another key on the same page leads is left out. */
import { useWalk } from '@/components/skin/skin-provider';

/** H7: is the header app-wide (every page, skins or not) or behind the skins flag (flag off = today's header)?
 *  One line decides: `true` = app-wide (the addendum's ruling), `false` = only while the one walk is on. */
export const HEADER_APP_WIDE = true;

export const useNewHeader = (): boolean => {
  const walk = useWalk();
  return HEADER_APP_WIDE || walk;
};

export { headKeys, MORE_ITEMS } from './header-keys';
export type { HeadKeys, HeadPage, MoreItem } from './header-keys';
