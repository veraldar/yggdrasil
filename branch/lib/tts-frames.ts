/** TTS framing v1: the reply's sound with its piece marks beside it (voice cursor, plan 12-07).
 *
 *  Asked for with `frames: true` in the TTS request; answered with the response header
 *  `X-Tts-Framing: v1` (over the voice room: the RPC answer's `framing: "v1"`). Without that header
 *  the body is the old raw int16 PCM stream, byte for byte. Same bytes on both roads.
 *
 *    frame = type u8 | length u32 little-endian | payload[length]
 *    0x01 PCM    int16 LE mono samples
 *    0x02 MARK   JSON {"i","emo","mood","sample"} — accepted and ignored (the pieces carry the moods)
 *    0x03 PIECE  JSON {"i","charStart","charEnd","sample","via","samples"?}, written before that piece's PCM.
 *                sample = PCM samples already sent in this reply = the piece's first sample; a piece
 *                ends at the next PIECE's sample or at the end of the stream. charStart/charEnd are
 *                UTF-16 indexes (JS string indexes) into the request's `text`. samples = this piece's own
 *                length, when the door knows it (lib/first-piece.ts plays the piece as soon as it is all in).
 *    other       skipped (0x04 is kept free for exact word times)
 *
 *  Pure module, no DOM: the phone's deck, the app's route (its metrics) and the tests share it. */

export const FRAMING = 'v1';
export const FRAME_PCM = 1;
export const FRAME_MARK = 2;
export const FRAME_PIECE = 3;
const MAX_FRAME = 16 * 1024 * 1024; // a corrupt header, not a frame
const MAX_META = 64 * 1024; // a JSON frame this large is not ours

export type WirePiece = { i: number; charStart: number; charEnd: number; sample: number; via: string; samples?: number };
export type Frame = { type: 'pcm'; data: Uint8Array } | { type: 'piece'; piece: WirePiece };

export function encodeFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, true);
  out.set(payload, 5);
  return out;
}

export function encodeJsonFrame(type: number, v: unknown): Uint8Array {
  return encodeFrame(type, new TextEncoder().encode(JSON.stringify(v)));
}

function cleanPiece(j: unknown): WirePiece | null {
  const p = j as Partial<WirePiece> | null;
  if (!p || typeof p !== 'object') return null;
  const { charStart, charEnd, sample } = p;
  if (!Number.isInteger(sample) || (sample as number) < 0) return null;
  if (!Number.isInteger(charStart) || !Number.isInteger(charEnd)) return null;
  if ((charStart as number) < 0 || (charEnd as number) < (charStart as number)) return null;
  return {
    i: Number.isInteger(p.i) ? (p.i as number) : -1,
    charStart: charStart as number,
    charEnd: charEnd as number,
    sample: sample as number,
    via: typeof p.via === 'string' ? p.via.slice(0, 20) : '',
    ...(Number.isInteger(p.samples) && (p.samples as number) >= 0 ? { samples: p.samples as number } : {}),
  };
}

/** Incremental reader: push network chunks (any split), get frames back in order. PCM is handed on
 *  as it arrives (views into the pushed chunk, possibly an odd number of bytes: the caller keeps its
 *  own carry); a JSON frame comes out whole. Throws on a header no v1 stream can carry. */
export class FrameDecoder {
  private head = new Uint8Array(5);
  private headLen = 0;
  private type = 0;
  private left = 0; // payload bytes still to come for the current frame
  private meta: Uint8Array | null = null; // a JSON payload being collected
  private metaLen = 0;
  /** PCM payload bytes seen so far (the route's metrics count only these) */
  pcmBytes = 0;
  /** PIECE frames seen so far */
  pieces = 0;

  push(chunk: Uint8Array): Frame[] {
    const out: Frame[] = [];
    let pos = 0;
    while (pos < chunk.length) {
      if (this.left === 0 && this.headLen < 5) {
        const take = Math.min(5 - this.headLen, chunk.length - pos);
        this.head.set(chunk.subarray(pos, pos + take), this.headLen);
        this.headLen += take;
        pos += take;
        if (this.headLen < 5) break;
        this.type = this.head[0];
        this.left = new DataView(this.head.buffer).getUint32(1, true);
        if (this.left > MAX_FRAME) throw new Error(`tts frame too large (${this.left})`);
        const isMeta = this.type === FRAME_PIECE || this.type === FRAME_MARK;
        this.meta = isMeta && this.left <= MAX_META ? new Uint8Array(this.left) : null;
        this.metaLen = 0;
        if (this.left === 0) this.finish(out);
        continue;
      }
      const take = Math.min(this.left, chunk.length - pos);
      const part = chunk.subarray(pos, pos + take);
      pos += take;
      this.left -= take;
      if (this.type === FRAME_PCM) {
        this.pcmBytes += take;
        out.push({ type: 'pcm', data: part });
      } else if (this.meta) {
        this.meta.set(part, this.metaLen);
        this.metaLen += take;
      }
      if (this.left === 0) this.finish(out);
    }
    return out;
  }

  private finish(out: Frame[]): void {
    if (this.type === FRAME_PIECE && this.meta) {
      try {
        const p = cleanPiece(JSON.parse(new TextDecoder().decode(this.meta)));
        if (p) {
          this.pieces++;
          out.push({ type: 'piece', piece: p });
        }
      } catch {
        /* a bad piece is no piece: the estimate covers its stretch */
      }
    }
    this.meta = null;
    this.metaLen = 0;
    this.headLen = 0;
    this.type = 0;
  }
}
