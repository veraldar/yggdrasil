/** Speech marks (voice cursor, plan 12-07): where in the reply's TEXT the playing AUDIO is.
 *
 *  The Mac's speech door cuts a reply into pieces and says where each starts (lib/tts-frames.ts PIECE:
 *  charStart/charEnd in the text, `sample` = its first sample). A piece ends at the next piece's
 *  sample, or at the end of the stream. Inside a piece the voice gives no word times: the place is
 *  linear by characters over the piece's VOICED time, between anchors — the text's breaks (sentence
 *  ends, commas) matched in order to the pauses heard in the PCM (VoiceMap below). So the cursor holds
 *  through a pause and the word after it lights when the voice comes back. The piece still streaming has no known end: it borrows the reply's samples
 *  per character measured so far (else the assumed rate), never less than what has arrived, and is
 *  corrected at the next PIECE / the stream's end. A reply with no pieces (an old door, French in
 *  one piece) is one piece over the whole text: the estimate across the reply.
 *
 *  Units: characters are UTF-16 indexes (JS string indexes) end to end; time is in samples.
 *  Pure module: no DOM, no imports — the deck, the rig and the tests share it. */

export type MarkPiece = { charStart: number; charEnd: number; sample: number };
export type Span = { start: number; end: number };
export type MoodSeg = { charStart: number; emo: string | null };

