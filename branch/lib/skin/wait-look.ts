/** What the loading screen shows, one thing per skin (owner 01-01; the screen itself: lib/skin/dress.ts). `data-skin-wait` on <html> says
 *  which, from the page's first frame:
 *    pic1 · pic2 · pic3   the skin's own picture (contract 1.3 `wait`), kept on this phone since an earlier page (lib/skin/wait-pic.ts)
 *    a skin's id          a drawing of the app's own shapes made for that skin (components/skin/page-wait.tsx, styles/skin-wait.css)
 *    yggdrasil            the logo: every other skin, and one whose picture this phone has not got yet
 *  A new drawing: its id here, its parts in page-wait.tsx, its rules in skin-wait.css (wait-look.test.mjs holds the three together). */
export const WAIT_DEFAULT = 'yggdrasil';
export const WAIT_LOOKS = [WAIT_DEFAULT, 'akari', 'vanta'] as const;
export type WaitLook = (typeof WAIT_LOOKS)[number];

/** the picture as <html> carries it while the screen is up: `--skin-wait-pic: url(data:…)` */
export const WAIT_PIC_VAR = '--skin-wait-pic';
/** a picture as it is kept: `<squares>|data:image/webp;base64,…`. Also the pre-paint script's check (lib/skin/paint.ts) */
export const WAIT_PIC = /^([123])\|(data:image\/webp;base64,[A-Za-z0-9+/]+=*)$/;
/** the picture's file at most (contract 1.3) */
export const WAIT_PIC_BYTES = 24_000;

export const waitLook = (skin: string | null | undefined): WaitLook =>
  WAIT_LOOKS.find((l) => l === skin) ?? WAIT_DEFAULT;

/** the mark's value and the picture's url (null: a drawing of the app's) */
export function waitMark(
  skin: string | null | undefined,
  pic: string | null | undefined
): { mark: string; url: string | null } {
  const m = WAIT_PIC.exec(pic ?? '');
  return m ? { mark: `pic${m[1]}`, url: `url("${m[2]}")` } : { mark: waitLook(skin), url: null };
}

/** the bytes of a pack's `wait` file as it is kept, or null: a transparent .webp (VP8X) of one to three squares in a row, small enough */
export function readWaitPic(b: Uint8Array): string | null {
  if (b.length < 30 || b.length > WAIT_PIC_BYTES) return null;
  const at = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  if (at(0, 4) !== 'RIFF' || at(8, 8) !== 'WEBPVP8X' || !(b[20] & 0x10)) return null;
  const size = (i: number) => 1 + b[i] + (b[i + 1] << 8) + (b[i + 2] << 16);
  const squares = size(24) / size(27);
  if (![1, 2, 3].includes(squares)) return null;
  let s = '';
  for (let i = 0; i < b.length; i += 4096) s += at(i, Math.min(4096, b.length - i));
  return `${squares}|data:image/webp;base64,${btoa(s)}`;
}
