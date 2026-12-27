/** Streaming TTS deck: ONE continuous generation per message on the Mac
 *  (raw PCM stream) — the voice is physically constant, no chunk boundaries.
 *
 *  Playback through native <audio> elements (phones suspend WebAudio in the
 *  background; the media pipeline keeps playing). Received PCM is wrapped
 *  into ~6s WAV blobs played as a DOUBLE-BUFFERED playlist: while piece N
 *  plays, piece N+1 is preloaded on the second element — the swap at the
 *  boundary is instant instead of leaving an audible gap. All pieces are
 *  kept so seek works forwards AND backwards. */

export type SpeechPhase = 'idle' | 'loading' | 'playing' | 'paused';
export type SpeechState = {
  phase: SpeechPhase;
  /** played position, 0..1 of the estimated total */
  progress: number;
  /** played position, seconds */
  positionSec: number;
  /** received (synthesized) audio, seconds */
  receivedSec: number;
  /** rough total estimate, seconds (text-length based) */
  totalEstSec: number;
  rate: number;
  /** a reply could not be spoken (the speech server is missing or silent): said once, in text, then gone */
  failed?: boolean;
  /** the feeling in force at the playing position (the reply's feel plan, lib/feel-plan.ts):
   *  null = no plan, today's look */
  emo: string | null;
  mood: string | null;
  stance: string | null;
  /** duplex 12-17: the reply is synthesized but HELD — the owner's turn is open, nothing plays
   *  until releaseSpeech() (phase stays 'loading': the card says synthesizing, then, once `ready`,
   *  "has something to say") */
  held?: boolean;
  /** held, and the first audio is in: the reply could play this instant */
  ready?: boolean;
  /** the first audio is in and the reply waits for him to stop talking (the quiet gate) */
  waiting?: boolean;
};

/** when this speech's first audio really began (0 = not yet: loading, held, or nothing on the deck). His words
 *  count as said OVER a reply only when he made a sound after this */
let soundedAt = 0;
const soundedSubs = new Set<(at: number) => void>();
export function speechSoundedAt(): number {
  return soundedAt;
}
export function onSpeechSounded(f: (at: number) => void): () => void {
  soundedSubs.add(f);
  return () => {
    soundedSubs.delete(f);
  };
}

/** ECHO LEDGER (pwa-flow-fix, 11-03): the phone's own voice, on record.
 *  While the deck speaks (hands-free) the mic is hot for keywords, so the
 *  agent hears OUR reply too — a transcribed segment that matches the
 *  spoken text is the phone hearing itself, never the user. startSpeech
 *  records what goes out; isEchoTranscript() answers the match question. */
let spokenText = '';
let spokenAt = 0; // epoch ms the stream STARTED
const ECHO_WINDOW_MS = 20_000; // STT of a long reply can land well after it ended

/** The text currently/recently spoken and when its stream started. */
export function lastSpoken(): { text: string; at: number } {
  return { text: spokenText, at: spokenAt };
}

/** ECHO SCOPE (hf-fix, 11-04): only text NOT YET PLAYED is live echo
 *  evidence. The moment a piece finishes playing, its words are history —
 *  the user repeating them is a real turn, never an echo (the R1 red:
 *  whole-buffer overlap discarded real user speech that echoed the reply).
 *  Advances through the playlist as pieces complete; cleared with the deck. */
let spokenPlayedChars = 0; // chars of `spokenText` already out of the speakers

function spokenLiveText(): string {
  const t = spokenText.slice(Math.min(spokenPlayedChars, spokenText.length));
  return t.trim();
}

function markSpokenPlayed(seconds: number): void {
  if (!spokenText) return;
  const chars = Math.round(seconds / SEC_PER_CHAR);
  if (chars > spokenPlayedChars) {
    spokenPlayedChars = Math.min(chars, spokenText.length);
  }
}

function clearSpokenLedger(): void {
  spokenText = '';
  spokenPlayedChars = 0;
}