const SENTENCE_BREAK = /(?:[.!?…]["'’”)\]*_]*[ \t]+|\n[ \t]*)(?=\S)/g;

/** [start, end) of every word (a run of non-space) of `text` */
export function wordSpans(text: string): Span[] {
  const out: Span[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

/** [start, end) of every sentence of `text` (the same stops as lib/mood-tags.ts), trailing space trimmed */
export function sentenceSpans(text: string): Span[] {
  const starts = [0];
  SENTENCE_BREAK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_BREAK.exec(text))) starts.push(m.index + m[0].length);
  const out: Span[] = [];
  for (let k = 0; k < starts.length; k++) {
    let end = k + 1 < starts.length ? starts[k + 1] : text.length;
    while (end > starts[k] && /\s/.test(text[end - 1])) end--;
    if (end > starts[k]) out.push({ start: starts[k], end });
  }
  return out;
}

/** index of the last span whose start is ≤ c (-1 when c is before the first) */
function lastAtOrBefore(spans: Span[], c: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].start <= c) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** THE VOICE ONSET (lead 12-08, spec rule 2: the word follows what is HEARD): a piece's first word is
 *  said after a lead-in silence (Kokoro: ~0.28 s). The onset = the start of the first `winMs` window
 *  whose RMS reaches `thr` (of full scale), at most `capSec` into the piece (a quiet first word cannot
 *  push it late); none in reach = the piece's first sample. Offsets in samples from the slice start. */
export const ONSET = { winMs: 10, thr: 0.012, capSec: 0.6 };

export function onsetIn(pcm: ArrayLike<number>, rate: number, opts: Partial<typeof ONSET> = {}): number {
  const o = { ...ONSET, ...opts };
  const w = Math.max(1, Math.round((rate * o.winMs) / 1000));
  const cap = Math.min(pcm.length, Math.round(o.capSec * rate));
  const thr2 = (o.thr * 32768) ** 2;
  for (let a = 0; a < cap; a += w) {
    let e = 0;
    const b = Math.min(pcm.length, a + w);
    for (let i = a; i < b; i++) e += pcm[i] * pcm[i];
    if (e / (b - a) >= thr2) return a;
  }
  return 0;
}

/** Where the voice is silent, from the PCM as it arrives: windows of `winMs`, a window is silent when its
 *  RMS is under `thr` (of full scale); only runs of at least `minSilenceMs` count as a pause (a stop
 *  consonant is not one). `voicedTo(s)` = voiced samples in [0, s). */
export class VoiceMap {
  readonly rate: number;
  readonly win: number;
  private v = new Uint8Array(1024); // per window: 1 voiced
  private sums = new Int32Array(1025); // sums[k] = voiced windows in [0, k)
  private n = 0; // complete windows
  private acc = 0; // energy of the window being filled
  private accN = 0;
  private run = 0; // silent windows at the tail, not yet confirmed as a pause
  private readonly thr2: number;
  private readonly minRun: number;
  // the onset track: loud (1) or not per ONSET.winMs window, on the reply's own grid
  readonly onWin: number;
  private on = new Uint8Array(2048);
  private onN = 0;
  private onAcc = 0;
  private onAccN = 0;
  private readonly onThr2: number;

  constructor(rate: number, opts: { winMs?: number; thr?: number; minSilenceMs?: number } = {}) {
    this.rate = rate;
    this.win = Math.max(1, Math.round((rate * (opts.winMs ?? 20)) / 1000));
    const thr = (opts.thr ?? 0.012) * 32768;
    this.thr2 = thr * thr;
    this.minRun = Math.max(1, Math.round((opts.minSilenceMs ?? 100) / (opts.winMs ?? 20)));
    this.onWin = Math.max(1, Math.round((rate * ONSET.winMs) / 1000));
    this.onThr2 = (ONSET.thr * 32768) ** 2;
  }

  private closeOn(loud: boolean): void {
    if (this.onN >= this.on.length) {
      const o = new Uint8Array(this.on.length * 2);
      o.set(this.on);
      this.on = o;
    }
    this.on[this.onN++] = loud ? 1 : 0;
  }

  /** the voice onset of a piece that starts at `start` (see onsetIn), searched up to `capEnd` (its cap,
   *  or its end when that comes first). `final` = decided (the window was found, or the audio up to
   *  `capEnd` is all in); else `at` is how far it is known NOT to have started yet. */
  onsetAfter(start: number, capEnd: number): { at: number; final: boolean } {
    const k0 = Math.ceil(start / this.onWin);
    const k1 = Math.ceil(capEnd / this.onWin);
    for (let k = k0; k < Math.min(k1, this.onN); k++) if (this.on[k]) return { at: k * this.onWin, final: true };
    if (this.onN >= k1) return { at: start, final: true }; // all quiet in reach: the piece's first sample
    return { at: Math.max(start, this.onN * this.onWin), final: false };
  }

  private grow(): void {
    const v = new Uint8Array(this.v.length * 2);
    v.set(this.v);
    this.v = v;
    const s = new Int32Array(v.length + 1);
    s.set(this.sums);
    this.sums = s;
  }

  private close(voiced: boolean): void {
    if (this.n >= this.v.length) this.grow();
    const k = this.n++;
    if (voiced && this.run > 0 && this.run < this.minRun) {
      // a silence too short to be a pause: it was voice after all
      for (let j = k - this.run; j < k; j++) {
        this.v[j] = 1;
        this.sums[j + 1] = this.sums[j] + 1;
      }
    }
    this.run = voiced ? 0 : this.run + 1;
    this.v[k] = voiced ? 1 : 0;
    this.sums[k + 1] = this.sums[k] + this.v[k];
  }

  /** int16 PCM, in order (any chunking) */
  push(pcm: Int16Array): void {
    for (let i = 0; i < pcm.length; i++) {
      const e = pcm[i] * pcm[i];
      this.acc += e;
      if (++this.accN === this.win) {
        this.close(this.acc / this.win >= this.thr2);
        this.acc = 0;
        this.accN = 0;
      }
      this.onAcc += e;
      if (++this.onAccN === this.onWin) {
        this.closeOn(this.onAcc / this.onWin >= this.onThr2);
        this.onAcc = 0;
        this.onAccN = 0;
      }
    }
  }

  /** the stream ended: the last, partial window counts by its own energy */
  finish(): void {
    if (this.accN > 0) this.close(this.acc / this.accN >= this.thr2);
    this.acc = 0;
    this.accN = 0;
    if (this.onAccN > 0) this.closeOn(this.onAcc / this.onAccN >= this.onThr2);
    this.onAcc = 0;
    this.onAccN = 0;
  }

  /** the silent runs (pauses) in [a, b): [start, end) in samples, the ones touching a or b left out */
  pauses(a: number, b: number): [number, number][] {
    const out: [number, number][] = [];
    const k0 = Math.ceil(a / this.win);
    const k1 = Math.min(this.n, Math.floor(b / this.win));
    let run = -1;
    for (let k = k0; k <= k1; k++) {
      const silent = k < k1 && this.v[k] === 0;
      if (silent && run < 0) run = k;
      else if (!silent && run >= 0) {
        if (run > k0 && k < k1) out.push([run * this.win, k * this.win]);
        run = -1;
      }
    }
    return out;
  }

  /** samples analysed so far */
  get samples(): number {
    return this.n * this.win;
  }

  /** voiced samples in [0, s) (beyond the analysed audio: counted as voiced) */
  voicedTo(s: number): number {
    if (s <= 0) return 0;
    const k = Math.floor(s / this.win);
    if (k >= this.n) return this.sums[this.n] * this.win + (s - this.n * this.win);
    return this.sums[k] * this.win + this.v[k] * (s - k * this.win);
  }

  /** the first sample at which `voicedTo` reaches `v` */
  sampleAtVoiced(v: number): number {
    if (v <= 0) return 0;
    const total = this.sums[this.n] * this.win;
    if (v > total) return this.n * this.win + (v - total);
    let lo = 0;
    let hi = this.n; // the first window whose end reaches v
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sums[mid + 1] * this.win >= v) hi = mid;
      else lo = mid + 1;
    }
    return lo * this.win + (v - this.sums[lo] * this.win);
  }
}

