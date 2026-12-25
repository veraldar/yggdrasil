/**
 * The two audible cues (owner 12-24 13:51: "not too much sound noise will quickly be annoying but can try 2"):
 *   E1 a short soft tick when his turn is sent — told by the agent (RPC `cue` {kind:'sent'}) once per sent turn, never for a
 *      backchannel, junk or echo: the agent only says it at a commit that had words
 *   E2 a gentle two-note cue when the voice line has been lost for more than 2 s, the same two notes reversed when it is back
 *      — at most once per drop, and a flapping line cannot chirp more than once per 30 s
 * Both in both modes (classic | new). `localStorage oz-cues=0` silences both. The agent is told when a cue is played
 * (RPC `cue_played`) so it never hears it as speech (voice/agent.py, a short window in which a word or two is its echo).
 */
export const CUES_KEY = 'oz-cues';
export const LOST_MS = 2_000;
export const DEBOUNCE_MS = 30_000;

export function cuesOn(): boolean {
  try {
    return localStorage.getItem(CUES_KEY) !== '0';
  } catch {
    return true;
  }
}

/** The line's cue state machine: `lost()` when the room is reconnecting / gone, `back()` when it is up again. */
export class LineCue {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lost_ = false;
  private cued = false;
  private lastCueAt = -Infinity;

  private play: { drop: () => void; back: () => void };
  private clock: () => number;
  private lostMs: number;
  private debounceMs: number;
  private eligible: () => boolean;

  constructor(
    play: { drop: () => void; back: () => void },
    clock: () => number = () => Date.now(),
    lostMs = LOST_MS,
    debounceMs = DEBOUNCE_MS,
    eligible: () => boolean = () => true
  ) {
    this.play = play;
    this.clock = clock;
    this.lostMs = lostMs;
    this.debounceMs = debounceMs;
    this.eligible = eligible;
  }

  lost(): void {
    if (this.lost_) return;
    this.lost_ = true;
    this.cued = false;
    this.timer = setTimeout(() => this.fire(), this.lostMs);
  }

  private fire(): void {
    this.timer = null;
    if (!this.lost_ || !this.eligible() || !cuesOn()) return;
    const now = this.clock();
    if (now - this.lastCueAt < this.debounceMs) return; // a flapping line: this drop and its return stay silent
    this.lastCueAt = now;
    this.cued = true;
    this.play.drop();
  }

  back(): void {
    if (!this.lost_) return;
    this.lost_ = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.cued && cuesOn()) this.play.back();
    this.cued = false;
  }
}
