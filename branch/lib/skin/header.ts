/** The header (addendum 15, wireframes rev 2.7): one header on MAIN, the session list and a session —
 *  `[roots] [back] title … [artifacts] [sessions] [⋮]` — in every UI set (plain, soft, edge).
 *  Rule (H1): a key that would lead where another key on the same page leads is left out. */
/** H7: the header is app-wide (every page, skins or not). `false` = the header from before it. */
export const HEADER_APP_WIDE = true;

export const useNewHeader = (): boolean => HEADER_APP_WIDE;

export { headKeys, MORE_ITEMS } from './header-keys';
export type { HeadKeys, HeadPage, MoreItem } from './header-keys';