function echoNorm(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/(over and out|over)\s*$/g, ' ') // the commit keyword rides any buffer
    .replace(/[^a-zà-öø-ÿœ0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** True when `s` looks like a transcription of what the phone itself is
 *  saying NOW: token overlap ≥ 0.6 (either direction) against the UNPLAYED
 *  tail of the spoken text, inside the echo window. Played-out words are not
 *  evidence — the mic hearing them again is the user, never the phone. */
export function isEchoTranscript(s: string): boolean {
  if (!spokenText || !s) return false;
  if (held) return false; // a held reply makes no sound: nothing the mic hears is its echo
  const now = Date.now();
  if (spokenAt && now - spokenAt > ECHO_WINDOW_MS) return false;
  const live = spokenLiveText();
  if (!live) return false; // everything spoken has already played — no echo possible
  const a = echoNorm(s);
  const b = echoNorm(live);
  if (!a.length || !b.length) return false;
  const setB = new Set(b);
  const hits = a.filter((t) => setB.has(t)).length;
  const ratio = Math.max(hits / a.length, a.length >= 3 ? hits / b.length : 0);
  return ratio >= 0.6;
}

let playFailHandler: (() => void) | null = null;
/** The page registers how to hand the mic back when audio.play() is rejected. */
export function setPlayFailHandler(f: (() => void) | null): void {
  playFailHandler = f;
}

// the stream's own rate (X-Sample-Rate): 24 kHz from the Mac's Kokoro, 16 kHz from the box's
// bifrost-voice (piper) — a fixed 24000 played those replies 1.5× fast and high
let SAMPLE_RATE = 24000;
const PIECE_SEC = 10; // wav blob length for the playlist
const SEC_PER_CHAR = 0.075;

/** THE VOICE'S OWN PACE (voice cursor): seconds per character measured on this device's finished replies,
 *  per language (localStorage oz-tts-spc), so an estimate made before a reply's length is known (the
 *  caption and the moods of a reply in one piece, an old door) starts from the real voice, not a guess.
 *  A root that speaks in a voice somebody chose has a pace of its own (`en@<root>`): a slow voice there must not
 *  move home's captions. */
const paceKey = (lang: string, root: string) => `${lang}@${root}`;
function voicePace(lang: string, root = ''): number {
  try {
    const all = JSON.parse(localStorage.getItem('oz-tts-spc') || '{}') as Record<string, unknown>;
    const ok = (v: number) => v >= 0.03 && v <= 0.2;
    const own = Number(all[paceKey(lang, root)]);
    const v = ok(own) ? own : Number(all[lang]);
    return ok(v) ? v : SEC_PER_CHAR;
  } catch {
    return SEC_PER_CHAR;
  }
}
/** this root's reply came in today's voice: a pace learned from a voice it had no longer counts */
function forgetPace(lang: string, root: string): void {
  try {
    const all = JSON.parse(localStorage.getItem('oz-tts-spc') || '{}') as Record<string, number>;
    if (!(paceKey(lang, root) in all)) return;
    delete all[paceKey(lang, root)];
    localStorage.setItem('oz-tts-spc', JSON.stringify(all));
  } catch {
    /* private mode */
  }
}
function learnPace(lang: string, sec: number, chars: number): void {
  if (chars < 80 || !(sec > 0)) return; // a short reply's pauses weigh too much
  try {
    const all = JSON.parse(localStorage.getItem('oz-tts-spc') || '{}') as Record<string, number>;
    const now = sec / chars;
    if (now < 0.04 || now > 0.15) return; // not speech at a human pace (a cut stream): not learned
    const was = Number(all[lang]);
    all[lang] = +(was >= 0.03 && was <= 0.2 ? was * 0.5 + now * 0.5 : now).toFixed(5);
    localStorage.setItem('oz-tts-spc', JSON.stringify(all));
  } catch {
    /* private mode */
  }
}

function initialRate(): number {
  // spoken replies default to the last rate the user chose (survives reloads)
  try {
    const r = Number(localStorage.getItem('oz-tts-rate'));
    return r > 0 ? r : 1;
  } catch {
    return 1;
  }
}

let state: SpeechState = {
  phase: 'idle',
  progress: 0,
  positionSec: 0,
  receivedSec: 0,
  totalEstSec: 0,
  rate: initialRate(),
  emo: null,
  mood: null,
  stance: null,
};
const subs = new Set<() => void>();
import { wornVoiceBody } from '@/lib/skin/worn';
import { cachedSessionRoot } from '@/lib/worlds';
import { type TtsBody, ttsStream } from '@/lib/voice-tts';
import { QUIET_CAP_MS } from '@/lib/quiet-gate';
import { readConv } from '@/lib/conv';
import { PieceCuts } from '@/lib/first-piece';
import { diagEvent } from '@/lib/diag';
import { stripMarkers } from '@/lib/tree-first';
import { buildSpeechRequest, SPEECH_MAX_CHARS } from '@/lib/speech-request';
import { type Cue } from '@/lib/feel-plan';
import { moodQueue } from '@/lib/skin/mood-queue';
import type { MouthShape } from '@/lib/skin/contract/snapshot';
import { SHUT, estimateItems, mouthAt, mouthLevels, mouthShaper } from '@/lib/skin/mood-sources';
import { FrameDecoder, FRAMING } from '@/lib/tts-frames';
import { SpeechMarks, VoiceMap, type Span } from '@/lib/speech-marks';
function set(patch: Partial<SpeechState>) {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
}
export function subscribeSpeech(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}
/** EARLY-START SPEECH (12-23): a unit on the deck ended — `natural` when its audio played to the end, else
 *  it was stopped, replaced or failed. Fired once per speech, after the deck is idle. */
const endSubs = new Set<(natural: boolean) => void>();
export function onSpeechEnd(f: (natural: boolean) => void): () => void {
  endSubs.add(f);
  return () => void endSubs.delete(f);
}
let endNatural = false; // set by the natural ends below, read (and cleared) by stopSpeech
/** The deck is (about to be) heard: playing, or loading to play. A held reply and a paused one make
 *  no sound — what the agent calls "the deck speaks" (deck_state), so the owner's words over them
 *  count as theirs. */
export function deckAudible(): boolean {
  return state.phase === 'playing' || (state.phase === 'loading' && !state.held);
}
export function getSpeech(): SpeechState {
  return state;
}
/** SSR-safe snapshot — useSyncExternalStore needs a getServerSnapshot or the
 *  server render of the session page throws (every direct URL load → 500). */
const SERVER_SPEECH: SpeechState = {
  phase: 'idle',
  progress: 0,
  positionSec: 0,
  receivedSec: 0,
  totalEstSec: 0,
  rate: 1,
  emo: null,
  mood: null,
  stance: null,
};
export function getSpeechServer(): SpeechState {
  return SERVER_SPEECH;
}

/** THE CAPTION (voice cursor, 12-07): the sentence being said and its lit word, on the playing audio's
 *  clock. Its own tiny store, written from the deck's animation-frame loop only when the word changes,
 *  so a subscriber (the card's caption) re-renders per word and the session page not at all. */
/** `word` null = the sentence ahead, nothing heard yet (the reply's lead-in before its first word) */
export type Caption = { text: string; sentence: Span; word: Span | null; /** media seconds it was read at */ at: number };
let caption: Caption | null = null;
const capSubs = new Set<() => void>();
export function subscribeCaption(f: () => void): () => void {
  capSubs.add(f);
  return () => void capSubs.delete(f);
}
export function getCaption(): Caption | null {
  return caption;
}
export function getCaptionServer(): Caption | null {
  return null;
}
function setCaption(c: Caption | null): void {
  if (c === caption) return;
  caption = c;
  capSubs.forEach((f) => {
    try {
      f();
    } catch (e) {
      console.warn('caption subscriber failed:', String(e)); // a view never stops the deck's loop
    }
  });
}

let els: [HTMLAudioElement, HTMLAudioElement] | null = null;
let activeEl = 0; // which element is (or will be) playing the current piece
let abort: AbortController | null = null;
// first-audio watchdog: the Mac accepting the stream but never delivering
// audio left the deck in 'synthesizing…' forever (live 09-30 session test-hf:
// POST 200 in 443ms, zero bytes, no first-audio log) — and hands-free held
// the mic hostage until the user fled the page
let stallTimer: ReturnType<typeof setTimeout> | null = null;
let gen = 0;
let failedTimer: ReturnType<typeof setTimeout> | null = null;
let msgLang: 'fr' | 'en' = 'fr';
let curSlug = '';
let curRoot = ''; // the root that speaks ('' = home): read once per reply, so a page that moves on changes no voice
let curSample = ''; // "hear it": this voice, this line

type Piece = { url: string; startSample: number; samples: number; levels?: Float32Array; shapeAt?: (t: number) => MouthShape };
let pieces: Piece[] = []; // every piece, in order — kept for seeks
let curIdx = -1; // piece loaded in the active element
let userPaused = false;
let held = false; // startSpeech({hold}) — synthesize now, play on releaseSpeech()
let gated = false; // startSpeech({gated}) — ask the play gate when the first audio is ready (the owner may have opened their turn while it was being made)
let playGate: (() => boolean) | null = null;
/** The page's "is the owner's turn open?" — asked once per gated speech, the moment its first audio could play */
export function setPlayGate(f: (() => boolean) | null): void {
  playGate = f;
}
/** S2 (lib/quiet-gate.ts): ms a reply that wants to start now must still wait for the owner's last sound to be
 *  0.4 s old. null = no gate. Asked at a reply's start (startSpeech / releaseSpeech), and `again` when that wait is
 *  over: he may still be speaking. */
let quietGate: ((again: boolean) => number) | null = null;
let quietPending = false;
let quietTimer: ReturnType<typeof setTimeout> | null = null; // the reply is waiting for him: nothing else starts it
let auto = false; // the page chose to start this speech (startSpeech({gated})): the play gate still counts after a wait
export function setQuietGate(f: ((again: boolean) => number) | null): void {
  quietGate = f;
}
/** T4 (new conversation, lib/conv.ts): the reply plays at 30 % while the owner's voice is over it; the agent says when
 *  (RPC `duck`). Any stop, pause-resume or new reply is full volume again. */
export const DUCK_VOLUME = 0.3;
let ducked = false;
function applyVolume(): void {
  if (els) for (const el of els) el.volume = ducked ? DUCK_VOLUME : 1;
}
export function duckSpeech(on: boolean): void {
  if (on && state.phase !== 'playing') return; // nothing is audible: nothing to lower
  if (ducked === on) return;
  ducked = on;
  applyVolume();
}
export function isDucked(): boolean {
  return ducked;
}
/** O4 (slice 2, on hold — lib/slice2.ts): what the reply being said had not said yet — from the start of the sentence it was
 *  cut in (the words of the unit being spoken: an early-start reply's earlier units were said whole). */
export function unsaidRest(): string {
  const text = spokenText;
  if (!text) return '';
  const at = Math.min(spokenPlayedChars, text.length);
  let start = 0;
  const end = /[.!?…]["')\]]*\s+/g;
  for (let m = end.exec(text.slice(0, at)); m; m = end.exec(text.slice(0, at))) start = m.index + m[0].length;
  return text.slice(start).trim();
}
let heldAt: { idx: number; offsetSec: number } | null = null; // where the held reply starts
let pendingFloat: Float32Array | null = null; // received PCM not yet wrapped
let pendingLen = 0;
let totalReceived = 0;
let streamDone = false;
let pendingSkip: number | null = null; // seek target beyond received audio
// FIRST PIECE (the "new" conversation only, decided when a speech starts): the reply plays as soon as its first
// sentence is made (lib/first-piece.ts). `cuts` = the door's marks of a framed reply that can be cut that way
let firstPiece = false;
let cuts: PieceCuts | null = null;
const bySentence = (): boolean => cuts?.bySentence === true;
/** between two sentences with the next one still being made: the deck stays 'playing' — it is a pause in the
 *  speech, so his words pause it, a duck applies and no watch takes it for a stuck deck */
let dry = false;
let dryTimer: ReturnType<typeof setTimeout> | null = null; // no audio at all for FIRST_AUDIO_MS: the stream is dead
let dryAsk: ReturnType<typeof setTimeout> | null = null; // the next sentence is in, and waits for his sound to end
let tickTimer: ReturnType<typeof setInterval> | null = null;
let startedAt = 0;

// ---- the skin's mood queue (lib/skin) and the caption: fed on the PLAYING element's media clock, from
// one animation-frame loop. Tags sit where the Mac's pieces start (framed, exact) or by character share
// of the audio (no frames: corrected when the stream ends); the mouth is the RMS of the PCM we already
// hold. Nothing here touches the audio path.
let cues: Cue[] = []; // this reply's feeling track (charStart on the spoken text)
let skinRaf = 0;
let marks: SpeechMarks | null = null; // this reply's text ↔ audio map (lib/speech-marks.ts)
let voice: VoiceMap | null = null; // where the reply's voice pauses (the cursor holds there)
let framed = false; // this reply's body is v1 frames: PIECE marks exist
let capWord = -2; // the word last shown (-1: the first sentence, nothing heard yet; -2: nothing shown)
// a seek lands when the element has loaded the piece (its currentTime reads 0 until then): until it
// does, the deck's position is the target, so neither the caption nor the mood flicks to the piece start
let seekHold: { el: HTMLAudioElement; sample: number } | null = null;

/** the reply's loudness right now (0..1, RMS of the PCM being played) — a skin reads it each frame */
let mouthNow = 0;
export function mouthLevel(): number {
  return state.phase === 'playing' ? mouthNow : 0;
}

/** the reply's mouth SHAPE right now (contract 1.1 `levels.shape`, lib/skin/mood-sources.ts), worked out only when a skin asks.
 *  null while no reply is heard: the message then carries no shape. */
export function mouthShape(): MouthShape | null {
  if (state.phase !== 'playing') return null;
  const pc = els && curIdx >= 0 ? pieces[curIdx] : null;
  if (dry || !pc?.shapeAt) return SHUT; // between two sentences: the lips are together
  return pc.shapeAt(els![activeEl].currentTime);
}

function skinLoop(): void {
  skinRaf = 0;
  if (state.phase === 'idle') return;
  if (els && curIdx >= 0 && pieces[curIdx]) {
    const el = els[activeEl];
    const pc = pieces[curIdx];
    const sample = seekHold && seekHold.el === el ? seekHold.sample : pc.startSample + el.currentTime * SAMPLE_RATE;
    mouthNow = state.phase === 'playing' && !dry && pc.levels ? mouthAt(pc.levels, el.currentTime) : 0;
    if (cues.length) {
      const t = moodQueue.tick(sample / SAMPLE_RATE);
      moodQueue.setMouth(state.phase === 'playing' && !dry && pc.levels ? mouthAt(pc.levels, el.currentTime) : 0);
      const f = t.lastFired;
      if ((f?.emo ?? null) !== state.emo || (f?.stance ?? null) !== state.stance) {
        set({ emo: f?.emo ?? null, mood: f?.mood ?? null, stance: f?.stance ?? null });
      }
    }
    if (marks) {
      const w = marks.wordAt(sample);
      if (w !== capWord) {
        capWord = w;
        // before the first word is heard: the first sentence, all still to come
        const si = marks.sentenceOfWord(w < 0 && marks.words.length ? 0 : w);
        setCaption(
          si < 0 ? null : { text: marks.text, sentence: marks.sentences[si], word: w < 0 ? null : marks.words[w], at: sample / SAMPLE_RATE }
        );
      }
    }
  }
  if (typeof requestAnimationFrame === 'function') skinRaf = requestAnimationFrame(skinLoop);
}

/** The first look is taken at once, before the page hears "playing": a frame later the figure would already
 *  speak, with a calm face, and only then put on the feeling the reply opens with. */
function startSkin(): void {
  if (!skinRaf && typeof requestAnimationFrame === 'function') skinLoop();
}

/** the cues' places, again, from the marks — the same map the caption uses, so the feeling changes on
 *  the very frame its word lights: exact where a cue's word starts one of the Mac's pieces, else
 *  estimated inside the piece. Unframed (an old door): once the real length is known; until then the
 *  character-share guess made at the start stands. */
function placeMoods(): void {
  if (!cues.length || !marks || (!framed && !streamDone)) return;
  // the feeling a reply opens with is there from its first moment, not from its first sound (a tenth of a second or more later)
  const opens = marks.words[0]?.start ?? 0;
  moodQueue.replaceUnfired(
    marks.cueSamples(cues).map((m) => ({
      at_media_seconds: m.cue.charStart <= opens ? 0 : m.sample / SAMPLE_RATE,
      emo: m.cue.emo,
      stance: m.cue.stance,
      face: m.cue.face,
    }))
  );
}

function stopSkin(): void {
  if (skinRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(skinRaf);
  skinRaf = 0;
  cues = [];
  marks = null;
  voice = null;
  framed = false;
  capWord = -2;
  seekHold = null;
  setCaption(null);
  moodQueue.clear(); // stop, end or barge-in: the brain's own state rules again
}

function setPhase(p: SpeechPhase) {
  if (state.phase !== p) set({ phase: p });
}

/** The voice's language for one reply (the FR or the EN model). Only WORDS count: code,
 *  paths, URLs, numbers and symbols go first. A reply too short to tell — under 8 words, or no
 *  clear majority — speaks the session's language (the last reply here long enough to tell),
 *  else the person's own (the door's answer, else the phone's). voice-fixes 11-14: "On it →
 *  notes-api." went to the French voice — "on" alone outvoted nothing. Words both languages use
 *  (on, en, y, son, sa, plus, ce, a) are never evidence. */
const FR_WORDS = new Set(
  'le la les un une des du et est que qui pour avec dans pas vous je sur au aux cette mais tout tous par comme il elle nous ses ne se déjà très alors donc corriger corrigé déployer déployé tester testé changer changé voix faut était peux veux vais voilà merci parce pendant depuis encore aussi besoin oui non fait fini bien'.split(' ')
);
const EN_WORDS = new Set(
  'the and is are you for with this that have not was from but they will can what when how should would there then again it its i i\'ve i\'ll i\'m your done to of in my me we our be been has had did does just now'.split(' ')
);
const langBySlug = new Map<string, 'fr' | 'en'>();

function personLang(): 'fr' | 'en' {
  try {
    const p = JSON.parse(localStorage.getItem('bifrost-onboard') || '{}') as { lang?: string };
    if (p.lang === 'fr' || p.lang === 'en') return p.lang;
  } catch {
    /* private mode */
  }
  return typeof navigator !== 'undefined' && /^fr/i.test(navigator.language || '') ? 'fr' : 'en';
}

export function detectLang(s: string, slug = ''): 'fr' | 'en' {
  const words = (
    s
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\S*[/\\]\S*/g, ' ') // paths
      .replace(/\S+\.(py|ts|tsx|js|json|md|csv|txt|sh|rs|html|css|toml|yaml|yml)\b/gi, ' ')
      .toLowerCase()
      .match(/\p{L}+(?:['’]\p{L}+)?/gu) || []
  ).map((w) => w.replace('’', "'"));
  let fr = 0;
  let en = 0;
  for (const w of words) {
    if (FR_WORDS.has(w) || /[àâçéèêëîïôùûüœ]/.test(w)) fr++;
    else if (EN_WORDS.has(w)) en++;
  }
  const fallback = langBySlug.get(slug) || personLang();
  if (words.length < 8) return fallback;
  const lang = fr >= 2 && fr > en * 1.5 ? 'fr' : en >= 2 && en > fr * 1.5 ? 'en' : null;
  if (!lang) return fallback;
  langBySlug.set(slug, lang); // the session's language, for its next short reply
  return lang;
}

function ensureEls(): [HTMLAudioElement, HTMLAudioElement] {
  if (!els) {
    const make = (): HTMLAudioElement => {
      const a = new Audio();
      a.preload = 'auto';
      (a as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      a.addEventListener('ended', () => onPieceEnded(a));
      a.addEventListener('pause', () => onForeignPause(a));
      a.volume = ducked ? DUCK_VOLUME : 1;
      return a;
    };
    els = [make(), make()];
  }
  return els;
}

/** A REPLY THAT GOES SILENT (voice-fixes 11-14): the browser itself paused the playing piece —
 *  no pause button, no voice command, not its end (the rig caught it 0.5 s and 5.6 s into a
 *  reply; a phone does it on an audio-focus or route change). The deck still said "speaking",
 *  so hands-free waited on it for minutes. It plays on; when it cannot (or keeps being paused),
 *  the deck closes and the page gets its mic back — never a silent "speaking". */
let foreignPauses = 0;
function onForeignPause(el: HTMLAudioElement): void {
  if (!els || el !== els[activeEl] || el.ended || userPaused || state.phase !== 'playing') return;
  const myGen = gen;
  setTimeout(() => {
    if (gen !== myGen || !els || el !== els[activeEl] || !el.paused || el.ended || userPaused) return;
    if (state.phase !== 'playing') return;
    foreignPauses++;
    diagEvent('tts', `the reply's audio was paused by the browser at ${el.currentTime.toFixed(1)}s — playing on (${foreignPauses})`);
    if (foreignPauses > 3) {
      stopSpeech();
      playFailHandler?.();
      return;
    }
    void el.play().catch((e) => {
      console.warn('tts resume after a foreign pause failed:', String(e));
      stopSpeech();
      playFailHandler?.();
    });
  }, 300);
}

function onPieceEnded(el: HTMLAudioElement): void {
  if (el !== els![activeEl]) return; // idle twin ended prematurely — ignore
  markSpokenPlayed(pieces[curIdx].startSample + pieces[curIdx].samples); // echo scope advances
  const nextIdx = curIdx + 1;
  if (nextIdx < pieces.length) {
    activeEl = 1 - activeEl;
    const el2 = els![activeEl];
    // the next wav can have come after the twin was last filled (a slow voice): it would say an old piece again
    if (el2.getAttribute('src') !== pieces[nextIdx].url) el2.src = pieces[nextIdx].url;
    el2.playbackRate = state.rate;
    if (!userPaused) {
      void el2.play().catch((e) => console.warn('tts swap play failed:', String(e)));
    }
    curIdx = nextIdx;
    tick();
    // refill the idle twin with the piece after the next — UNCONDITIONALLY:
    // the twin still holds its previous piece's src, and playing it again is
    // what made audio restart from the beginning at the 20s boundary
    if (pieces[curIdx + 1]) {
      els![1 - activeEl].src = pieces[curIdx + 1].url;
    }
  } else if (streamDone) {
    // user paused right at the natural end → keep the deck open, paused
    if (userPaused) setPhase('paused');
    else {
      endNatural = true;
      stopSpeech(); // natural end
    }
  } else if (bySentence() && pendingSkip === null) {
    diagEvent('tts', 'between two sentences: the next one is still being made');
    goDry(); // enqueue() resumes playback
  } else {
    diagEvent('tts', 'boundary stall: stream lagging behind playback');
    setPhase('loading'); // stream lagging — enqueue() resumes playback
  }
}

function goDry(): void {
  endDry();
  dry = true;
  armDry();
}

function armDry(): void {
  if (dryTimer) clearTimeout(dryTimer);
  const myGen = gen;
  dryTimer = setTimeout(() => {
    if (gen !== myGen || !dry || state.phase !== 'playing') return;
    console.warn(`tts: nothing more after ${FIRST_AUDIO_MS}ms — giving up`); // diag
    giveUp();
  }, FIRST_AUDIO_MS);
}

function endDry(): void {
  dry = false;
  if (dryTimer) clearTimeout(dryTimer);
  if (dryAsk) clearTimeout(dryAsk);
  dryTimer = dryAsk = null;
}

/** the next sentence is in after a dry gap. Like a later unit of an early reply: one ask of the quiet gate */
function resumeDry(idx: number): void {
  if (dryAsk) return;
  const wait = userPaused ? 0 : (quietGate?.(false) ?? 0);
  if (wait > 0) {
    const myGen = gen;
    dryAsk = setTimeout(() => {
      dryAsk = null;
      if (gen === myGen && dry) playPiece(idx);
    }, wait);
    return;
  }
  playPiece(idx);
}

/** first piece: a seek past what had been cut. It plays when the wav that holds it is in; the stream over,
 *  what lies past the end is the end. True = the seek decides what plays next. */
function settleSkip(): boolean {
  const skip = pendingSkip;
  if (skip === null) return false;
  let at = pieces.findIndex((p) => skip >= p.startSample && skip < p.startSample + p.samples);
  if (at < 0) {
    if (!streamDone || !pieces.length) return true;
    at = pieces.length - 1;
  }
  pendingSkip = null;
  playPiece(at, Math.max(0, Math.min(skip - pieces[at].startSample, pieces[at].samples)) / SAMPLE_RATE);
  return true;
}

function tick(): void {
  if (state.phase === 'idle') return;
  if (curIdx >= 0 && pieces[curIdx] && els) {
    const el = els[activeEl];
    const posSec = (pieces[curIdx].startSample + el.currentTime * SAMPLE_RATE) / SAMPLE_RATE;
    markSpokenPlayed(posSec); // echo scope advances with playback, not just piece ends
    set({
      positionSec: posSec,
      progress: Math.min(1, posSec / Math.max(state.totalEstSec, 0.5)),
    });
  }
}

/** S2: the reply's audio is in and he made a sound just now. It waits `first` ms, then as long as his VOICE goes on
 *  (the replay's s04: he was saying his next message while this one loaded), QUIET_CAP_MS at most. A turn of his that
 *  opened meanwhile holds it, like a reply whose first audio comes in an open turn. */
function waitForHim(idx: number, offsetSec: number, first: number): void {
  const myGen = gen;
  const t0 = Date.now();
  let extended = false;
  diagEvent('voice', `quiet gate: the reply starts ${first} ms from now (0.4 s after your last sound)`);
  endWait(); // (and the stall watch: audio that is in and waiting for him is not a stall)
  if (stallTimer) {
    clearTimeout(stallTimer);
    stallTimer = null;
  }
  const again = () => {
    if (gen !== myGen) return;
    const more = quietGate?.(true) ?? 0;
    const left = t0 + QUIET_CAP_MS - Date.now();
    if (more > 0 && left > 0) {
      extended = true;
      quietTimer = setTimeout(again, Math.min(more, left));
      return;
    }
    if (extended) diagEvent('voice', `quiet gate: the reply waited ${Date.now() - t0} ms in all — ${more > 0 ? 'still a voice, it starts anyway' : 'you went on speaking'}`);
    endWait();
    armStall(myGen);
    if (auto && playGate?.()) {
      held = true;
      heldAt = { idx, offsetSec };
      set({ held: true, ready: true });
      return;
    }
    playPiece(idx, offsetSec);
  };
  quietTimer = setTimeout(again, first);
  set({ waiting: true });
}

/** the wait is over, or nothing it was for is left */
function endWait(): void {
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = null;
  if (state.waiting) set({ waiting: false });
}

function playPiece(idx: number, offsetSec = 0): void {
  if (!held && gated && curIdx < 0) {
    gated = false; // asked once
    if (playGate?.()) {
      held = true;
      set({ held: true, ready: false });
    }
  }
  if (held) {
    // the owner's turn is open: the audio is in, nothing plays (the first call keeps its place)
    if (!heldAt) {
      heldAt = { idx, offsetSec };
      set({ ready: true });
    }
    return;
  }
  // (a later piece, or the stream's end, asks to start a reply that is still waiting for him: not yet)
  if (quietTimer && curIdx < 0) return;
  if (quietPending && quietGate && curIdx < 0) {
    // S2: a reply never steps on the owner's words
    quietPending = false;
    const wait = quietGate(false);
    if (wait > 0) {
      waitForHim(idx, offsetSec, wait);
      return;
    }
  }
  const myGen = gen; // a play() settles later: by then another line may own the deck
  const [e0, e1] = ensureEls();
  activeEl = 0;
  const piece = pieces[idx];
  curIdx = idx;
  endDry();
  e0.src = piece.url;
  e0.playbackRate = state.rate;
  e1.removeAttribute('src'); // clear the twin
  seekHold = null;
  if (offsetSec > 0) {
    const hold = { el: e0, sample: piece.startSample + offsetSec * SAMPLE_RATE };
    seekHold = hold;
    const onMeta = () => {
      try {
        e0.currentTime = offsetSec;
      } catch {
        /* not seekable yet */
      }
      if (seekHold === hold) seekHold = null;
      e0.removeEventListener('loadedmetadata', onMeta);
    };
    e0.addEventListener('loadedmetadata', onMeta);
  }
  if (userPaused) {
    setPhase('paused');
    return;
  }
  void e0.play().then(() => {
    if (gen !== myGen) return; // this speech was stopped meanwhile
    startSkin();
    if (!soundedAt) {
      soundedAt = Date.now();
      soundedSubs.forEach((f) => f(soundedAt));
    }
    if (state.phase === 'loading') {
      setPhase('playing');
      if (startedAt) {
        console.warn(`tts: first audio in ${Date.now() - startedAt}ms`);
        startedAt = 0;
        if (stallTimer) {
          clearTimeout(stallTimer);
          stallTimer = null;
        }
      }
    }
    if (pieces[idx + 1]) e1.src = pieces[idx + 1].url; // preload next
  }).catch((e) => {
    // a stopped speech's play() rejects too ("interrupted by a call to pause()") — when a new line
    // started right over it (two voice notices in a row), stopping here killed the NEW one
    if (gen !== myGen) return;
    console.warn('tts audio play failed:', String(e)); // diag
    // a rejected play() (NotAllowedError…) is not a user pause: 'paused' here
    // strands the deck + mic hostage forever — close it and tell the page
    stopSpeech();
    playFailHandler?.();
  });
}


function wavBlob(f32: Float32Array, len: number): Blob {
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const wstr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  wstr(0, 'RIFF');
  v.setUint32(4, 36 + len * 2, true);
  wstr(8, 'WAVE');
  wstr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  wstr(36, 'data');
  v.setUint32(40, len * 2, true);
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    v.setInt16(44 + i * 2, s * 32767, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function enqueuePiece(startSample: number, len: number): void {
  const url = URL.createObjectURL(wavBlob(pendingFloat!, len));
  const pcm = pendingFloat!.subarray(0, len);
  pieces.push({ url, startSample, samples: len, levels: mouthLevels(pcm, SAMPLE_RATE), shapeAt: mouthShaper(pcm, SAMPLE_RATE) });
  const idx = pieces.length - 1;
  // start playback if the player is waiting for this piece — but prebuffer
  // TWO pieces (20s of audio) first: the stream synths 3× faster than
  // playback, so this only delays the start ~2s while absorbing network
  // hiccups that would otherwise break playback at an early boundary
  // first piece: a wav ends with a sentence, so one is enough to start
  const initialReady = curIdx < 0 && (pieces.length >= (bySentence() ? 1 : 2) || streamDone);
  if (bySentence()) {
    if (settleSkip()) return;
    if (curIdx >= 0) {
      // only a gap is resumed here: a piece that just ended chains by its own 'ended' (never a skip over one)
      if (idx !== curIdx + 1 || !els) return;
      if (dry) resumeDry(idx);
      else if (state.phase === 'loading' && els[activeEl].ended) playPiece(idx); // a seek that overshot the end
      else els[1 - activeEl].src = url; // the twin, ready for the swap
      return;
    }
  }
  const stalledAtBoundary = curIdx >= 0 && idx === curIdx + 1 && state.phase === 'loading';
  const continuationWhileEnded =
    curIdx >= 0 && els !== null && els[activeEl].ended;
  if (initialReady || stalledAtBoundary || continuationWhileEnded) {
    // ALWAYS start the chain at the FIRST piece (the beginning of the text) —
    // starting at idx (the latest enqueued) made playback jump to ~12s on open
    const startIdx = curIdx < 0 ? 0 : idx;
    let offsetSec = 0;
    if (pendingSkip !== null && pendingSkip > pieces[startIdx].startSample) {
      offsetSec = (pendingSkip - pieces[startIdx].startSample) / SAMPLE_RATE;
      pendingSkip = null;
    }
    playPiece(startIdx, offsetSec);
  }
}

function maybeFinish(): void {
  if (streamDone && curIdx >= pieces.length - 1 && state.phase !== 'idle') {
    // only finish when the last piece ACTUALLY finished playing. A short
    // reply's stream completes while the first play() is still starting —
    // stopping here pauses an element mid-play-start and the play() promise
    // rejects with AbortError (the reply is murdered before a single sample).
    // The natural 'ended' event → onPieceEnded → stopSpeech() finishes it.
    const el = els?.[activeEl];
    if (!el || el.ended) {
      endNatural = true;
      stopSpeech();
    }
  }
}

/** Position in absolute samples. */
function positionSamples(): number {
  if (curIdx >= 0 && pieces[curIdx] && els) {
    return pieces[curIdx].startSample + Math.round(els[activeEl].currentTime * SAMPLE_RATE);
  }
  return Math.round(state.positionSec * SAMPLE_RATE);
}

/** one request to the speech door, whichever road it takes */
const speechAsk = (text: string, lang: 'fr' | 'en', root: string, sample = ''): TtsBody => ({
  text,
  lang,
  frames: true,
  ...(sample ? { sample } : wornVoiceBody()),
  ...(root ? { root } : {}),
});

async function run(text: string, myGen: number, pre: { res: Promise<Response>; ac: AbortController } | null = null): Promise<void> {
  // any stream failure must land in stopSpeech, never strand 'loading':
  // the route holds the connection up to 10 min, a mid-stream death
  // otherwise looked exactly like the eternal "synthesizing…" of 09-30
  try {
    // over the trunk the reply's sound rides the voice room (lib/voice-tts.ts), else https. The deck
    // always asks for piece marks (the words only: the feeling track stays here); an old door or
    // agent ignores the ask and answers raw PCM, as before.
    const [lang, root, sample] = [msgLang, curRoot, curSample];
    const ask = speechAsk(text, lang, root, sample);
    let res: Response;
    if (pre) {
      // asked for ahead (prefetchSpeech): this speech's own abort ends that request too; a failed one is asked again
      const sig = abort!.signal;
      sig.addEventListener('abort', () => pre.ac.abort(), { once: true });
      res = await pre.res.catch(() => ttsStream(ask, sig));
    } else {
      res = await ttsStream(ask, abort!.signal);
    }
    if (gen !== myGen) return;
    if (!res.ok) throw new Error(`tts ${res.status}: ${(await res.text()).slice(0, 120)}`);
    SAMPLE_RATE = Number(res.headers.get('X-Sample-Rate')) || 24000;
    const decoder = res.headers.get('X-Tts-Framing') === FRAMING ? new FrameDecoder() : null;
    framed = !!decoder;
    const chosen = !!res.headers.get('X-Tts-Voice');
    if (!chosen) forgetPace(lang, root);
    marks = new SpeechMarks(text, { samplesPerChar: voicePace(lang, root) * SAMPLE_RATE });
    cuts = firstPiece && decoder ? new PieceCuts(text) : null;
    voice = new VoiceMap(SAMPLE_RATE);
    marks.setVoice(voice);
    const reader = res.body!.getReader();
    let carry = new Uint8Array(0);
    const feed = (value: Uint8Array) => {
      const all = new Uint8Array(carry.length + value.length);
      all.set(carry);
      all.set(value, carry.length);
      const usable = all.length - (all.length % 2);
      carry = all.slice(usable);
      const int16 = new Int16Array(all.buffer, 0, usable / 2);
      if (int16.length) appendPcm(int16, myGen);
    };
    let moved = 0; // PIECE samples that disagreed with the PCM counted here (diag)
    while (true) {
      const { done, value } = await reader.read();
      if (gen !== myGen) return;
      if (done) break;
      if (!decoder) {
        feed(value);
        continue;
      }
      for (const f of decoder.push(value)) {
        if (gen !== myGen) return;
        if (f.type === 'pcm') {
          feed(f.data);
          continue;
        }
        if (f.piece.sample !== totalReceived) moved++;
        if (marks.addPiece(f.piece)) placeMoods();
        cuts?.add(f.piece, totalReceived);
        cutSentences(); // this mark says the piece before it is all in
      }
    }
    streamDone = true;
    voice?.finish();
    marks.setReceived(totalReceived, true);
    if (!sample) learnPace(chosen ? paceKey(lang, root) : lang, totalReceived / SAMPLE_RATE, text.length);
    placeMoods(); // the real length is known: re-anchor the tags that have not fired
    diagEvent(
      'tts',
      framed
        ? `marks: ${marks.pieceCount} pieces${moved ? ` (${moved} off the PCM count)` : ''}`
        : 'marks: estimate (no frames)'
    );
    if (pendingLen > 0) {
      const start = totalReceived - pendingLen;
      enqueuePiece(start, pendingLen);
      pendingFloat = null;
      pendingLen = 0;
    } else if (curIdx < 0 && pieces.length > 0) {
      // the whole reply landed in ONE piece and the stream ended exactly on
      // its boundary: the in-loop enqueue held it for a second piece that
      // never comes — start it now (fast short replies: eternal 'synthesizing')
      playPiece(0);
    }
    if (bySentence()) settleSkip(); // the last wav can have gone out before the stream was known to be over
    // if the last piece already ended while we were wrapping, finish now
    if (curIdx >= pieces.length - 1) maybeFinish();
  } catch (e) {
    if (gen !== myGen) return; // superseded by a newer start / deliberate stop
    console.warn(`tts stream failed: ${String(e)}`); // diag
    giveUp();
  }
}


function appendPcm(int16: Int16Array, myGen: number): void {
  if (!pendingFloat || pendingFloat.length < pendingLen + int16.length) {
    const cap = Math.max(
      pendingLen + int16.length,
      (pendingFloat?.length || 0) * 2,
      SAMPLE_RATE * PIECE_SEC
    );
    const nb = new Float32Array(cap);
    if (pendingFloat && pendingLen) nb.set(pendingFloat.subarray(0, pendingLen));
    pendingFloat = nb;
  }
  for (let i = 0; i < int16.length; i++) pendingFloat[pendingLen + i] = int16[i] / 32768;
  pendingLen += int16.length;
  totalReceived += int16.length;
  voice?.push(int16);
  marks?.setReceived(totalReceived);
  const receivedSec = totalReceived / SAMPLE_RATE;
  set({ receivedSec, totalEstSec: Math.max(state.totalEstSec, receivedSec) });

  // seek beyond received: hold on "synthesizing" until the stream arrives
  if (pendingSkip !== null && totalReceived < pendingSkip) {
    setPhase('loading');
    return;
  }
  if (dry) armDry(); // slow is not dead
  if (bySentence()) return cutSentences(); // never by the clock: that would cut inside a sentence
  if (pendingLen >= SAMPLE_RATE * PIECE_SEC) {
    const start = totalReceived - pendingLen;
    enqueuePiece(start, pendingLen);
    pendingFloat = null;
    pendingLen = 0;
    if (framed) placeMoods(); // a streaming piece's estimate firms up with the audio that came
  }
}

/** first piece: a wav of everything up to the last sentence that is all in */
function cutSentences(): void {
  if (!bySentence() || (pendingSkip !== null && totalReceived < pendingSkip)) return;
  const start = totalReceived - pendingLen;
  const len = cuts!.end(totalReceived) - start;
  if (len <= 0) return;
  const rest = pendingFloat!.slice(len, pendingLen);
  enqueuePiece(start, len);
  pendingFloat = rest.length ? rest : null;
  pendingLen = rest.length;
  placeMoods();
}

/** Start speaking `text` from the beginning (stops any current playback). */
/** a reply that cannot be spoken (no speech server, or it never answers): stop, and say so once —
 *  never a silent dead end (the owner's 4 Dec: "TTS back to him doesn't work", with nothing on screen) */
function giveUp(): void {
  stopSpeech();
  set({ failed: true });
  if (failedTimer) clearTimeout(failedTimer);
  failedTimer = setTimeout(() => set({ failed: false }), 10_000);
}

/** No sound this long after the ask = given up. Long, because a slow voice is not a lost one: under
 *  load the speech server's first sentence took 18.9 s (12-25; normal 1-2 s), and at 20 s the deck gave
 *  up on audio that was on its way. A real failure does not wait for this: an error status or a dead
 *  connection ends run() at once. The session page's hands-free watch waits as long. */
export const FIRST_AUDIO_MS = 45_000;
function armStall(myGen: number): void {
  if (stallTimer) clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    stallTimer = null;
    // startedAt is zeroed the moment audio actually plays — non-zero here
    // means nothing ever arrived (seek-back-into-loading has audio already)
    if (gen !== myGen || state.phase !== 'loading' || startedAt === 0) return;
    // a held reply with its audio in is waiting for the owner, not stalled
    if (heldAt) return;
    console.warn(`tts: no first audio after ${Date.now() - startedAt}ms — giving up`); // diag
    giveUp();
  }, FIRST_AUDIO_MS);
}

/** Duplex 12-17: play a held reply now (the owner's turn closed, or they tapped ▶). Nothing held:
 *  nothing happens. Audio not in yet: it plays the moment the first piece lands. */
export function releaseSpeech(): void {
  if (!held) return;
  held = false;
  gated = false;
  set({ held: false, ready: false });
  spokenAt = Date.now(); // the echo window starts when the sound does
  spokenPlayedChars = 0;
  startedAt = Date.now(); // the stall clock starts now, not when it was synthesized
  armStall(gen);
  const h = heldAt;
  heldAt = null;
  quietPending = true;
  if (h && !userPaused) playPiece(h.idx, h.offsetSec);
  else if (h) setPhase('paused');
}

/** the root a line on the page `slug` is said by ('' = home) */
const rootOfPage = (slug: string): string => cachedSessionRoot(slug) ?? '';

/** EARLY-START SPEECH (12-23): the audio of a unit that will be spoken right after the one playing, asked for now —
 *  the next startSpeech of the same words takes the answer instead of asking again, so it starts without
 *  the speech server's first-byte wait. Keyed by language + root + words (another root is another voice);
 *  dropped by any stop. */
const prefetched = new Map<string, { res: Promise<Response>; ac: AbortController }>();
function prefetchKey(clean: string, slug: string, root: string): { key: string; lang: 'fr' | 'en' } {
  const lang = detectLang(clean.slice(0, 600), slug);
  return { key: `${lang}\n${root}\n${clean}`, lang };
}
function dropPrefetch(): void {
  for (const p of prefetched.values()) p.ac.abort();
  prefetched.clear();
}
export function prefetchSpeech(text: string, slug = '', opts: { shaped?: boolean } = {}): void {
  const clean = opts.shaped ? text.trim() : buildSpeechRequest(stripMarkers(text)).text;
  if (!clean) return;
  const root = rootOfPage(slug);
  const { key, lang } = prefetchKey(clean, slug, root);
  if (prefetched.has(key)) return;
  const ac = new AbortController();
  const res = ttsStream(speechAsk(clean, lang, root), ac.signal);
  res.catch(() => {}); // a failed prefetch is the speech's own failure when (if) it is asked for
  prefetched.set(key, { res, ac });
}

/** `shaped`: `text` is already what the voice says and `cues` its feeling track (the rest of an early-spoken
 *  reply, lib/early-speech.ts) — it is not shaped again. `root`: who says it, when that is not the page's own root
 *  (a switch's arrival line; '' = home). `sample`: "hear it", said in that voice and language. Returns false when there was nothing to say. */
export function startSpeech(
  text: string,
  slug = '',
  opts: {
    hold?: boolean;
    gated?: boolean;
    shaped?: { cues: Cue[] };
    root?: string;
    sample?: { voice: string; lang: 'fr' | 'en' };
  } = {}
): boolean {
  // [mood] tags are never spoken: the voice gets the stripped text (lib/speech-request.ts)
  const req = opts.shaped
    ? { text: text.trim().slice(0, SPEECH_MAX_CHARS), cues: opts.shaped.cues, dropped: [] as string[] }
    : buildSpeechRequest(stripMarkers(text));
  const clean = req.text;
  if (!clean) return false;
  const root = opts.root ?? rootOfPage(slug);
  const { key } = prefetchKey(clean, slug, root);
  const pre = (!opts.sample && prefetched.get(key)) || null;
  if (pre) prefetched.delete(key);
  dropPrefetch(); // any other ask-ahead is for a speech that is not this one
  stopSpeech();
  curSlug = slug;
  curRoot = root;
  curSample = opts.sample?.voice ?? '';
  spokenText = clean; // the echo ledger: what is about to go out loud
  spokenPlayedChars = 0; // nothing has played yet — the whole text is live evidence
  spokenAt = Date.now();
  msgLang = opts.sample?.lang ?? detectLang(clean.slice(0, 600), slug); // ONE language per message
  foreignPauses = 0;
  userPaused = false;
  held = !!opts.hold;
  gated = !!opts.gated && !held;
  quietPending = gated; // only a reply the page chose to start (not the owner's own tap on ▶ / listen)
  auto = !!opts.gated;
  firstPiece = readConv() === 'new';
  cuts = null;
  ducked = false;
  heldAt = null;
  ensureEls();
  applyVolume();
  abort = new AbortController();
  startedAt = Date.now();
  streamDone = false;
  pendingSkip = null;
  pieces = [];
  curIdx = -1;
  pendingFloat = null;
  pendingLen = 0;
  totalReceived = 0;
  const totalEstSec = Math.max(3, clean.length * voicePace(msgLang, root));
  set({ phase: 'loading', progress: 0, positionSec: 0, receivedSec: 0, totalEstSec, failed: false, held, ready: false });
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(() => tick(), 500); // drives position/progress UI
  const myGen = gen; // run() captured the same value
  armStall(myGen);
  if (req.dropped.length) diagEvent('tts', `feel plan: dropped ${req.dropped.join('; ')}`.slice(0, 300));
  if (req.cues.length) {
    cues = req.cues;
    moodQueue.enqueue(estimateItems(cues, clean.length, { charsPerSec: 1 / voicePace(msgLang, root) }));
  }
  void run(clean, gen, pre);
  return true;
}

export function pauseSpeech(): void {
  if (state.phase !== 'playing') return;
  userPaused = true;
  els?.[activeEl].pause();
  setPhase('paused');
}

export function resumeSpeech(): void {
  if (state.phase !== 'paused') return;
  userPaused = false;
  ducked = false;
  applyVolume();
  if (els && curIdx >= 0 && els[activeEl].ended) {
    // paused from a boundary stall: play() would replay the piece that already
    // finished. If the tail landed while paused (pieces beyond curIdx), play
    // it; otherwise wait for the stream — or end, if it is over
    if (curIdx < pieces.length - 1) {
      playPiece(curIdx + 1);
      setPhase('playing');
    } else if (streamDone) {
      endNatural = true;
      stopSpeech();
    } else if (bySentence() && pendingSkip === null) {
      goDry();
      setPhase('playing');
    } else setPhase('loading');
    return;
  }
  if (els && curIdx >= 0) {
    void els[activeEl].play().catch((e) => console.warn('tts resume failed:', String(e)));
  } else {
    // nothing loaded (e.g. paused during initial synthesis) — enqueue will start
    if (pendingLen > 0) {
      const start = totalReceived - pendingLen;
      enqueuePiece(start, pendingLen);
      pendingFloat = null;
      pendingLen = 0;
    }
  }
  setPhase('playing');
}

/** Seek to `fraction` (0..1) of the estimated total. Within received audio:
 *  instant. Beyond: pauses on "synthesizing" until the stream arrives. */
export function seekSpeech(fraction: number): void {
  if (state.phase === 'idle') return;
  if (quietTimer) {
    endWait(); // the owner's own tap: no more waiting for him
    armStall(gen);
  }
  const frac = Math.min(0.999, Math.max(0, fraction));
  const totalSamples = Math.max(Math.round(state.totalEstSec * SAMPLE_RATE), totalReceived + 1);
  const target = Math.round(frac * totalSamples);
  const idx = pieces.findIndex(
    (p) => target >= p.startSample && target < p.startSample + p.samples
  );
  if (idx >= 0) {
    pendingSkip = null;
    const wasPaused = userPaused || state.phase === 'paused';
    playPiece(idx, (target - pieces[idx].startSample) / SAMPLE_RATE);
    if (wasPaused) {
      userPaused = true;
      els![activeEl].pause();
      setPhase('paused');
    }
    return;
  }
  // beyond received — wait for the stream
  endDry();
  pendingSkip = target;
  setPhase('loading');
}

export function rateSpeech(rate: number): void {
  set({ rate });
  try {
    localStorage.setItem('oz-tts-rate', String(rate));
  } catch {
    /* private mode */
  }
  if (els) {
    els[0].playbackRate = rate;
    els[1].playbackRate = rate;
  }
}

const RATES = [1, 1.5, 2]; // the deck's rate buttons

/** A spoken command (owner 11-13): the voice agent heard "stop" / "pause" / "resume" /
 *  "faster" / "slower" over a reply and the deck does exactly what its buttons do — stop,
 *  pause, play, or the next rate step. `false` = not a command. */
export function applyVoiceCommand(cmd: string): boolean {
  if (cmd === 'stop') stopSpeech();
  else if (cmd === 'pause') pauseSpeech();
  else if (cmd === 'resume') resumeSpeech();
  else if (cmd === 'faster' || cmd === 'slower') {
    const i = Math.max(
      0,
      RATES.findIndex((r) => r >= state.rate - 0.01)
    );
    rateSpeech(RATES[cmd === 'faster' ? Math.min(RATES.length - 1, i + 1) : Math.max(0, i - 1)]);
  } else return false;
  return true;
}

/** Kill everything. */
export function stopSpeech(): void {
  const wasOpen = state.phase !== 'idle';
  const natural = endNatural;
  endNatural = false;
  if (!natural) dropPrefetch(); // a unit that played to its end leaves the next one's audio for its own start
  gen++;
  stopSkin();
  abort?.abort();
  abort = null;
  clearSpokenLedger(); // echo evidence dies with the audio
  soundedAt = 0;
  if (stallTimer) {
    clearTimeout(stallTimer);
    stallTimer = null;
  }
  if (els) {
    for (const el of els) {
      el.pause();
      el.removeAttribute('src');
      el.load(); // force position reset — the element is reused across plays
    }
  }
  for (const p of pieces) URL.revokeObjectURL(p.url);
  pieces = [];
  curIdx = -1;
  activeEl = 0;
  pendingFloat = null;
  pendingLen = 0;
  totalReceived = 0;
  streamDone = false;
  pendingSkip = null;
  userPaused = false;
  held = false;
  gated = false;
  quietPending = false;
  auto = false;
  endWait();
  endDry();
  cuts = null;
  ducked = false;
  heldAt = null;
  startedAt = 0;
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  if (state.phase !== 'idle' || state.emo) {
    set({ phase: 'idle', progress: 0, positionSec: 0, receivedSec: 0, emo: null, mood: null, stance: null, held: false, ready: false });
  }
  if (wasOpen) endSubs.forEach((f) => f(natural));
}
