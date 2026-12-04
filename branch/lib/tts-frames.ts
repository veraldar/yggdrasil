/** TTS framing v1 (vanta emotion sync): the reply's sound with the tags' positions in it.
 *
 *  Asked for with `frames: true` in the TTS request; answered with the response header
 *  `X-Tts-Framing: v1`. Without that header the body is the old raw int16 PCM stream, byte for byte.
 *  Same bytes on both roads (https and the LiveKit byte stream `bifrost.tts`).
 *
 *    frame = type u8 | length u32 little-endian | payload[length]
 *    0x01 PCM   payload = int16 LE mono samples (even length)
 *    0x02 MARK  payload = UTF-8 JSON {"i":segment index,"emo":"proud","mood":"done","sample":N}
 *               N = samples of PCM already emitted in this reply (so the segment's first sample is N)
 *  Unknown types are skipped (forward compatible). A MARK always precedes the PCM of its segment. */

export const FRAMING = 'v1';
export const FRAME_PCM = 1;
export const FRAME_MARK = 2;
const MAX_FRAME = 4 * 1024 * 1024;

export type WireMark = { i: number; emo: string; mood: string; sample: number };
export type Frame = { type: 'pcm'; data: Uint8Array } | { type: 'mark'; mark: WireMark };

export function encodeFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, true);
  out.set(payload, 5);
  return out;
}

export function encodeMark(m: WireMark): Uint8Array {
  return encodeFrame(FRAME_MARK, new TextEncoder().encode(JSON.stringify(m)));
}

/** Incremental reader: push network chunks (any split), get whole frames. Throws on a corrupt header. */
export class FrameDecoder {
  private buf: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Frame[] {
    if (this.buf.length) {
      const all = new Uint8Array(this.buf.length + chunk.length);
      all.set(this.buf);
      all.set(chunk, this.buf.length);
      this.buf = all;
    } else this.buf = chunk;
    const out: Frame[] = [];
    let pos = 0;
    while (this.buf.length - pos >= 5) {
      const type = this.buf[pos];
      const len = new DataView(this.buf.buffer, this.buf.byteOffset + pos + 1, 4).getUint32(0, true);
      if (len > MAX_FRAME) throw new Error(`tts frame too large (${len})`);
      if (this.buf.length - pos - 5 < len) break;
      const payload = this.buf.subarray(pos + 5, pos + 5 + len);
      pos += 5 + len;
      if (type === FRAME_PCM) out.push({ type: 'pcm', data: payload.slice() });
      else if (type === FRAME_MARK) {
        try {
          const j = JSON.parse(new TextDecoder().decode(payload)) as WireMark;
          if (Number.isFinite(j.sample) && j.sample >= 0) out.push({ type: 'mark', mark: j });
        } catch {
          /* a bad mark is no mark: the estimate covers it */
        }
      }
    }
    this.buf = this.buf.slice(pos);
    return out;
  }
}
