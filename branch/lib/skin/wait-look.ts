/** The loading screen's drawing, one per skin (owner 01-01; the screen itself: lib/skin/dress.ts). The drawings are the app's own shapes
 *  (components/skin/page-wait.tsx, styles/skin-wait.css), so a page can show the right one in its first frame, before anything of the
 *  pack has been read. `data-skin-wait` on <html> says which one. Keyed by the skin's id; a skin that has none gets yggdrasil's tree, in
 *  that skin's colours. A new one: its id here, its parts in page-wait.tsx, its rules in skin-wait.css (wait-look.test.mjs holds the
 *  three together). */
export const WAIT_DEFAULT = 'yggdrasil';
export const WAIT_LOOKS = [WAIT_DEFAULT, 'blob', 'akari', 'vanta'] as const;
export type WaitLook = (typeof WAIT_LOOKS)[number];

export const waitLook = (skin: string | null | undefined): WaitLook =>
  WAIT_LOOKS.find((l) => l === skin) ?? WAIT_DEFAULT;
