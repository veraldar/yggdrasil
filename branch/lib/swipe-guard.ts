/** Where a message swipe (older/newer history) must NOT start: a code block that scrolls sideways
 *  keeps its own horizontal pan (owner 11-29: a finger on a bash block scrolled the whole chat,
 *  never the block — the swipe hook cancelled every horizontal touchmove, and `touch-action: pan-y`
 *  on the message forbade the block's own pan). Duck-typed so it unit-tests without a DOM. */
type Hit = {
  closest?: (sel: string) => Hit | null;
  scrollWidth?: number;
  clientWidth?: number;
};

export const SIDE_SCROLLER = '[data-streamdown="code-block-body"], [data-streamdown="code-block"] pre';

export function inSideScroller(t: unknown): boolean {
  const e = t as Hit | null;
  if (!e || typeof e.closest !== 'function') return false;
  const sc = e.closest(SIDE_SCROLLER);
  if (!sc) return false;
  // only a block that really overflows owns the gesture; a short one lets the swipe through
  return (sc.scrollWidth ?? 0) > (sc.clientWidth ?? 0) + 1;
}
