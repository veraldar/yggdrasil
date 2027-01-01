/** EARLY-START SPEECH (12-23): in hands-free the phone speaks the reply, and it used to start only once the
 *  whole reply was written. The voice agent forwards each completed sentence of the turn it posted
 *  (`reply_early` RPC, voice/early_speech.py); this controller says them as they come and, when the run
 *  is over, says only what the reply holds beyond them. No sentence is said twice, none is lost.
 *
 *  Pure logic (tested alone, lib/early-speech.test.mjs): the deck is injected.
 *   - sentences arrive in `seq` order (a gap waits; what never arrived is said at the end with the rest)
 *   - the deck speaks ONE unit at a time; the unit after the one playing is frozen the moment its first
 *     sentence is in and its audio is PREFETCHED, so the next unit starts without a gap
 *   - the finished reply is matched to what was said AFTER THE SAME SHAPING (buildSpeechRequest — markdown,
 *     feeling plan, mood tags, the brain's own speech cleaning), by the words' letters and digits, not by
 *     raw string: the text the agent forwarded is the model's own, the stored reply is the brain's shaped one
 */
import { type Cue } from '@/lib/feel-plan';
import { buildSpeechRequest } from '@/lib/speech-request';

export type Shaped = { text: string; cues: Cue[] };

/** the same cut as tree-first's stripMarkers (not imported: that module pulls in the onboarding script) */
const stripMarkers = (t: string): string => t.replace(/\[\[\s*bifrost:[^\]]*\]\]/gi, '').trimEnd();

/** the words the voice says, and the feeling track on them — what startSpeech would build from `raw` */
export function shape(raw: string): Shaped {
  const r = buildSpeechRequest(stripMarkers(raw));
  return { text: r.text, cues: r.cues };
}

/** letters and digits only, lowercased, each with its place in the shaped text */
function squash(s: string): { n: string; at: number[] } {
  let n = '';
  const at: number[] = [];
  let i = 0;
  for (const ch of s) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      const low = ch.toLowerCase();
      for (let k = 0; k < low.length; k++) at.push(i);
      n += low;
    }
    i += ch.length;
  }
  return { n, at };
}

export type Rest = {
  /** the shaped words not yet said ('' = nothing left) */
  text: string;
  /** the feeling cues of the finished reply that fall inside `text`, re-based to it */
  cues: Cue[];
  /** how `said` was found in the finished reply: its start (exact), its last words (anchor), the finished
   *  reply is no longer than what was said (covered), or not at all (none: the whole reply is said) */
  how: 'exact' | 'anchor' | 'covered' | 'none';
};

/** What of the finished reply `finalRaw` is left to say after `saidRaw` (the sentences already handed to the voice). */
export function restAfter(saidRaw: string, finalRaw: string): Rest {
  const fin = shape(finalRaw);
  const said = shape(saidRaw);
  const cut = (idx: number, how: Rest['how']): Rest => {
    const tail = fin.text.slice(idx);
    const lead = tail.length - tail.trimStart().length;
    const text = tail.trim();
    const from = idx + lead;
    const cues = fin.cues.filter((c) => c.charStart >= from).map((c) => ({ ...c, charStart: c.charStart - from }));
    // the feeling in force where the rest begins (the last cue before it) carries over: the rest does not start neutral
    const carry = fin.cues.filter((c) => c.charStart < from).pop();
    if (carry && text && !cues.some((c) => c.charStart <= 0)) cues.unshift({ ...carry, charStart: 0 });
    return { text, cues, how };
  };
  if (!said.text) return cut(0, 'exact');
  const f = squash(fin.text);
  const s = squash(said.text);
  if (!s.n) return cut(0, 'exact');
  if (f.n.startsWith(s.n)) return cut(f.n.length > s.n.length ? f.at[s.n.length] : fin.text.length, 'exact');
  if (s.n.startsWith(f.n)) return { text: '', cues: [], how: 'covered' }; // the brain's cut ended the reply inside what was said
  // the stored reply was shaped (numbers, dashes, dropped offers): find where the LAST words said end in it,
  // nearest to where they should be — a long anchor first, then shorter
  const words = said.text.split(/\s+/).map((w) => squash(w).n).filter(Boolean);
  for (const k of [8, 5, 3, 2]) {
    if (words.length < k && k !== 2) continue;
    const tail = words.slice(-Math.min(k, words.length)).join('');
    if (tail.length < 6 && words.length > k) continue; // too short to be a place
    const want = s.n.length;
    let best = -1;
    for (let p = f.n.indexOf(tail); p >= 0; p = f.n.indexOf(tail, p + 1)) {
      if (best < 0 || Math.abs(p + tail.length - want) < Math.abs(best + tail.length - want)) best = p;
    }
    if (best >= 0) {
      const end = best + tail.length;
      return cut(end >= f.n.length ? fin.text.length : f.at[end], 'anchor');
    }
  }
  return cut(0, 'none');
}