type Anchor = { c: number; s: number }; // character c is reached at sample s

/** where the text breaks inside [cs, ce): the start of the word after a sentence end or a comma-like
 *  stop (what a voice pauses at), with how sure a pause is there */
function breaks(text: string, cs: number, ce: number): { c: number; strong: boolean }[] {
  const out: { c: number; strong: boolean }[] = [];
  const re = /([.!?…]|[,;:—–])["'’”)\]*]*\s+(?=\S)/g;
  re.lastIndex = cs;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m.index + m[0].length < ce) out.push({ c: m.index + m[0].length, strong: /[.!?…]/.test(m[1]) });
  return out;
}

/** match breaks (char fractions) to pauses (voiced fractions, lengths in seconds) in order, least total
 *  cost: a match costs the distance, plus a little when a sentence end meets a short gap; leaving a break
 *  unmatched costs a little (commas are often said without a pause; a sentence end rarely is); leaving a
 *  pause unmatched costs by its length (a 0.1 s stop between two words is nothing, a 0.6 s silence is a
 *  sentence end the text must explain — real Kokoro, 12-07: "just great. I'll" vs the stop inside it) */
function align(fb: number[], strong: boolean[], fp: number[], len: number[] = []): [number, number][] {
  const n = fb.length;
  const m = fp.length;
  const W = m + 1;
  const cost = new Float64Array((n + 1) * W).fill(Infinity);
  const from = new Int8Array((n + 1) * W); // 1 skip break, 2 skip pause, 3 match
  cost[0] = 0;
  const skipPause = (j: number) => 0.04 + 0.3 * Math.max(0, (len[j] ?? 0.2) - 0.12);
  const MATCH_MAX = 0.15;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const here = cost[i * W + j];
      if (here === Infinity) continue;
      if (i < n) {
        const c = here + (strong[i] ? 0.08 : 0.05);
        if (c < cost[(i + 1) * W + j]) (cost[(i + 1) * W + j] = c), (from[(i + 1) * W + j] = 1);
      }
      if (j < m) {
        const c = here + skipPause(j);
        if (c < cost[i * W + j + 1]) (cost[i * W + j + 1] = c), (from[i * W + j + 1] = 2);
      }
      if (i < n && j < m) {
        const d = Math.abs(fb[i] - fp[j]);
        const c = here + d + (strong[i] && (len[j] ?? 1) < 0.25 ? 0.06 : 0);
        if (d <= MATCH_MAX && c < cost[(i + 1) * W + j + 1]) (cost[(i + 1) * W + j + 1] = c), (from[(i + 1) * W + j + 1] = 3);
      }
    }
  }
  const pairs: [number, number][] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const f = from[i * W + j];
    if (f === 3) pairs.push([--i, --j]);
    else if (f === 1) i--;
    else j--;
  }
  return pairs.reverse();
}

export class SpeechMarks {
  readonly text: string;
  readonly words: Span[];
  readonly sentences: Span[];
  private pieces: MarkPiece[] = [];
  private received = 0;
  private done = false;
  private readonly assumedSpc: number;
  private voice: VoiceMap | null = null;
  private anchorCache = new Map<number, Anchor[]>();
  private onsetCache = new Map<number, number>();
  /** letters (and digits) in text[0, i): the voiced share of a stretch of text — spaces and
   *  punctuation take no voiced time */
  private readonly lw: Int32Array;

  /** the reply's pauses (the deck feeds the same PCM it plays) */
  setVoice(v: VoiceMap | null): void {
    this.voice = v;
  }

