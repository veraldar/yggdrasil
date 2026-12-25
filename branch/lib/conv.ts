/**
 * The A/B switch "classic | new" for hands-free (brief5b; spec voice-duplex-conversation-spec.md rev 1).
 *
 * `classic` is today's conversation — with the turn-taking fixes (F1 F4 O3 S2 J1), which hold in both.
 * `new` adds two things the owner hears in an ordinary conversation: the reply starts early (S3, the agent's half)
 * and hushes to 30 % the instant his voice is over it (T4, the agent says when — lib/speech.ts does it).
 * The chip on the hands-free dock flips it, even mid-conversation; the choice lives on this device (localStorage
 * `oz-conv`) and is told to the voice agent (RPC `conv_mode`, lib/voice-room.ts).
 */
export type Conv = 'classic' | 'new';
export const CONV_KEY = 'oz-conv';
/** What a device is until its owner flips the chip. THE one line that makes "new" the default (the owner's literal yes
 *  decides when). The agent's own default stays classic: an app that never says, an old one, is classic. */
export const CONV_DEFAULT: Conv = 'classic';
/** the one line a flip says */
export const CONV_TOAST: Record<Conv, string> = { new: 'new conversation rules', classic: 'classic' };

export function readConv(): Conv {
  try {
    const v = localStorage.getItem(CONV_KEY);
    return v === 'new' || v === 'classic' ? v : CONV_DEFAULT;
  } catch {
    return CONV_DEFAULT; // private mode
  }
}

export function writeConv(c: Conv): void {
  try {
    localStorage.setItem(CONV_KEY, c);
  } catch {
    /* private mode: the chip still works for this page */
  }
}

// ---- the per-turn numbers the owner's A/B comparison reads (diag kind `voice`, "conv=<mode> …") -----
export function convLine(c: Conv, what: string): string {
  return `conv=${c} ${what}`;
}