export type DeckPort = {
  /** hand a unit to the deck; false = nothing to say in it (the deck did not start) */
  speak(unit: { text: string; cues?: Cue[] }): boolean;
  /** start synthesizing this unit's audio now (the deck plays it when it is asked to speak it) */
  prefetch(unit: { text: string; cues?: Cue[] }): void;
  /** the deck is not speaking and nothing is on it */
  idle(): boolean;
  /** the controller's state changed (the page re-evaluates) */
  changed(): void;
  log(msg: string): void;
};

type Unit = { text: string; cues?: Cue[] };

export class EarlyReply {
  turn = '';
  /** sentences handed to the voice or queued, joined: what the finished reply is matched against */
  said = '';
  started = false;
  agentDone = false;
  finished = false; // the finished reply was matched: nothing more will be added
  dead = false; // stopped / failed / replaced: nothing more is said for this reply
  private queue: Unit[] = []; // frozen units, in order
  private open: string[] = []; // sentences not yet in a unit
  private frozen = false; // the head of `queue` has its audio prefetching
  private playing = false;
  private starting = false; // inside deck.speak: the deck's own replace is no end of ours
  /** the finished reply it was matched to (its created time) */
  boundTime = 0;
  private nextSeq = 1;
  private spokenLog: string[] = []; // the words of every unit handed to the deck, in order
  private later = new Map<number, { text: string; done: boolean }>();
  firstAt = 0; // when the first sentence arrived
  firstSoundMs = 0; // …and how long until the deck started it
  soundedAt = 0; // when its first unit was first audible (the page says it): a talk-over comes after this
  private deck: DeckPort;
  constructor(deck: DeckPort) {
    this.deck = deck;
  }

  /** units of this reply handed to the deck so far: more than 0 = the owner has been (or is being) given its voice */
  unitCount(): number {
    return this.spokenLog.length;
  }

  /** one of its units is on the deck now (playing, paused or loading) */
  onDeck(): boolean {
    return !this.dead && this.playing;
  }

  /** a reply is in progress here: sentences were taken, and it is not over */
  active(): boolean {
    return !this.dead && (this.started || this.open.length > 0 || this.queue.length > 0 || this.said !== '');
  }
  /** The words said so far across all its units, for the agent's echo stripping (deck_state): the speech
   *  recognition of a unit comes back 8–15 s after the unit, when later units are already playing — the
   *  agent must still know those words are the phone's own voice. The latest words, within the RPC's size. */
  echoText(): string {
    return this.spokenLog.join(' ').slice(-3900);
  }
  /** it still has something to say or is waiting for its end (the mic must not be handed back yet) */
  busy(): boolean {
    if (this.dead) return false;
    if (!this.active()) return false;
    return !this.finished || this.playing || this.queue.length > 0 || this.open.length > 0;
  }
  /** R1231-27: every sentence that came was said and the deck is done with them, but the finished reply was never
   *  matched (the page missed that the run ended). Nothing of it is being said: it does not hold the next turn. */
  saidOut(): boolean {
    return !this.dead && this.started && !this.finished && !this.playing && !this.queue.length && !this.open.length;
  }
  /** the early reply has said everything of the finished reply */
  complete(): boolean {
    return this.finished && !this.busy();
  }

  reset(): void {
    this.turn = '';
    this.said = '';
    this.started = this.agentDone = this.finished = this.dead = this.playing = this.frozen = false;
    this.boundTime = 0;
    this.queue = [];
    this.open = [];
    this.nextSeq = 1;
    this.spokenLog = [];
    this.later.clear();
    this.firstAt = this.firstSoundMs = this.soundedAt = 0;
  }