  /** `samplesPerChar` = the assumed speaking rate until one is measured (24 kHz × 0.075 s = 1800) */
  constructor(text: string, opts: { samplesPerChar?: number } = {}) {
    this.text = text;
    this.words = wordSpans(text);
    this.sentences = sentenceSpans(text);
    this.lw = new Int32Array(text.length + 1);
    for (let i = 0; i < text.length; i++) this.lw[i + 1] = this.lw[i] + (/[\p{L}\p{N}]/u.test(text[i]) ? 1 : 0);
    this.assumedSpc = opts.samplesPerChar && opts.samplesPerChar > 0 ? opts.samplesPerChar : 1800;
  }

  /** a PIECE from the stream (in order). Out-of-order or malformed ones are dropped. */
  addPiece(p: MarkPiece): boolean {
    const len = this.text.length;
    const cs = Math.max(0, Math.min(len, Math.floor(p.charStart)));
    const ce = Math.max(cs, Math.min(len, Math.floor(p.charEnd)));
    const last = this.pieces[this.pieces.length - 1];
    if (!Number.isFinite(p.sample) || p.sample < 0) return false;
    if (last && (p.sample < last.sample || cs < last.charStart)) return false;
    if (!last) {
      this.anchorCache.clear(); // nothing cached for the whole-text stand-in may outlive it
      this.onsetCache.clear();
    }
    this.pieces.push({ charStart: cs, charEnd: ce, sample: p.sample });
    return true;
  }

  get pieceCount(): number {
    return this.pieces.length;
  }

  /** samples received so far; `done` = the stream ended (the last piece's end is known) */
  setReceived(samples: number, done = false): void {
    this.received = Math.max(this.received, samples);
    if (done) this.done = true;
  }

  /** the pieces as mapped: the real ones, or one over the whole text when none came */
  private table(): MarkPiece[] {
    return this.pieces.length ? this.pieces : [{ charStart: 0, charEnd: this.text.length, sample: 0 }];
  }

  /** samples per character over the pieces whose end is known; the assumed rate when none is */
  samplesPerChar(): number {
    const t = this.table();
    let samples = 0;
    let chars = 0;
    const known = this.done ? t.length : t.length - 1;
    for (let k = 0; k < known; k++) {
      const end = k + 1 < t.length ? t[k + 1].sample : this.received;
      samples += end - t[k].sample;
      chars += t[k].charEnd - t[k].charStart;
    }
    return chars > 0 && samples > 0 ? samples / chars : this.assumedSpc;
  }

  /** the end sample of piece k: the next one's start, the stream's end, or the estimate */
  private endOf(t: MarkPiece[], k: number, spc: number): number {
    if (k + 1 < t.length) return t[k + 1].sample;
    const p = t[k];
    if (this.done) return Math.max(p.sample, this.received);
    return p.sample + Math.max(this.received - p.sample, (p.charEnd - p.charStart) * spc);
  }

  /** where piece k's voice begins (its first word is heard): the onset in its PCM, else its first sample */
  private startOf(t: MarkPiece[], k: number): number {
    const p = t[k];
    const v = this.voice;
    if (!v) return p.sample;
    const hit = this.onsetCache.get(k);
    if (hit !== undefined) return hit;
    const capEnd = Math.min(p.sample + ONSET.capSec * v.rate, k + 1 < t.length ? t[k + 1].sample : this.done ? this.received : Infinity);
    const r = v.onsetAfter(p.sample, capEnd);
    if (r.final) this.onsetCache.set(k, r.at);
    return r.at;
  }

  /** the character the voice is at, at sample s (a fractional UTF-16 index); -1 before the reply's first
   *  word is heard. During a piece's lead-in silence the previous piece's last word stays lit. */
  charAt(s: number): number {
    const t = this.table();
    let k = 0;
    while (k + 1 < t.length && t[k + 1].sample <= s) k++;
    const p = t[k];
    if (s < this.startOf(t, k)) return k === 0 ? -1 : t[k - 1].charEnd - 1e-3;
    const chars = p.charEnd - p.charStart;
    if (s <= p.sample || chars <= 0) return p.charStart;
    const end = this.endOf(t, k, this.samplesPerChar());
    if (s >= end) return p.charEnd;
    const an = this.anchorsOf(t, k, end);
    if (an) {
      let j = 0;
      while (j + 2 < an.length && an[j + 1].s <= s) j++;
      const A = an[j];
      const B = an[j + 1];
      const v = this.voice!;
      const all = v.voicedTo(B.s) - v.voicedTo(A.s);
      const f = all > 0 ? Math.min(1, (v.voicedTo(s) - v.voicedTo(A.s)) / all) : 0;
      // inside a pause before an anchor, the word before it stays lit
      return Math.min(this.charOfShare(A.c, B.c, f), j + 2 < an.length ? B.c - 1e-3 : B.c);
    }
    const f = end > p.sample ? Math.min(1, (s - p.sample) / (end - p.sample)) : 1;
    return p.charStart + f * chars;
  }

