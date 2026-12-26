/** FIRST PIECE (the "new" conversation): where the reply's sound may be cut into wavs, by the speech door's PIECE
 *  marks (lib/tts-frames.ts), so that the first sentence plays while the rest is still being made.
 *
 *  The deck's old rule cuts a wav every 10 s, anywhere, and starts with two of them (or the whole stream): the
 *  buffer hid a slow network, and an early unit (one or two sentences) always waited for all of its synthesis.
 *  Here a wav ends only after a piece that is all in AND ends a sentence: when the voice runs dry, it is in a
 *  pause between two sentences.
 *
 *  A piece is all in when the next PIECE has come, or when its own `samples` are received (a door that says it:
 *  it writes a PIECE only once that piece is made, so the next mark is as late as the next piece's synthesis).
 *  Pure module: the deck and its tests share it. */
import type { WirePiece } from '@/lib/tts-frames';

/** the words up to `charEnd` end a sentence (the door cuts a long first sentence at a space: not there) */
export function endsSentence(text: string, charEnd: number): boolean {
  if (charEnd >= text.trimEnd().length) return true;
  return /[.!?…]["'’”»)\]*_]*\s*$/.test(text.slice(0, charEnd)) || /^[^\S\n]*\n/.test(text.slice(charEnd));
}

export class PieceCuts {
  private pieces: WirePiece[] = [];
  private usable: boolean | null = null; // null: no mark yet
  private readonly text: string;
  constructor(text: string) {
    this.text = text;
  }

  /** a PIECE mark, and how many samples had been received when it came */
  add(p: WirePiece, received: number): void {
    if (this.usable === false) return;
    // one piece over the whole text and no length (the French voice's single stream, an old door's short reply):
    // nothing can be cut before the end, so the old rule serves better
    if (!this.pieces.length) this.usable = p.samples !== undefined || p.charEnd < this.text.trimEnd().length;
    if (p.sample !== received) this.usable = false; // the counts disagree: cut nowhere by these marks
    if (this.usable) this.pieces.push(p);
  }

  /** this reply is cut by its sentences (else: the deck's old rule) */
  get bySentence(): boolean {
    return this.usable === true;
  }

  /** the furthest sample, at most `received`, where a wav may end; 0 = nowhere yet */
  end(received: number): number {
    for (let k = this.pieces.length - 1; k >= 0; k--) {
      const p = this.pieces[k];
      const end = this.pieces[k + 1]?.sample ?? (p.samples === undefined ? Infinity : p.sample + p.samples);
      if (end <= received && endsSentence(this.text, p.charEnd)) return end;
    }
    return 0;
  }
}