  /** the owner's stop, a failure, another voice taking the deck, leaving hands-free: nothing more of it is said */
  cancel(why: string): void {
    if (!this.active() && !this.finished) return;
    this.deck.log(`early speech: cancelled (${why})`);
    this.dead = true;
    this.queue = [];
    this.open = [];
    this.playing = false;
    this.frozen = false;
    this.deck.changed();
  }

  /** one `reply_early` RPC. Returns false when it was refused (another reply is still being said). */
  feed(turn: string, seq: number, text: string, done: boolean): boolean {
    if (this.turn && turn !== this.turn) {
      // a new turn: the last early reply must be over (said, or dead) — else this one waits for the full path.
      // The brain answers one turn at a time: a sentence of this one means the last one's run is over
      if (this.busy() && !this.saidOut()) return false;
      this.reset();
    }
    if (!this.turn) this.turn = turn;
    if (this.dead || this.finished) return true; // late sentences of a reply already handled: nothing to add
    this.later.set(seq, { text, done });
    while (this.later.has(this.nextSeq)) {
      const it = this.later.get(this.nextSeq)!;
      this.later.delete(this.nextSeq);
      this.nextSeq++;
      if (it.done) this.agentDone = true;
      else if (it.text.trim()) this.take(it.text.trim());
    }
    this.pump();
    this.deck.changed();
    return true;
  }

  private take(sentence: string): void {
    if (!this.firstAt) this.firstAt = Date.now();
    this.said = this.said ? `${this.said} ${sentence}` : sentence;
    this.open.push(sentence);
  }

  /** freeze what is open into a unit (shaped once; a unit with nothing to say is dropped) */
  private freeze(): void {
    if (!this.open.length) return;
    const raw = this.open.join(' ');
    this.open = [];
    const sh = shape(raw);
    if (sh.text) this.queue.push({ text: raw });
  }

  /** the deck is free: say the next unit. While one plays, the next is frozen and prefetched. */
  pump(): void {
    if (this.dead) return;
    if (!this.playing) {
      this.freeze();
      const u = this.queue.shift();
      this.frozen = false;
      if (u) {
        this.playing = true;
        this.starting = true;
        let ok = false;
        try {
          ok = this.deck.speak(u);
        } finally {
          this.starting = false;
        }
        if (ok) this.spokenLog.push(u.cues ? u.text : shape(u.text).text);
        if (!ok) this.playing = false;
        else if (!this.started) {
          this.started = true;
          if (this.firstAt) this.firstSoundMs = Date.now() - this.firstAt;
          this.deck.log(`early speech: first unit handed to the voice ${this.firstSoundMs} ms after the first sentence`);
        }
        if (!ok) return this.pump();
      }
    }
    if (this.playing && !this.frozen) {
      this.freeze();
      const head = this.queue[0];
      if (head) {
        this.frozen = true;
        this.deck.prefetch(head);
      }
    }
  }

  /** the deck's unit ended: naturally (more follows) or not (a stop / failure: the reply is over) */
  deckEnded(natural: boolean): void {
    if (!this.playing || this.starting) return;
    this.playing = false;
    if (!natural) this.cancel('the speech was stopped');
    else this.pump();
    this.deck.changed();
  }

  /** how the finished reply `finalRaw` would match what was said — without taking it. `none` is what the last
   *  turn's reply looks like while this turn's has not landed yet: the page waits a little before it takes it. */
  peek(finalRaw: string): Rest['how'] {
    return restAfter(this.said, finalRaw).how;
  }

  /** The finished reply is in: say what it holds beyond the sentences already taken. */
  finish(finalRaw: string, time = 0): Rest | null {
    if (this.dead || this.finished) return null;
    this.boundTime = time;
    const r = restAfter(this.said, finalRaw);
    this.finished = true;
    this.deck.log(`early speech: the finished reply matched by ${r.how}; ${r.text ? r.text.length + ' chars left to say' : 'nothing left'}`);
    if (r.text) {
      this.freeze(); // the open sentences stay ahead of the rest, in order
      this.queue.push({ text: r.text, cues: r.cues });
    }
    // the sentences that never arrived over the RPC are in `r` already; later ones are ignored (finished)
    this.pump();
    this.deck.changed();
    return r;
  }
}