  /** the voiced share of text[a, c) in text[a, b): by letters (by characters when the stretch has none) */
  private shareOf(a: number, b: number, c: number): number {
    const L = this.lw[b] - this.lw[a];
    if (L <= 0) return b > a ? (c - a) / (b - a) : 0;
    return (this.lw[Math.max(a, Math.min(b, Math.floor(c)))] - this.lw[a]) / L;
  }

  /** the character at voiced share f of text[a, b) (the inverse of shareOf, fractional inside a letter) */
  private charOfShare(a: number, b: number, f: number): number {
    const L = this.lw[b] - this.lw[a];
    if (L <= 0) return a + f * (b - a);
    const want = this.lw[a] + f * L;
    let lo = a;
    let hi = b; // the first i with lw[i] ≥ want
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.lw[mid] >= want) hi = mid;
      else lo = mid + 1;
    }
    if (lo <= a) return a;
    // inside the letter that ends at lo: its own share of it
    const below = this.lw[lo - 1];
    return lo - 1 + Math.min(1, Math.max(0, want - below));
  }

  /** piece k's anchors once its end and its audio are known: its start, each text break matched to a
   *  heard pause (the break's word starts where the pause ends), its end. null = time-linear. */
  private anchorsOf(t: MarkPiece[], k: number, end: number): Anchor[] | null {
    const v = this.voice;
    if (!v || !this.ended(t, k) || end > v.samples + v.win) return null;
    const hit = this.anchorCache.get(k);
    if (hit) return hit;
    const p = t[k];
    const v0 = v.voicedTo(p.sample);
    const all = v.voicedTo(end) - v0;
    if (all <= 0 || p.charEnd <= p.charStart) return null;
    const bs = breaks(this.text, p.charStart, p.charEnd);
    const ps = v.pauses(p.sample, end);
    // two levels: sentence ends against the pauses over the whole piece, then the commas inside each
    // span between those anchors, with fractions of that span (a sentence said faster or slower than
    // the piece's average does not throw its commas off)
    const matchIn = (A: Anchor, B: Anchor, which: (b: { strong: boolean }) => boolean): Anchor[] => {
      const vA = v.voicedTo(A.s);
      const span = v.voicedTo(B.s) - vA;
      const cs = B.c - A.c;
      const bb = bs.filter((b) => which(b) && b.c > A.c && b.c < B.c);
      const pp = ps.filter(([a, b]) => a > A.s && b < B.s);
      if (!bb.length || !pp.length || span <= 0 || cs <= 0) return [];
      return align(
        bb.map((b) => this.shareOf(A.c, B.c, b.c)),
        bb.map((b) => b.strong),
        pp.map(([a]) => (v.voicedTo(a) - vA) / span),
        pp.map(([a, b]) => (b - a) / v.rate)
      ).map(([i, j]) => ({ c: bb[i].c, s: pp[j][1] }));
    };
    const outer: Anchor[] = [{ c: p.charStart, s: this.startOf(t, k) }, ...[], { c: p.charEnd, s: end }];
    const sent = [outer[0], ...matchIn(outer[0], outer[1], (b) => b.strong), outer[1]];
    const two: Anchor[] = [sent[0]];
    for (let q = 0; q + 1 < sent.length; q++) two.push(...matchIn(sent[q], sent[q + 1], (b) => !b.strong), sent[q + 1]);
    // a long pause the text does not explain (a breath with no comma) still sits between two words: the
    // word nearest to where the voice is when it falls silent starts when the voice comes back
    const an: Anchor[] = [two[0]];
    for (let q = 0; q + 1 < two.length; q++) {
      const A = two[q];
      const B = two[q + 1];
      const vA = v.voicedTo(A.s);
      const span = v.voicedTo(B.s) - vA;
      for (const [a, b] of ps) {
        if (a <= A.s || b >= B.s || b - a < 0.2 * v.rate || span <= 0) continue;
        const at = this.charOfShare(A.c, B.c, (v.voicedTo(a) - vA) / span);
        let best = -1;
        for (const w of this.words) {
          if (w.start <= an[an.length - 1].c || w.start >= B.c) continue;
          if (best < 0 || Math.abs(w.start - at) < Math.abs(best - at)) best = w.start;
        }
        if (best > an[an.length - 1].c && b > an[an.length - 1].s) an.push({ c: best, s: b });
      }
      an.push(B);
    }
    if (end <= v.samples) this.anchorCache.set(k, an); // final: the piece's audio is all in
    return an;
  }

  /** piece k's end is known (a later piece came, or the stream ended) */
  private ended(t: MarkPiece[], k: number): boolean {
    return k + 1 < t.length || this.done;
  }

  /** the sample at which the voice reaches character c */
  sampleOf(c: number): number {
    const t = this.table();
    let k = 0;
    while (k + 1 < t.length && t[k + 1].charStart <= c) k++;
    const p = t[k];
    const spc = this.samplesPerChar();
    const end = this.endOf(t, k, spc);
    const chars = p.charEnd - p.charStart;
    if (c <= p.charStart || chars <= 0) return this.startOf(t, k);
    if (c >= p.charEnd) {
      // text past the last piece the stream has named: after its end, at the measured rate
      return k + 1 < t.length ? end : end + (c - p.charEnd) * spc;
    }
    const an = this.anchorsOf(t, k, end);
    if (an) {
      let j = 0;
      while (j + 2 < an.length && an[j + 1].c <= c) j++;
      const A = an[j];
      const B = an[j + 1];
      if (B.c <= A.c) return A.s;
      const v = this.voice!;
      const a = v.voicedTo(A.s);
      const all = v.voicedTo(B.s) - a;
      return Math.min(B.s, Math.max(A.s, v.sampleAtVoiced(a + this.shareOf(A.c, B.c, c) * all)));
    }
    return p.sample + ((c - p.charStart) / chars) * (end - p.sample);
  }

  /** the word lit at sample s (index into `words`; -1 before the first word is heard): the last word started */
  wordAt(s: number): number {
    if (!this.words.length) return -1;
    const c = this.charAt(s);
    if (c < 0) return -1;
    return Math.max(0, lastAtOrBefore(this.words, Math.floor(c + 1e-6)));
  }

  /** the sentence holding word w (index into `sentences`) */
  sentenceOfWord(w: number): number {
    if (w < 0 || !this.sentences.length) return -1;
    return Math.max(0, lastAtOrBefore(this.sentences, this.words[w].start));
  }

  /** when a cue on the first word of a piece fires (spaces between ignored), else null: at the piece's
   *  voice onset — with its word, as heard. The reply's first piece: at its first sample, so the card opens
   *  with the planned feeling instead of "speaking" for the lead-in (nothing was heard before it). */
  pieceStartAt(c: number): number | null {
    const t = this.pieces;
    for (let k = 0; k < t.length; k++) {
      const p = t[k];
      const a = Math.min(c, p.charStart);
      const b = Math.max(c, p.charStart);
      if (a === b || !/\S/.test(this.text.slice(a, b))) return k === 0 ? p.sample : this.startOf(t, k);
      if (p.charStart > c) break;
    }
    return null;
  }

  /** where each cue starts, in samples: exact when its word starts one of the pieces, else estimated
   *  inside its piece (the same map the caption uses) */
  cueSamples<T extends MoodSeg>(cues: T[]): { cue: T; sample: number; exact: boolean }[] {
    return cues.map((cue) => {
      const exact = this.pieceStartAt(cue.charStart);
      return { cue, sample: exact ?? this.sampleOf(cue.charStart), exact: exact !== null };
    });
  }
}

/** Where the caption starts showing a sentence (voice cursor spec rule 3: ≤ 2 lines, the lit word on
 *  screen). `budget` = characters that fit (2 lines); a sentence that fits shows whole. A longer one
 *  pages: the window holds while the lit word fits in it, else it restarts at a word about a third of
 *  the budget before the lit word ("…" in front: words were cut). `prev` = the window start shown last
 *  (-1: none), so the text does not shift on every word. */
export function captionWindow(text: string, sentence: Span, word: Span, budget: number, prev = -1): number {
  if (sentence.end - sentence.start <= budget || budget <= 0) return sentence.start;
  const room = budget - 2; // the leading "…" and its space
  if (prev >= sentence.start && prev <= word.start && word.end - prev <= (prev === sentence.start ? budget : room)) return prev;
  if (word.end - sentence.start <= budget) return sentence.start;
  let from = Math.max(sentence.start, word.start - Math.floor(budget / 3));
  while (from < word.start && !(from === 0 || /\s/.test(text[from - 1]))) from++; // a word's start
  return from;
}
