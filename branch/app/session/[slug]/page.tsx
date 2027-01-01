'use client';

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Room, RoomEvent, Track, createAudioAnalyser } from 'livekit-client';
import { displaced } from '@/lib/voice-duplicate';
import { offlineAge, offlineAgo } from '@/lib/peer-error';
import { type PollAsk, pollGate } from '@/lib/poll-gate';
import Link from 'next/link';
import { ModelTag } from '@/components/model-tag';
import { VoiceOffNote } from '@/components/voice-off-note';
import { LineIcon, StopSquare } from '@/components/line-icon';
import { SpeechCaption } from '@/components/speech-caption';
import { ArtifactsKey } from '@/components/app/home-parts';
import { RootsKey, SearchKey } from '@/components/app/header-parts';
import { HeadRows, type KeyDraw } from '@/components/app/head-edit';
import type { KeyId } from '@/lib/skin/header-layout';
import { IncognitoKey, IncognitoMark } from '@/components/perms/incognito';
import { learnHomeName } from '@/lib/learn-home-name';
import { useRootAsks } from '@/lib/needs-count';
import { headKeys, useNewHeader } from '@/lib/skin/header';
import { countUnseen, forRoot, seenInit } from '@/lib/artifact-read';
import { ContextSheet } from '@/components/context-sheet';
import { type Msg, SessionMessage, senderName, userProse } from '@/components/session-message';
import { OfferCard, useOffers } from '@/components/apps/offer-cards';
import { offerSlot } from '@/lib/mods';
import { MessageHistory } from '@/components/message-history';
import { useSwipeX } from '@/lib/use-swipe-x';
import { useLocatorToast } from '@/lib/locator-toast';
import { type Anchor, anchorShift, arrivedAtTail, follow, lastKey, msgKey, pickAnchor } from '@/lib/scroll-follow';
import { isSessionActivity, shownTurns } from '@/lib/session-activity';
import { ErrorBox } from '@/components/app/error-box';
import {
  FIRST_AUDIO_MS,
  deckAudible,
  releaseSpeech,
  getSpeech,
  getSpeechServer,
  isEchoTranscript,
  lastSpoken,
  pauseSpeech,
  rateSpeech,
  resumeSpeech,
  seekSpeech,
  startSpeech,
  prefetchSpeech,
  onSpeechEnd,
  onSpeechSounded,
  speechSoundedAt,
  stopSpeech,
  subscribeSpeech,
  setPlayFailHandler,
  setPlayGate,
  setQuietGate,
  duckSpeech,
  unsaidRest,
  applyVoiceCommand,
} from '@/lib/speech';
import { noteMic, quietFor, quietWait, voiceAt, voiceWait } from '@/lib/quiet-gate';
import { TONE_PAUSE_MS, slice2On, toneHoldMs } from '@/lib/slice2';
import { type MicOff, barsLabel, micStep, notTheirReply, openAfter, saveMicOff, savedMicOff } from '@/lib/hf-mute';
import { LineCue, cuesOn } from '@/lib/cues';
import { playLineBack, playLineDrop, playTick, playTone } from '@/lib/tone';
import { CONV_TOAST, type Conv, convLine, readConv, writeConv } from '@/lib/conv';
import { shouldAutoSpeak } from '@/lib/auto-speak';
import { EarlyReply, restAfter } from '@/lib/early-speech';
import { buildSpeechRequest } from '@/lib/speech-request';
import { engineWord } from '@/lib/agents';
import { CARD_ST, cardLine, type TreeRow } from '@/lib/card';
import { slugify } from '@/lib/slug';
import { diagEvent } from '@/lib/diag';
import { loadDraftFiles, saveDraftFiles } from '@/lib/draft-files';
import {
  FILES_PER_MESSAGE,
  type FileChip,
  type FileRef,
  fileUrl,
  fmtProgress,
  fmtSize,
  isImageMime,
  refViews,
  uploadPercent,
  urlHash,
} from '@/lib/file-ref';
import { uploadFile } from '@/lib/file-upload';
import { insertMarkers, removeMarker, withoutMarkers } from '@/lib/paste-marker';
import { withoutResent } from '@/lib/plain-marks';
import { newKey, patientFetch } from '@/lib/wire';
import { type ErrorDetail } from '@/components/app/error-box';
import '@/lib/labmic';
import { clearAsked, ensureNotifyPermission, markAsked, notifyReply } from '@/lib/notify';
import { PENDING_TTL_MS } from '@/lib/pending-ttl';
import { openRunEvents } from '@/lib/run-events-client';
import { useSkinScope, useWornSkin } from '@/components/skin/skin-provider';
import {
  HeadFace,
  SkinDock,
  SkinFeed,
  SessionsKey,
  SkinMainLayer,
  TextFigure,
} from '@/components/skin/skin-stage';
import { useSlotOff, useSlotReady, useSnapshot } from '@/lib/skin/feed';
import { hasSlot } from '@/lib/skin/pack';
import { FreeLine } from '@/components/skin/free-line';
import { setMicLevel } from '@/lib/skin/levels';
import { feedRunLine, resetRunSignals } from '@/lib/skin/run-lines';
import { useDressHold } from '@/lib/skin/dress';
import { useWord } from '@/lib/skin/worn';
import { markRead } from '@/lib/read';
import { lastHeard, markHeard } from '@/lib/heard';
import { newestReplyTime, nextUnheard, planBacklog, skippedLine } from '@/lib/unheard';
import {
  type SwitchCmd,
  type Line as SwitchLine,
  type Pending as SwitchPending,
  YES_SEND,
  adoptMain,
  afterSpeech,
  clearPending,
  decide as decideSwitch,
  dropped as droppedSwitch,
  getNote as getSwitchNote,
  getNoteServer as getSwitchNoteServer,
  goBackNotice,
  heardNote,
  noteOf,
  notice,
  parseSwitch,
  pendingFor,
  rootsTree,
  showNote,
  startSwitch,
  subscribeNote as subscribeSwitchNote,
  takeBackNotice,
} from '@/lib/root-switch';
import { type Held, heldReply } from '@/lib/held-reply';
import {
  DOOR_KEY,
  FIRST_TURN_KEY,
  type Lang,
  TEACH_KEY,
  TF_PREFS_KEY,
  isMainSlug,
  MAIN_SLUG,
  isOnboardPrompt,
  isOnboardingSlug,
  line,
  stripMarkers,
} from '@/lib/tree-first';
import { say, stopLine, unlockLines, useVoiceState, warmLines } from '@/lib/onboard-voice';
import {
  ECHO_TAIL_MS,
  SERVING,
  agentInRoom,
  releaseMicDevice,
  servingAgent,
  tellCuePlayed,
  tellConvMode,
  tellDeckState,
  tellLineBack,
  tellPhoneMode,
} from '@/lib/voice-room';
import { SignalFailed, signal, watchChannel } from '@/lib/voice-channel';
import { pinSource } from '@/lib/pinned';
import { ensureAgentOnReturn } from '@/lib/voice-return';
import {
  VOICE_TEST_SLUG,
  setVoiceTest,
  voiceTestOn,
  voiceTestRedirect,
} from '@/lib/voice-test';
import {
  TTS_FAILED_NOTE,
  isVoiceUnavailable,
  voiceOff,
  voiceProbe,
  voiceToken,
} from '@/lib/voice-token';
import { voiceRoom } from '@/lib/voice-tts';
import { HOME_ROOT_KEY, type Tree as RootsTree } from '@/components/roots-sheet';
import { homePathOf, ROOTS_PATH } from '@/lib/home-path-of';
import { type NamedRoot, rootHref, rootLabel, rowsOfTree } from '@/lib/root-names';
import { proxySlug } from '@/lib/root-switch';
import { ColdSeed } from '@/components/cold-seed';
import { useOverlayEntry } from '@/lib/use-overlay-entry';
import { MSG_PARAM, isMsgId, want, wantedFor } from '@/lib/msg-link';
import { clearListFromMain, wasOpenedAsMain } from '@/lib/skin/nav';
import {
  type WorldId,
  cacheSessionRoot,
  cacheTreeThemes,
  cachedRootTheme,
  cachedSessionRoot,
  chosenWorld,
  useScopedTheme,
} from '@/lib/worlds';

type Mode = 'text' | 'free';
/** what an early-start reply was made for: the time of his message, the heard watermark when it began, the newest
 *  message of his it may answer (the talk-over), and the words said so far (lib/early-speech.ts) */
type EarlyAsk = { asked: number; heard: number; upTo: number; said: string };
/** the door's last step, in MAIN — the walk-through (UX-CALM 10-27: the
 *  footer teaches nothing, so this does): each of the three ways, done once,
 *  in order. Per way: mic (ask once, voice ways) → practice (do it) → sent →
 *  heard (it landed: STT alive) → the reply → the next way … → in */
type FirstTurn = 'off' | 'mic' | 'practice' | 'sent' | 'heard' | 'in' | 'denied';
/** type · hold to talk · hands-free with "over". A way done out of order
 *  still counts (a hold during "type" is the hold); skip moves on. */
type Way = 'type' | 'hold' | 'free';
type WayState = 'todo' | 'done' | 'skip';
type Ways = Record<Way, WayState>;
const WAYS: Way[] = ['type', 'hold', 'free'];
const ALL_TODO: Ways = { type: 'todo', hold: 'todo', free: 'todo' };
/** the first way still to walk, in order — null = all three walked */
const nextWay = (w: Ways): Way | null => WAYS.find((k) => w[k] === 'todo') ?? null;
/** voice cannot work on this connection (lib/voice-token.ts): its two ways are
 *  skipped — the typed way is the walk's turn, and the door still ends on
 *  "you are in" (a phone paired through the trunk, 11-14) */
const withoutVoice = (w: Ways): Ways => ({
  ...w,
  hold: w.hold === 'todo' ? 'skip' : w.hold,
  free: w.free === 'todo' ? 'skip' : w.free,
});
const FT = {
  en: {
    planted: 'ready. this is main — your main conversation.',
    mic: 'the mic: your browser asks once.',
    allow: 'allow the mic',
    ways: { type: 'type', hold: 'hold', free: 'hands-free' },
    type: 'type it ↓',
    typeSub: 'the box below · send',
    hold: 'hold the mic ↓',
    holdSub: 'talk at “heard” · let go to send',
    free: 'tap the mic once ↓',
    freeSub: 'hands-free: the mic stays open',
    freeOn: 'talk, then say “over”',
    freeOnSub: '“over” sends it',
    released: 'released — nothing sent · hold the mic while you talk',
    sent: 'sent · listening for your words…',
    sentTyped: 'sent · on its way to the tree…',
    lost: 'it did not arrive · send it again',
    // the voice agent drops a turn identical to its last one (agent.py
    // last_prompt): "again" with the same words never lands
    lostFree: 'nothing new arrived · say something else, then “over”',
    heard: 'heard',
    got: 'received',
    answering: 'the tree answers…',
    skip: 'skip',
    close: 'close the walk-through',
    ok: 'ok',
  },
  fr: {
    planted: 'c’est prêt. voici main — votre conversation principale.',
    mic: 'le micro : votre navigateur demande une fois.',
    allow: 'autoriser le micro',
    ways: { type: 'écrire', hold: 'maintenir', free: 'mains libres' },
    type: 'écrivez-le ↓',
    typeSub: 'la case en dessous · envoyer',
    hold: 'maintenez le micro ↓',
    holdSub: 'parlez dès « heard » · relâchez pour envoyer',
    free: 'touchez le micro une fois ↓',
    freeSub: 'mains libres : le micro reste ouvert',
    freeOn: 'parlez, puis dites « over »',
    freeOnSub: '« over » l’envoie',
    released: 'relâché — rien envoyé · maintenez le micro pendant que vous parlez',
    sent: 'envoyé · à l’écoute de vos mots…',
    sentTyped: 'envoyé · en route vers l’arbre…',
    lost: 'pas arrivé · renvoyez-le',
    lostFree: 'rien de nouveau · dites autre chose, puis « over »',
    heard: 'entendu',
    got: 'reçu',
    answering: 'l’arbre répond…',
    skip: 'passer',
    close: 'fermer le parcours',
    ok: 'ok',
  },
} as const;
/** a picked file: uploading until the brain gives its REF */
type Attach = {
  key: number;
  name: string;
  mime: string;
  preview?: string; // an image's thumbnail (object URL)
  ref?: FileRef;
  /** the bytes, kept until the brain has them: a failed upload is one tap from a retry */
  blob?: Blob;
  /** the upload gave up: the chip stays, a tap sends it again (owner 11-29: never vanish) */
  failed?: boolean;
  /** bytes the brain has so far, while it uploads */
  have?: number;
  /** ends the upload: the chip was removed */
  stop?: AbortController;
};

const ATTACH_ONLY = '(📎 attachment)';

const PTT_BARS = 9;

// the session this page opened was deleted (another device, another tab) —
// its name may already belong to a new session, which the pin never reaches
const GONE = 'this session is gone — it was deleted. Open it again from the list.';


/** An agent-less room that still looks connected: the dispatch dies with
 *  the first agent job, and a network flap makes the SDK self-reconnect
 *  into a fresh server-side room WITHOUT re-minting a token — so no
 *  dispatch exists there and every agentInRoom wait runs out (diag
 *  2026-10-06 14:35: hands-free then tap-to-send both failed 'voice agent
 *  missing' while lk-agent was healthy; the next page load healed it by
 *  minting a fresh dispatch). Recovery: ask the PWA to dispatch the agent
 *  into the room we are ALREADY in (no re-dial — the link was the flaky
 *  part) and wait one more window. Returns the agent, or null so the
 *  caller surfaces the lk-agent error — which is then the true diagnosis. */
async function rearmAgent(room: Room, ms: number) {
  diagEvent('voice', `room ${room.name} agent-less — re-arming dispatch`);
  try {
    const r = await fetch('/api/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: room.name }),
    });
    if (!r.ok) return null;
  } catch {
    return null;
  }
  return agentInRoom(room, ms);
}

/** resolves once the page is on screen (at once when it already is) */
function whenOnScreen(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((done) => {
    const seen = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', seen);
      done();
    };
    document.addEventListener('visibilitychange', seen);
  });
}

/** Live mic equalizer — 5 voice-band bars (100Hz–2kHz) from the published
 *  mic track's FFT. Shared by the PTT hold pill and the hands-free strip;
 *  the track may not exist yet (dial still in progress), so poll for it and
 *  attach the analyser the moment it goes live. */
function useMicLevels(active: boolean, roomRef: RefObject<Room | null>) {
  const [levels, setLevels] = useState<number[]>(() => Array(PTT_BARS).fill(0));
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let raf = 0;
    let closeAnalyser: (() => Promise<void>) | null = null;
    const tick = (
      analyser: AnalyserNode,
      bins: Uint8Array<ArrayBuffer>,
      lo: number,
      width: number
    ) => {
      analyser.getByteFrequencyData(bins);
      const lv = Array.from({ length: PTT_BARS }, (_, i) => {
        let sum = 0;
        const end = Math.min(lo + (i + 1) * width, bins.length);
        let n = 0;
        for (let b = lo + i * width; b < end; b++, n++) sum += bins[b];
        return Math.min(1, (n ? sum / n : 0) / 255) * 2.2;
      });
      // S2: the quiet gate reads the owner's last sound off the same bars
      noteMic(Math.max(...lv));
      setMicLevel(lv); // a skin reads it per frame (lib/skin/levels.ts); a plain number, no render
      setLevels(lv);
      raf = requestAnimationFrame(() => tick(analyser, bins, lo, width));
    };
    const findTrack = setInterval(() => {
      if (cancelled) return;
      const room = roomRef.current;
      const pub = room?.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (!room || !pub?.audioTrack) return;
      clearInterval(findTrack);
      const { analyser, cleanup } = createAudioAnalyser(pub.audioTrack);
      closeAnalyser = cleanup;
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const nyquist = analyser.context.sampleRate / 2;
      const binOf = (hz: number) =>
        Math.min(bins.length - 1, Math.round((hz / nyquist) * bins.length));
      const lo = binOf(100);
      const hi = Math.max(lo + PTT_BARS, binOf(2000));
      const width = Math.max(1, Math.floor((hi - lo + 1) / PTT_BARS));
      tick(analyser, bins, lo, width);
    }, 100);
    return () => {
      cancelled = true;
      clearInterval(findTrack);
      cancelAnimationFrame(raf);
      void closeAnalyser?.(); // its AudioContext — the bars now remount per turn
    };
  }, [active, roomRef]);
  return levels;
}

/** The equalizer bars. They own the per-frame level state, so an animation
 *  frame re-renders these nine bars, never the session page. (11-30: the
 *  levels lived in SessionView, so hands-free re-rendered the whole transcript
 *  every frame; React serves that default-lane work before any transition,
 *  Streamdown's blocks never committed, and every new "(agent)" bubble — and
 *  its md artifact card — stayed empty until hands-free was left.) */
function MicBars({ active, roomRef }: { active: boolean; roomRef: RefObject<Room | null> }) {
  const levels = useMicLevels(active, roomRef);
  return (
    <span className="oz-bars">
      {levels.map((l, i) => (
        <i key={i} style={{ height: `${Math.min(22, Math.max(3, Math.round(l * 22)))}px` }} />
      ))}
    </span>
  );
}

/** Downscale to max 1568px and re-encode JPEG unless it's already small (what the model is
 *  shown); null = keep the file as it is. */
async function downscaleImage(f: File): Promise<Blob | null> {
  const MAX = 1568;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && f.size < 300_000) {
      bmp.close?.();
      return null;
    }
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  } catch {
    return null;
  }
}

/** A user message in the transcript is the one an echo stands for: same words — or, for a
 *  message of files only, one carrying the same file (by its hash). */
function echoLanded(e: Msg, m: Msg): boolean {
  if (m.role !== 'user') return false;
  if (e.text !== ATTACH_ONLY) return m.text === e.text || userProse(m.text) === e.text;
  const key = urlHash(e.images[0] || e.files?.[0]?.url || '');
  return (
    !!key &&
    !userProse(m.text) &&
    [...m.images, ...(m.files || []).map((f) => f.url)].some((u) => !!u && urlHash(u) === key)
  );
}

/** a tapped send: how long after the agent has the tap the mic stays, so the end of their words is in (its MUTE_SETTLE_S) */
const MIC_TAIL_MS = 300;

export default function SessionView({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ id?: string; q?: string; msg?: string }>;
}) {
  const router = useRouter();
  const [slug, setSlug] = useState('');
  // the route's own slug, there at the first render (`slug` waits for the params promise)
  const routeSlug = useParams<{ slug?: string }>()?.slug ?? '';
  // the artifacts key in MAIN's header: what this phone has not opened (as home counts it)
  const [unseenArts, setUnseenArts] = useState(0);
  const onMain = isMainSlug(slug);
  // another root's MAIN (its adopted proxy, opened from that root's page): a skin is per ROOT, so the root's presence / main stage
  // runs on ITS MAIN too, not only on home's `main` (set from the roots tree below)
  const [remoteMain, setRemoteMain] = useState(false);
  // that root's display name (the peers label, never its trunk id) for a MAIN proxy's header
  const [rootLabelText, setRootLabelText] = useState('');
  // the tree's names (the segment a root wears in /roots/<name>): the address of a MAIN page's name
  const [rootRows, setRootRows] = useState<NamedRoot[]>([]);
  const skinMain = onMain || remoteMain;
  // the list that comes next from here is entered by the `sessions` key (lib/skin/nav.ts); until then nothing stands before it
  const [openedMain, setOpenedMain] = useState(false); // opened as a root's MAIN: known before the tree says so
  useEffect(() => setOpenedMain(wasOpenedAsMain(routeSlug)), [routeSlug]);
  const isMainPage = skinMain || openedMain;
  useEffect(() => {
    if (isMainPage) clearListFromMain();
  }, [isMainPage]);
  // skins: the skin this page's root wears (lib/skin/choice.ts; none = nothing below mounts), and the skin's
  // words for the strings it may re-word (lib/skin/words-keys.json)
  const worn = useWornSkin();
  const dockOff = useSlotOff('dock');
  const mainOff = useSlotOff('main');
  const mainReady = useSlotReady('main');
  const skinSnap = useSnapshot();
  const [mode, setMode] = useState<Mode>('text');
  const mainUp = !!worn && skinMain && mainReady;
  // the full page is hands-free's alone; outside it the skin is a figure in the text (owner 12-26)
  const mainOn = mainUp && mode === 'free';
  // hands-free with a figure (owner 12-26 18:30 "build hand free B"): it stands in place of the messages — the pack's full page, or its
  // presence stage — and the footer has only ■, his bars and the mute key. A pack without either, or a stage that was dropped: as without a skin.
  const freeFig =
    mode === 'free' && worn && skinMain
      ? hasSlot(worn.manifest, 'main') && !mainOff
        ? 'main'
        : hasSlot(worn.manifest, 'presence')
          ? 'dock'
          : null
      : null;
  const figOn = freeFig === 'main' || (freeFig === 'dock' && !dockOff);
  const wordPlaceholder = useWord('message_placeholder', 'message…');
  const wordWorking = useWord('working', 'working…');
  const wordCancel = useWord('cancel', 'cancel');
  const wordListen = useWord('listen', 'listen');
  const wordOlder = useWord('loading_older', 'loading older…');
  const wordSearch = useWord('search_placeholder', 'search transcript…');
  const wordHandsFree = useWord('hands_free', 'hands-free');
  const wordConnecting = useWord('connecting', 'connecting');
  const wordHeard = useWord('heard', 'heard');
  const wordOpeningMic = useWord('opening_mic', 'opening the mic…');
  const wordSpeaking = useWord('speaking', 'speaking');
  const wordPaused = useWord('paused', 'paused');
  const wordSynth = useWord('synthesizing', 'synthesizing');
  const wordSynthHeld = useWord('synthesizing_held', 'synthesizing · you keep talking');
  const wordDelete = useWord('delete', 'delete');
  // tts deck store (speak-last-reply dock) + seek-bar drag state
  const speech = useSyncExternalStore(subscribeSpeech, getSpeech, getSpeechServer);
  // hands-free with a figure: the speech card shows on a tap on the line under the figure, until that reply is over
  const [cardUp, setCardUp] = useState(false);
  const speaks = speech.phase !== 'idle';
  useEffect(() => {
    if (!speaks || !figOn) setCardUp(false);
  }, [speaks, figOn]);
  // the line under the dock after a voice switch (lib/root-switch.ts) — it outlives the jump
  const switchNote = useSyncExternalStore(subscribeSwitchNote, getSwitchNote, getSwitchNoteServer);
  const [seekFrac, setSeekFrac] = useState<number | null>(null);
  const seekRef = useRef<HTMLDivElement>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const msgsRef = useRef<Msg[]>([]);
  msgsRef.current = msgs;
  // the session for callbacks registered once per room (voice_command RPC)
  const slugNowRef = useRef('');
  slugNowRef.current = slug;
  // switch roots by voice (lib/root-switch.ts): the lines said at a switch (C3's message ids) are
  // never auto-spoken — the switch said them; the kick re-runs what waits on a switch
  const switchIdsRef = useRef(new Set<string>());
  const [switchKick, setSwitchKick] = useState(0);
  // back here from a voice switch to a root that turned out dead: the notice this page says
  const backNoticeRef = useRef<ReturnType<typeof takeBackNotice>>(null);
  // what a switch's arrival (or a return from a dead root) still has to settle once the first REAL
  // transcript poll lands: the replies that waited (counted for "catch up", never read) and the
  // on-open auto-play's mark — the line itself never waits for that poll (it goes through home to
  // the root and can hang 20 s on a hung root: B4 step 11)
  const settleOnPollRef = useRef<{ heardBefore: number | null } | null>(null);
  const isSwitchLine = (m: Msg) => !!m.switchLine || (!!m.id && switchIdsRef.current.has(m.id));
  // the replies hands-free may say: everything but a switch's line
  const speakMsgs = useMemo(
    () => msgs.filter((m) => !isSwitchLine(m)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [msgs, switchKick]
  );
  // who wrote what: 'you', a session's id, or 'auto' (the brain) — a reply belongs to the message
  // it answers. The filter shows one writer's messages and the replies to them ('all' = no filter)
  const [who, setWho] = useState('all');
  const writers = useMemo(() => {
    const keyOf = (m: Msg) => (m.from ? m.from.session : m.auto ? 'auto' : 'you');
    const byId = new Map<string, string>();
    const keys: string[] = [];
    const names = new Map<string, string>();
    let cur = 'you';
    for (const m of msgs) {
      if (m.role === 'user') {
        cur = keyOf(m);
        if (m.id) byId.set(m.id, cur);
        if (!names.has(cur)) names.set(cur, m.from ? senderName(m.from) : cur);
        keys.push(cur);
      } else keys.push((m.parent && byId.get(m.parent)) || cur);
    }
    return { keys, names: [...names.entries()] };
  }, [msgs]);
  const whoOn = who !== 'all' && writers.names.some(([k]) => k === who) ? who : 'all';
  // this view IS the voice-test room (lib/voice-test.ts) — said in the header
  const [voiceTest, setVoiceTest_] = useState(false);
  // the door's last step (lib/tree-first.ts): MAIN opens with the first-turn
  // card until one voice turn came through on this device
  const [first, setFirst] = useState<FirstTurn>('off');
  const [firstHint, setFirstHint] = useState('');
  const [firstLang, setFirstLang] = useState<Lang>('en');
  const lineVoice = useVoiceState(); // the first-turn card's own lines
  // the walk-through: the way on the card now, and what each way came to
  const [way, setWay] = useState<Way>('type');
  const [ways, setWays] = useState<Ways>(ALL_TODO);
  // mirrors: the permission probe and the reply effect read the CURRENT way
  const wayRef = useRef<Way>('type');
  wayRef.current = way;
  const waysRef = useRef<Ways>(ALL_TODO);
  waysRef.current = ways;
  const walkSlugRef = useRef(''); // the session the walk belongs to ('' = none)
  // typed: the turn came from the keyboard (10-23: a first-timer may prefer
  // to type — same turn; no STT to prove, no voice). kind: which way it was
  const firstRef = useRef({
    sentAt: 0,
    before: 0,
    heardAt: 0,
    heardTime: 0,
    heard: '',
    saidIn: false,
    typed: false,
    kind: 'type' as Way,
  });
  const [input, setInput] = useState('');
  // swipe-history browser: index of the message on screen, null = closed
  const [histIdx, setHistIdx] = useState<number | null>(null);
  // a link to one message (?msg=): that message and its neighbours, in the same card
  const [linked, setLinked] = useState<{ msgs: Msg[]; at: number } | null>(null);
  const [linkedNote, setLinkedNote] = useState('');
  // a tap on a message copied its locator — the one line of feedback (the halo
  // is the message's own; the toast names what the clipboard holds)
  const { copy: locatorCopy, show: showLocator } = useLocatorToast();
  const [busy, setBusy] = useState(false);
  const [busySecs, setBusySecs] = useState(0);
  // the brain runs a turn here that this page did not send (an inbox report woke the
  // coordinator, a hands-free "over" the voice agent committed, another device): poll
  // header X-Run-Busy. DISPLAY ONLY — "● working…" — never the busy machinery (its
  // wedge guards abort, its arrival path pauses the hands-free mic). Owner 11-30: "I don't
  // see if you are working" during a 5-minute inbox-woken turn that showed nothing.
  const [brainBusy, setBrainBusy] = useState(false);
  // the owner's turn that failed while this page was open (X-Run-Failed): a spoken one raises no error of its own here
  const [failedRun, setFailedRun] = useState('');
  const failedBefore = useRef<string | null>(null); // the failure the page opened on is an old one
  const failedSeen = useRef(''); // the last poll's
  const [brainSecs, setBrainSecs] = useState(0);
  const brainBusyRef = useRef(false);
  const brainSinceRef = useRef(0);
  const [holding, setHolding] = useState(false);
  // the held mic is really capturing (UX-BATCH #3, 10-23): "heard" is said
  // only from here — the device re-acquire + track unmute take 200-600 ms
  // after the hold arms, and words spoken before it never reach the STT
  // ("Bifrost" lost its attack: "Frost / Defrost / Ifrast", onset-cut repro)
  const [micLive, setMicLive] = useState(false);
  const pressAtRef = useRef(0);
  const [pttSecs, setPttSecs] = useState(0);
  const [voiceState, setVoiceState] = useState<'off' | 'connecting' | 'ready'>('off');
  // voice cannot work on this connection (lib/voice-token.ts: a phone paired
  // through the trunk) — a state, not an error: the walk skips its voice ways,
  // the mic dims, and a voice tap shows ONE calm line (voiceNaNote), no error
  // box, no fix offer, no retry
  const [voiceNa, setVoiceNa] = useState(() => !!voiceOff());
  const [voiceNaNote, setVoiceNaNote] = useState(false);
  const [voiceNaTick, setVoiceNaTick] = useState(0);
  const [error, setError] = useState('');
  // the root this session lives on cannot be reached: the transcript shown is its last known copy
  // (age in ms; null = live). Never evidence about a run (loadMsgs)
  const [peerOfflineMs, setPeerOfflineMs] = useState<number | null>(null);
  // the failing turn (its text + the files that rode it): what "fix this" hands
  // the fix session, so it starts knowing the bug (owner 11-28: it arrived empty)
  const [errorDetail, setErrorDetail] = useState<ErrorDetail | null>(null);
  // one banner (its message and its detail) = one number: the skin's error signal tells the error a run started under from a new one
  const errKeyRef = useRef({ e: '', d: null as ErrorDetail | null, n: 0 });
  if (errKeyRef.current.e !== error || errKeyRef.current.d !== errorDetail)
    errKeyRef.current = { e: error, d: errorDetail, n: errKeyRef.current.n + 1 };
  const errKeyNow = errKeyRef.current;
  const [attachments, setAttachments] = useState<Attach[]>([]);
  // the same list, current between renders (picks and uploads finish out of step)
  const attachmentsRef = useRef<Attach[]>([]);
  const attachKeyRef = useRef(0);
  // the session the chips belong to: they are kept with its draft (oz-draft-files:<slug>), so a
  // restored draft's image marker still has its picture (R1221-12)
  const chipsSlugRef = useRef('');
  // files accepted by addAttachments but not yet in the list (resize runs first), and the chain
  // that keeps them in paste order — a pasted image's marker is numbered by this order
  const pendingAttachRef = useRef<File[]>([]);
  const addChainRef = useRef<Promise<void>>(Promise.resolve());
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(60);
  // root-coord: the brain's tree (GET /api/tree) — this session's card (the
  // line under the header) and, in MAIN, the sessions its `→ <title>` route
  // tags link to. Re-read as the transcript grows and runs start/end
  const [tree, setTree] = useState<TreeRow[]>([]);
  // the slug `tree` was fetched for ('' = none yet): until then the session's computer is the
  // server's word at load (the remote world below)
  const [treeSlug, setTreeSlug] = useState('');
  const [cardOpen, setCardOpen] = useState(false);
  // the full log (header key): everything the brain recorded — internal
  // turns ([inbox] wakes, automation) and each tool call — muted; the clean
  // conversation stays the default
  const [logOn, setLogOn] = useState(false);
  // the block under the header (full log, card): closed until the list button opens it — the
  // artifacts key stays in the header row itself (owner 12-03)
  const [headOpen, setHeadOpen] = useState(false);
  const logRef = useRef(false);
  logRef.current = logOn;
  const [logMsgs, setLogMsgs] = useState<Msg[] | null>(null);
  // MAIN is the owner's conversation with the coordinator (owner 12-02, after the 19:04
  // "(← ljoolq friction forensics)" turn): what a session sent it, or the brain relayed, is
  // session activity — kept out of the transcript and shown only in the full log (owner 12-03:
  // "hide it by default, and only if I click on [the log button] — this is part of the logs for
  // me"). The log view renders the brain's whole record (logMsgs), these turns included
  const hideActivity = onMain && !(logOn && logMsgs);
  // the transcript as it reads on screen — swipe-history steps through these, not the hidden ones
  const shownMsgs = useMemo(() => shownTurns(msgs, hideActivity), [msgs, hideActivity]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // transcript search — an overlay, NOT a mode: text/hands-free keep running
  // underneath; the bar filters nothing, it rings matches and jumps between them
  const [searchOpen, setSearchOpen] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIdx, setMatchIdx] = useState(0);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchOpen || !q) return [];
    const out: number[] = [];
    msgs.forEach((m, i) => {
      if (hideActivity && isSessionActivity(m)) return; // not on screen: nothing to ring
      if (m.text.toLowerCase().includes(q)) out.push(i);
    });
    return out;
  }, [searchOpen, query, msgs, hideActivity]);
  // modulo-wrap so ↓ at the last match lands back on the first
  const safeIdx = matches.length
    ? ((matchIdx % matches.length) + matches.length) % matches.length
    : 0;
  const hitSet = useMemo(() => new Set(matches), [matches]);
  // jump to the active match whenever it changes — search scrolls free of
  // the bottom-stick logic. A deep link from global search (?q=…) lands on
  // the NEWEST match instead: "pick up work" means freshest context first
  const jumpNewestRef = useRef(false);
  // Tall messages (pasted dumps) center badly with scrollIntoView — the top,
  // where the match usually sits, ends up off-screen. Scroll to the first
  // <mark> inside when there is one (exact keyword, centered); otherwise pin
  // the message top below header+search bar (scroll-mt-24 on the root)
  const jumpTo = (mi: number) => {
    const el = document.querySelector(`[data-mi="${mi}"]`);
    if (!el) return;
    const mark = el.querySelector('mark');
    (mark ?? el).scrollIntoView({ block: mark ? 'center' : 'start', behavior: 'smooth' });
  };
  useEffect(() => {
    if (!matches.length) return;
    if (jumpNewestRef.current) {
      // deep link: land on the NEWEST match. Must scroll HERE — setMatchIdx
      // alone doesn't retrigger this effect when the index doesn't actually
      // change (single-hit sessions: len-1 === 0 === current) and the very
      // first landing never scrolled at all
      jumpNewestRef.current = false;
      const last = matches.length - 1;
      setMatchIdx(last);
      jumpTo(matches[last]);
      return;
    }
    jumpTo(matches[safeIdx]);
  }, [matches, safeIdx]);

  const roomRef = useRef<Room | null>(null);
  // the session the room was made for: a page that moves to another session without a remount
  // leaves that room and makes its own (a switch's client-side jump)
  const roomSlugRef = useRef('');
  // keywords-only while the deck speaks: the voice agent hears when it starts and stops
  // duplex 12-17: only a deck that is (about to be) heard counts — a held reply and a paused one
  // make no sound, so what the owner says over them is theirs
  const deckSpeaking = speech.phase === 'playing' || (speech.phase === 'loading' && !speech.held);
  // early-start speech: the reply is said in several units — the agent strips the echo of ALL of them (a unit's
  // recognition comes back when later ones are already playing), so it is told the words said so far
  const earlyEchoRef = useRef<() => string>(() => '');
  const earlyUnfinishedRef = useRef<() => boolean>(() => false); // an early reply still waits for its finished text
  const deckText = deckSpeaking ? earlyEchoRef.current() || lastSpoken().text : '';
  useEffect(() => tellDeckState(roomRef.current, deckSpeaking, deckText), [deckSpeaking, deckText]);
  const modeRef = useRef<Mode>('text');
  // the mic inside hands-free: on, or off with the reason (lib/hf-mute.ts decides every change). The ref is
  // what every mic path reads (micShut); `micOpening` = on again, the device not live yet
  const [micOff, setMicOffState] = useState<MicOff>(null);
  const micOffRef = useRef<MicOff>(null);
  const micMuted = micOff !== null;
  const [micOpening, setMicOpening] = useState(false);
  const micOpenSeqRef = useRef(0);
  // "classic": a tap sent the words — the bars read "mic off" at once, the device goes when the agent has the tap
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const sendSeqRef = useRef(0);
  const committingRef = useRef(0); // commit_turn calls still unanswered
  const owedRef = useRef(true); // the sent turn's reply is still awaited: only then does a run hold the mic off
  const sentAfterRef = useRef(0); // the newest reply's time when that turn went out
  const micRefusedHiddenRef = useRef(false); // it could not open off screen: asked again once on screen
  const micView: MicOff = micOff ?? (sending ? 'sent' : null); // what the bars show
  const micViewRef = useRef<MicOff>(null);
  micViewRef.current = micView;
  const barsDownRef = useRef<{ seen: MicOff } | null>(null); // what the bars showed when the finger went down
  function setMicOff(off: MicOff) {
    micOffRef.current = off;
    setMicOffState(off);
    saveMicOff(off);
  }
  function setSendingMic(on: boolean) {
    sendingRef.current = on;
    setSending(on);
  }
  /** hands-free begun or ended: either reason is gone, and a send on its way shuts nothing here */
  function clearMic() {
    sendSeqRef.current++;
    setSendingMic(false);
    setMicOff(micStep(convRef.current, micOffRef.current, { kind: 'hands-free' }).off);
  }
  // E2 (lib/cues.ts): the line to the voice room lost for > 2 s → two notes down; back → the same two up. In hands-free only.
  const lineCueRef = useRef<LineCue | null>(null);
  if (!lineCueRef.current)
    lineCueRef.current = new LineCue(
      {
        drop: () => {
          diagEvent('voice', 'cue: the line dropped — two notes down');
          playLineDrop();
        },
        back: () => {
          diagEvent('voice', 'cue: the line is back — two notes up');
          playLineBack();
          // the agent must not take the echo of it for words (the room may not be in roomRef yet when a fresh one just connected)
          const at = Date.now();
          const tell = (n: number) => {
            if (roomRef.current) void tellCuePlayed(roomRef.current, 'back', Date.now() - at);
            else if (n < 10) setTimeout(() => tell(n + 1), 300);
          };
          tell(0);
        },
      },
      undefined,
      undefined,
      undefined,
      () => modeRef.current === 'free'
    );
  // ── the A/B switch "classic | new" (brief5b; lib/conv.ts): a chip on the hands-free dock, kept per device ──────
  // `classic` = today's conversation (the fixes included). `new` = early start + the duck: the agent runs the first
  // (told by RPC conv_mode), the duck is its push to this page (RPC duck → lib/speech.ts).
  const [conv, setConv] = useState<Conv>('classic');
  const convRef = useRef<Conv>('classic');
  useEffect(() => {
    const c = readConv(); // after mount: the server render never knows the device's choice
    convRef.current = c;
    setConv(c);
  }, []);
  function flipConv() {
    const next: Conv = convRef.current === 'new' ? 'classic' : 'new';
    convRef.current = next; // the very next turn uses it, mid-conversation too
    setConv(next);
    writeConv(next);
    duckSpeech(false); // a reply lowered when it is flipped: full volume at once (the agent says so too)
    sendSeqRef.current++;
    setSendingMic(false);
    keptWordsRef.current = false;
    // "new" never turns the mic off by itself: one a send turned off opens now
    if (micStep(next, micOffRef.current, { kind: 'conv' }).act === 'open') void reopenMic(true);
    showNote({ glyph: '→', text: CONV_TOAST[next] }, 2_400);
    diagEvent('voice', convLine(next, 'chip flipped'));
    void tellConvMode(roomRef.current, next);
  }
  // the agent learns the choice with every room (a fresh one after a reconnect or a switch's jump)
  useEffect(() => {
    if (voiceState === 'ready') void tellConvMode(roomRef.current, conv);
  }, [conv, voiceState]);
  // F1: the agent dropped words the line cut off — it says so once (the card line + a short spoken line), never over his voice
  const lostEndRef = useRef<(lang: 'fr' | 'en') => void>(() => {});
  lostEndRef.current = (lang) => {
    showNote({ glyph: '×', text: lang === 'fr' ? 'fin de phrase perdue' : 'lost the end of that' }, 10_000);
    diagEvent('voice', 'lost the end of what you said — dropped, not sent');
    if (turnOpenRef.current || getSpeech().phase !== 'idle') return; // his voice or a reply has the room: the card says it
    startSpeech(lang === 'fr' ? "J'ai perdu la fin — tu peux répéter ?" : 'I lost the end of that — again?', slugNowRef.current);
  };
  // F1: the page in the background cuts the mic like the line does — told once it is back
  useEffect(() => {
    let hiddenAt = 0;
    const onVis = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const ms = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (ms > 1_000 && modeRef.current === 'free') void tellLineBack(roomRef.current, ms, 'background');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const unmountedRef = useRef(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // the keyboard's clipboard chip (and a drop the browser reports as input) arrives as a
  // `beforeinput` that carries files, not as a `paste`: it takes the same road (owner 12-17)
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onBefore = (ev: InputEvent) => {
      const files = filesOf(ev.dataTransfer);
      if (!files.length) return;
      ev.preventDefault();
      pasteFiles(el, files);
    };
    el.addEventListener('beforeinput', onBefore);
    return () => el.removeEventListener('beforeinput', onBefore);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holding]);
  const voicePromiseRef = useRef<Promise<Room> | null>(null);
  // self-heal reconnect: one attempt scheduled at a time, backing off while
  // it keeps failing — without this a stale room could tear down its own
  // replacement and storm LiveKit (seen 2026-09-25: ~5 reconnects/sec)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectFailsRef = useRef(0);
  // mic-norefresh2: one-shot reconnect watchdog state (armed once, never loops)
  const norefreshOnceRef = useRef(false);
  const watchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // PTT intent survives an async room connect: if the finger lifted before
  // the room was ready, the mic must not be left hot by connectVoice
  const pttWantRef = useRef(false);
  const echoesRef = useRef<Msg[]>([]);
  const lastSendRef = useRef({ sig: '', at: 0 });
  const seenRef = useRef(0);
  // the previous poll's newest message (lastKey): "something arrived" is told by key — the
  // poll window is capped at `limit`, its length never grows on a long session (arrivedAtTail)
  const pollTailRef = useRef('');
  // one messages fetch at a time; an ask that matters and finds one out gets one more after it
  const pollGateRef = useRef<ReturnType<typeof pollGate> | null>(null);
  pollGateRef.current ??= pollGate({
    hidden: () => document.hidden,
    current: () => (unmountedRef.current ? '' : slugNowRef.current),
  });
  // identity pin (herdr §1.4): the session id this view opened. Every call
  // carries it, so a session wearing the same slug — a duplicate name, or
  // the replacement of a deleted one — never answers in its place
  const pinRef = useRef('');
  const pinHeaders = (): Record<string, string> =>
    pinRef.current ? { 'X-Session-Pin': pinRef.current } : {};
  // where a copied locator names this session: the real router shape (/session/<slug>?id=<id>)
  // with the PINNED id — the list's ?id= when the view opened with one, else the first poll's
  // X-Session-Id. Empty until the pin lands: a locator without its id sends an agent nowhere
  // (the cache's instant paint must not offer id-less copies; the first poll re-renders anyway).
  const locatorHref = slug
    ? pinRef.current
      ? `${typeof window === 'undefined' ? '' : window.location.origin}/session/${slug}?id=${encodeURIComponent(pinRef.current)}`
      : ''
    : '';
  // "working…" clears only when the run is really over: opencode emits one
  // assistant message per STEP, so the first reply chunk is not the end.
  // The proxy reports the last raw message + its completed timestamp; the
  // run counts as finished only when that state is unchanged across two
  // polls (~2.5s apart) AND the completed timestamp is set (ends "|0" means
  // in-progress: user msg last or step still streaming — thinking models
  // can hold that state for minutes) AND the transcript grew since the send
  // (a stable pre-send state from the previous run must not clear it).
  const runStateRef = useRef('');
  const runStreakRef = useRef(0);
  // consecutive good polls whose last message is a COMPLETED assistant reply
  // with no live run — independent of X-Run-State / the SSE idle frame
  const quietPollsRef = useRef(0);
  // epoch ms of the last poll that actually returned data. The wedge guard
  // acts on run-state + live flag — both of which FREEZE when polls fail
  // (flaky tailnet link: diag 2026-09-29 22:07-22:12 shows GET /messages
  // failing while the run was alive). Acting on frozen evidence auto-aborts
  // healthy runs — "working in the list but nothing in the session" — so a
  // wedge verdict now requires a successful poll within the last 15s.
  const lastGoodPollRef = useRef(0);
  const totalRef = useRef(0);
  const runBaseTotalRef = useRef(0);
  // definitive "run in flight" from the proxy (its async POST resolves only
  // when the run finishes) — immune to long between-steps thinking
  const liveRef = useRef(false);
  // epoch ms the proxy last saw a run finish for this session — authoritative
  // "your run is over" even when opencode leaves a message un-completed
  const runEndedRef = useRef(0);
  // synchronous mirror of busy: the poller arms hands-free runs without
  // re-arming on every tick while one is already being watched
  const busyRef = useRef(false);
  busyRef.current = busy;
  // epoch ms of the last opencode stream event for this session (poll header
  // X-Run-Last-Event) — the wedge escape's liveness evidence
  const runLastEventRef = useRef(0);
  // mirror for the always-on run-events SSE: its handlers read the CURRENT
  // mode/room state without re-subscribing on every hands-free toggle
  const voiceStateRef = useRef<'off' | 'connecting' | 'ready'>('off');
  voiceStateRef.current = voiceState;
  // arms ONE busy-restoration check on entering a session: navigating away
  // and back (or a reload) must re-show the working indicator
  const autoArmRef = useRef('');

  /** Reset run tracking at send time so the previous run's settled state
   *  can't instantly clear the new "working…" indicator. */
  function armRunWatch() {
    const queued = busyRef.current; // already working → this send queues up
    runStateRef.current = '';
    runStreakRef.current = 0;
    quietPollsRef.current = 0;
    runBaseTotalRef.current = totalRef.current;
    // a queued message must NOT restart the elapsed counter — the working
    // period started with the first message and ends when the queue drains
    if (!queued) busyStartRef.current = Date.now();
    // mirror synchronously — setBusy(true) only lands on the next render,
    // and back-to-back sends would otherwise each see "not busy yet"
    busyRef.current = true;
    busyBeatRef.current = 0;
    diagEvent(
      'busy',
      queued
        ? `arm ${slug} (QUEUED — timer keeps running, ${Math.round((Date.now() - busyStartRef.current) / 1000)}s)`
        : `arm ${slug} (send)`
    );
  }
  const wedgeFiredRef = useRef(false);
  // since when the SAME newest-message state (`<msgid>|0|user`, no live run, brain idle, fresh polls)
  // has stood unchanged — the wedge guard counts from here, not from the first send (duplex 12-23
  // 21:24:59: the owner's 2nd voice turn, 4 s old, was aborted because the busy period began 38 s
  // earlier with run 1). `at` 0 = no candidate.
  const wedgeSeenRef = useRef({ state: '', at: 0 });
  // when the newest-message state last CHANGED (as the ticker saw it) — the event-quiet corpse
  // escape never counts a stall that began before the newest message came in
  const stateSeenRef = useRef<{ state: string | null; at: number }>({ state: null, at: 0 });
  // 10s heartbeat cadence for the busy metrics (avoids a log line per second)
  const busyBeatRef = useRef(0);
  // epoch ms the current busy period started — the "working… Ns" counter is
  // derived from it so a page refresh keeps the TRUE elapsed time
  const busyStartRef = useRef(Date.now());

  /** Show the user's own message instantly; the poll reconciles later. */
  function addEcho(text: string, images: string[] = [], before = 0, files: FileChip[] = []) {
    const m: Msg = { role: 'user', text: text || ATTACH_ONLY, images, files, time: Date.now() };
    stickRef.current = true;
    // a poll that raced the POST may already hold the server's copy — an echo
    // on top of it is the doubled bubble (the echo filter only runs per poll)
    const has = (list: Msg[]) => list.filter((x) => echoLanded(m, x)).length;
    if (has(msgsRef.current) > before) return;
    echoesRef.current = [...echoesRef.current, m];
    setMsgs((prev) => (has(prev) > before ? prev : [...prev, m]));
    stickRef.current = true;
  }

  /** Discord-style growth: 1 line up to ~4, then internal scroll. */
  function autogrow(el: HTMLTextAreaElement) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }

  // --- composer history recall (req: ArrowUp/Down on PC, slide on the
  // textarea on phone — right = past messages, left = back toward the
  // draft; past the newest = back to "no message" i.e. the live draft) ---
  // the history is the session's own user messages (typed + voice), so it
  // survives reloads; file fences are stripped via userProse
  const sentHistory = useMemo(
    () =>
      msgs
        .filter((m) => m.role === 'user')
        // a recalled message has no pictures with it: their image markers would dangle
        .map((m) => {
          const said = withoutResent(userProse(m.text));
          return m.images?.length ? withoutMarkers(said) : said;
        })
        .filter((t) => t.trim() && t !== ATTACH_ONLY),
    [msgs]
  );
  // null = live draft; 0..n-1 = index into sentHistory (0 = oldest)
  const [histPos, setHistPos] = useState<number | null>(null);
  const histPosRef = useRef<number | null>(null);
  const draftRef = useRef('');

  /** Put the recalled text in the composer: state + caret at end + autogrow. */
  function setRecalled(text: string) {
    setInput(text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.setSelectionRange(el.value.length, el.value.length);
      autogrow(el);
    });
  }

  function recall(dir: 'older' | 'newer') {
    const hist = sentHistory;
    if (!hist.length) return;
    if (dir === 'older') {
      if (histPosRef.current === null) {
        draftRef.current = input; // park the live draft
        histPosRef.current = hist.length - 1; // newest sent message
      } else {
        histPosRef.current = Math.max(0, histPosRef.current - 1);
      }
      histPosRef.current = Math.max(0, histPosRef.current);
      setHistPos(histPosRef.current);
      setRecalled(hist[histPosRef.current]);
    } else {
      if (histPosRef.current === null) return; // already live — nothing newer
      if (histPosRef.current >= hist.length - 1) {
        // past the newest → back to the live draft ("no message")
        histPosRef.current = null;
        setHistPos(null);
        setRecalled(draftRef.current);
        draftRef.current = '';
        return;
      }
      histPosRef.current += 1;
      setHistPos(histPosRef.current);
      setRecalled(hist[histPosRef.current]);
    }
  }

  /** Manual edit while browsing history → that text is the live draft now. */
  function liveEdit(text: string) {
    if (histPosRef.current !== null) {
      histPosRef.current = null;
      setHistPos(null);
      draftRef.current = '';
    }
    setInput(text);
  }

  const histChip =
    histPos !== null && sentHistory.length > 0
      ? `history ${histPos + 1}/${sentHistory.length}`
      : '';
  // phone: slide on the textarea itself (touch only — a mouse-drag there
  // must stay text selection; PC uses the arrow keys)
  const taSwipeRef = useSwipeX<HTMLTextAreaElement>({
    threshold: 56,
    touchOnly: true,
    onCommit: recall,
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null); // a full-page skin: the room above a chat shorter than the screen
  // auto-scroll only while the user is parked at (or near) the bottom;
  // scrolling up to read history must not be fought by the poller
  const stickRef = useRef(true);
  const topRef = useRef(0); // the transcript's scrollTop at its last scroll event
  // scrolled up (owner 11-24): the reader's place, taken just before a poll swaps the list in and
  // put back before paint — the text being read never moves, even as the 60-message window slides
  const anchorRef = useRef<Anchor | null>(null);
  // the newest message's key: a change while scrolled up shows the "new messages ↓" pill
  const lastKeyRef = useRef('');
  const [newBelow, setNewBelow] = useState(false);
  // the transcript height at the last follow-snap: a poll that changed nothing (every poll hands
  // over a new list) must not pull a reader a few px up back down
  const snapHRef = useRef(0);
  const keepPlace = () => {
    const sc = scrollRef.current;
    anchorRef.current = null;
    if (!sc || stickRef.current) return;
    const els = sc.querySelectorAll<HTMLElement>('[data-mid]');
    anchorRef.current = pickAnchor(
      (function* () {
        for (const el of els) {
          const r = el.getBoundingClientRect();
          yield { id: el.dataset.mid || '', top: r.top, bottom: r.bottom };
        }
      })(),
      sc.getBoundingClientRect().top
    );
  };
  // a worn skin's dock is taller than the composer: the switch to hands-free takes that height off the transcript, and its end
  // would stay under the dock until the next poll. Whoever sits at the end stays there, before the frame is painted.
  const skinned = !!worn && skinMain;
  useEffect(() => {
    const sc = scrollRef.current;
    if (!skinned || !sc) return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) sc.scrollTop = sc.scrollHeight;
    });
    ro.observe(sc);
    return () => ro.disconnect();
  }, [skinned]);
  const jumpToNewest = () => {
    const sc = scrollRef.current;
    stickRef.current = true;
    setNewBelow(false);
    if (sc) sc.scrollTop = sc.scrollHeight;
  };

  useEffect(() => {
    Promise.all([params, searchParams]).then(([p, sp]) => {
      // voice tests on (settings): MAIN is never opened — never joined as a
      // room, never written — its test twin opens instead
      const twin = voiceTestRedirect(p.slug);
      if (twin) {
        diagEvent('voice', `voice tests on — ${p.slug} opens ${twin}`);
        router.replace(`/session/${twin}`);
        return;
      }
      setVoiceTest_(p.slug === VOICE_TEST_SLUG && voiceTestOn());
      setSlug(p.slug);
      echoesRef.current = [];
      seenRef.current = 0;
      pollTailRef.current = '';
      stickRef.current = true;
      topRef.current = 0;
      anchorRef.current = null;
      lastKeyRef.current = '';
      snapHRef.current = 0;
      setNewBelow(false);
      setLimit(60);
      // composer recall resets with the session: no history position, no
      // parked draft leaking across sessions
      histPosRef.current = null;
      setHistPos(null);
      draftRef.current = '';
      // fresh view: the previous session's run tracking must not leak in —
      // the first poll below may restore busy if a run is live here
      setBusy(false);
      brainBusyRef.current = false;
      setBrainBusy(false);
      failedBefore.current = null;
      failedSeen.current = '';
      setFailedRun('');
      setError('');
      setPeerOfflineMs(null);
      runStateRef.current = '';
      runStreakRef.current = 0;
      runBaseTotalRef.current = 0;
      totalRef.current = 0;
      liveRef.current = false;
      autoArmRef.current = p.slug;
      // the session this view opened (the list's ?id=, else the first poll's
      // X-Session-Id) — set before the slug lands, so the first poll is
      // already pinned
      pinRef.current = sp.id || '';
      setLogMsgs(null);
      // per-session draft: typing here, leaving, coming back must restore it
      // …and its files with it: a pasted picture's marker in the text needs its chip (R1221-12).
      // The REFs are with the brain already: the chips come back ready, the thumbnail from there
      // (the same session again — only its ?id= moved — keeps the chips it has: one may be uploading)
      if (chipsSlugRef.current !== p.slug) {
        let kept: FileRef[] = [];
        try {
          kept = loadDraftFiles(localStorage, p.slug);
        } catch {
          /* private mode */
        }
        for (const a of attachmentsRef.current) if (a.preview) URL.revokeObjectURL(a.preview);
        pendingAttachRef.current = [];
        chipsSlugRef.current = p.slug;
        attachmentsRef.current = kept.map((ref) => ({
          key: ++attachKeyRef.current,
          name: ref.name,
          mime: ref.mime,
          ref,
          ...(isImageMime(ref.mime) && { preview: fileUrl(ref) }),
        }));
        setAttachments(attachmentsRef.current);
      }
      try {
        const draft = localStorage.getItem('oz-draft:' + p.slug) || '';
        setInput(draft);
        if (draft) {
          requestAnimationFrame(() => {
            if (inputRef.current) autogrow(inputRef.current);
          });
        }
      } catch {
        /* private mode */
      }
      // instant paint from the session cache while the fresh fetch runs
      try {
        const raw = sessionStorage.getItem('oz-cache:' + p.slug);
        if (raw) {
          const c = JSON.parse(raw);
          if (Array.isArray(c.msgs) && c.msgs.length) {
            setMsgs(c.msgs);
            setTotal(c.total || c.msgs.length);
            seenRef.current = c.msgs.length;
            requestAnimationFrame(() => {
              const el = scrollRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            });
          }
        }
      } catch {
        /* no cache */
      }
    });
  }, [params, searchParams]);

  // PC tab shows which session you're in: "Bifrost - <slug>"; leaving the
  // session view (unmount) restores the plain title
  useEffect(() => {
    document.title = slug ? `Bifrost - ${slug}` : 'Bifrost';
    return () => {
      document.title = 'Bifrost';
    };
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    fetch('/api/tree', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((rows) => {
        if (!live || !Array.isArray(rows)) return;
        setTree(rows as TreeRow[]);
        setTreeSlug(slug);
      })
      .catch(() => {}); // no tree (opencode, old brain): nothing new shows
    return () => {
      live = false;
    };
  }, [slug, total, busy]);
  // the card of the session this view opened (pinned id, else its slug) —
  // MAIN has none to show: it is the door, not a managed session
  const me = isMainSlug(slug)
    ? undefined
    : tree.find((r) =>
        pinRef.current ? r.id === pinRef.current : slugify(r.title || '') === slug
      );
  const card = me?.card?.status ? me.card : null;
  // Decision 3: a session that lives on another computer names it, and wears its world when one
  // was picked for it (none picked: the app's own world, like every page — lib/worlds.ts)
  const [homeRoot, setHomeRoot] = useState('');
  // undefined until the first layout effect: the pre-paint's world stays (lib/worlds.ts)
  const [remoteWorld, setRemoteWorld] = useState<WorldId | null | undefined>(undefined);
  useEffect(() => {
    let known = '';
    try {
      known = localStorage.getItem(HOME_ROOT_KEY) || '';
    } catch {
      /* private mode */
    }
    setHomeRoot(known);
    if (known) return;
    // a phone that opens this page first (no root list visited yet) has no name for its home root: the brain's tree has it,
    // so the `sessions` icon opens this root's list in every entry path (asked again while it does not answer)
    let live = true;
    void learnHomeName(() => rootsTree(60_000), () => live).then((n) => {
      if (!live || !n) return;
      setHomeRoot(n);
      try {
        localStorage.setItem(HOME_ROOT_KEY, n);
      } catch {
        /* private mode */
      }
    });
    return () => {
      live = false;
    };
  }, []);
  const sessionRoot = me?.card?.root && me.card.root !== homeRoot ? me.card.root : null;
  const sessionRootRef = useRef<string | null>(null);
  sessionRootRef.current = sessionRoot;
  // the root the header's keys lead into: the tree's word, and until it has answered the one this phone last heard the session on
  const keyRoot = sessionRoot ?? (!me && slug ? cachedSessionRoot(routeSlug) : null);
  // `sessions`: this root's own list (home: its screen; another computer: its page)
  const listHref = keyRoot ? `/roots/${encodeURIComponent(keyRoot)}` : homePathOf(homeRoot);
  // rev 2.7 header (addendum 15): which keys this page has, the ⋮ menu, and the asks count that is the sessions icon's badge
  const newHead = useNewHeader();
  const hk = headKeys(skinMain ? 'main' : 'session');
  // rev 3.0 (item 7): a MAIN page's header names its root (home's MAIN: home's name; another root's MAIN, `main-<root>`: that root);
  // every other session keeps its slug. The name is still the link to this page's own session settings.
  const mainPage = onMain || remoteMain || (!!sessionRoot && slug === proxySlug(sessionRoot));
  // apps offered to this MAIN's root: bifrost's own cards, drawn from the brain's record (never from a message)
  const offerRoot = mainPage ? (onMain ? homeRoot : (keyRoot ?? '')) : '';
  const { offers, reload: reloadOffers } = useOffers(offerRoot, msgs.length);
  // a card that arrives under the newest message stays in view, as a message would
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    if (sc && offers.length && stickRef.current) sc.scrollTop = sc.scrollHeight;
  }, [offers.length]);
  // (a root's name is drawn in caps by CSS, addendum 22 C2; a session's own title as it was typed)
  const rootName = onMain
    ? homeRoot
    : remoteMain || (sessionRoot && slug === proxySlug(sessionRoot))
      ? rootLabelText || sessionRoot
      : '';
  const headName = rootName || slug;
  // a MAIN page's name comes with the trees' answers: until then its header shows the address (`main-sigyn`), so the page is not complete
  useDressHold(
    isMainSlug(routeSlug)
      ? !homeRoot
      : routeSlug.startsWith('main-') &&
          !(slug && treeSlug === slug && (!sessionRoot || rootRows.length > 0))
  );
  // rev 3.1 (owner 12-24 14:02): on a MAIN page the name opens the ROOT's settings page at its MAIN block (home: /settings#main; another root:
  // /roots/<root>/settings#main); any other session's name opens its own settings, as it always did
  const nameHref = mainPage
    ? (sessionRoot ? rootHref(sessionRoot, rootRows, '/settings') : '/settings') + '#main'
    : `/session/${slug}/settings`;
  // details, search and the context sheet are overlays too: the phone's back closes the one on top (ADDENDUM-16 c)
  useOverlayEntry(headOpen, () => setHeadOpen(false));
  useOverlayEntry(searchOpen, () => setSearchOpen(false));
  useOverlayEntry(ctxOpen, () => setCtxOpen(false));
  useOverlayEntry(!!linked, () => setLinked(null));
  useEffect(() => {
    if (!linkedNote) return;
    const t = setTimeout(() => setLinkedNote(''), 6000);
    return () => clearTimeout(t);
  }, [linkedNote]);
  const asks = useRootAsks(keyRoot, newHead);
  const asksN = asks ?? skinSnap?.counts.needs ?? 0;
  // the skin this page wears is its root's: home's for MAIN and home's sessions; before the tree has
  // answered, the root this phone last heard the session on (lib/worlds.ts)
  useSkinScope(
    isMainSlug(slug) ? null : slug && treeSlug === slug ? sessionRoot : cachedSessionRoot(routeSlug)
  );
  // until this view's own /api/tree answer, the computer it lives on is the server's word at load
  // (app/session/[slug]/layout.tsx seeds it; the route's slug is there at once, `slug` only after
  // the params promise): its world is on from the first paint, never home's first (owner 12-03)
  const treeHere = !!slug && treeSlug === slug;
  useLayoutEffect(() => {
    if (!treeHere) {
      const r = cachedSessionRoot(routeSlug);
      setRemoteWorld(r ? cachedRootTheme(r) : null);
      return;
    }
    cacheSessionRoot(slug, sessionRoot);
    setRemoteWorld(sessionRoot ? cachedRootTheme(sessionRoot) : null);
  }, [treeHere, routeSlug, slug, sessionRoot]);
  useEffect(() => {
    if (!sessionRoot) return;
    let live = true;
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<RootsTree>) : null))
      .then((t) => {
        if (!live || !t) return;
        cacheTreeThemes(t);
        if (t.home?.name) setHomeRoot(t.home.name);
        if (t.home?.name === sessionRoot) {
          setRemoteWorld(null);
          return;
        }
        const r = t.roots.find((x) => x.id === sessionRoot);
        setRemoteWorld(chosenWorld(r?.theme, r?.theme_rev));
        setRootLabelText(r?.name?.trim() || '');
        setRootRows(rowsOfTree(t));
        // this page is the root's MAIN when its pinned proxy is the one the tree names as that root's MAIN
        const pin = new URLSearchParams(location.search).get('id');
        setRemoteMain(!!pin && !!r?.main_proxy && r.main_proxy === pin);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sessionRoot]);
  useScopedTheme(remoteWorld);
  // the artifacts key's unseen count. MAIN and a home session count the app's gallery; a session that lives on another root carries
  // THAT root's (12-01: the header of main-omarchy-lab had none — only home's MAIN had one): its files, its watermarks
  // (lib/artifact-read forRoot)
  useEffect(() => {
    if (!slug) return;
    const from = isMainSlug(slug) ? null : keyRoot;
    let live = true;
    const url = from ? `/api/roots/${encodeURIComponent(from)}/artifacts` : '/api/artifact';
    type Files = { name: string; mtime: number }[];
    const load = () =>
      fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((a: Files | { home?: boolean; artifacts?: Files } | null) => {
          const files = Array.isArray(a) ? a : a?.artifacts;
          if (!live || !a || !Array.isArray(files)) return;
          const seen = forRoot(Array.isArray(a) || a.home === true ? null : from, files);
          seenInit(seen);
          setUnseenArts(countUnseen(seen));
        })
        .catch(() => {});
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 10_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [keyRoot, slug]);
  // every session page carries the key (addendum 22 C1): a home session's is the app's gallery, back to that session
  const artifactsHref = isMainSlug(slug)
    ? '/artifacts?from=main'
    : keyRoot
      ? `/roots/${encodeURIComponent(keyRoot)}/artifacts?from=${encodeURIComponent(slug)}`
      : `/artifacts?from=${encodeURIComponent(slug)}`;
  const sessions = useMemo(() => tree.map((r) => ({ id: r.id, title: r.title || '' })), [tree]);
  const routes = isMainSlug(slug) ? sessions : undefined;

  // deep link from global search: /session/<slug>?q=… opens the search
  // overlay pre-filled; once transcripts load the jump effect lands on the
  // newest match (jumpNewestRef)
  useEffect(() => {
    searchParams.then((p) => {
      const q = (p.q || '').trim();
      if (!q) return;
      jumpNewestRef.current = true;
      setSearchOpen(true);
      setQuery(q);
    });
  }, [searchParams]);

  // a link to one message (R1227-19): /session/<slug>?id=…&msg=… opens that message on top of the chat, however old it
  // is. The param leaves the address at once (a reload opens the chat, a second tap on the link opens the message
  // again); that re-keys the page, so the message waits outside it (lib/msg-link.ts)
  useEffect(() => {
    let live = true;
    void Promise.all([params, searchParams]).then(([p, sp]) => {
      if (!live) return;
      if (isMsgId(sp.msg)) {
        want({ slug: p.slug, pin: sp.id || '', msg: sp.msg });
        const q = new URLSearchParams(window.location.search);
        q.delete(MSG_PARAM);
        const rest = q.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
      }
      const w = wantedFor(p.slug);
      if (!w) return;
      const failed = (why: string) => {
        if (!live) return;
        want(null);
        setLinkedNote(why);
      };
      fetch(`/api/session/${p.slug}/messages?around=${w.msg}`, {
        cache: 'no-store',
        headers: w.pin ? { 'X-Session-Pin': w.pin } : {},
        signal: AbortSignal.timeout(20_000),
      })
        .then(async (r) => {
          const d = await r.json().catch(() => null);
          if (!live) return;
          const at = Array.isArray(d) ? d.findIndex((m: Msg) => m.id === w.msg) : -1;
          if (at < 0) return failed(r.status === 404 ? 'that message is not in this session' : 'could not open that message');
          want(null);
          setLinked({ msgs: d, at });
        })
        .catch(() => failed('could not open that message'));
    });
    return () => {
      live = false;
    };
  }, [params, searchParams]);

  const fetchMsgs = useCallback(
    async (lim?: number) => {
      try {
        const want = lim ?? limit;
        const r = await fetch(`/api/session/${slug}/messages?limit=${want}`, {
          cache: 'no-store',
          headers: pinHeaders(),
          signal: AbortSignal.timeout(10_000),
        });
        // the full log (header 'log'): the same transcript with the internal
        // turns and every tool call — read beside the clean one, which keeps
        // driving the run state, voice and read marks
        if (logRef.current) {
          void fetch(`/api/session/${slug}/messages?limit=${want}&log=1`, {
            cache: 'no-store',
            headers: pinHeaders(),
            signal: AbortSignal.timeout(10_000),
          })
            .then((lr) => (lr.ok ? lr.json() : null))
            .then((d) => {
              if (Array.isArray(d) && logRef.current) setLogMsgs(d);
            })
            .catch(() => {});
        }
        if (r.status === 404) {
          const d = await r.json().catch(() => ({}));
          if (d.code === 'session_gone') setError(GONE);
        }
        if (r.ok) {
          // an offline copy is no good poll: the wedge guards act only on fresh proof of the run
          // (lastGoodPollRef within 15 s), and a copy proves nothing about it
          const offlineMs = offlineAge(r.headers);
          if (offlineMs === null) lastGoodPollRef.current = Date.now();
          setPeerOfflineMs(offlineMs);
          if (!pinRef.current) pinRef.current = r.headers.get('X-Session-Id') || '';
          const raw: Msg[] = await r.json();
          // v1 onboarding sessions (still in the store): the prompt was setup
          // for the brain, never shown; its closing marker never for eyes
          const onb = isOnboardingSlug(slug);
          const fresh = raw
            .filter((m) => !(onb && m.role === 'user' && isOnboardPrompt(m.text)))
            .map((m) =>
              m.role === 'assistant' && m.text.includes('[[')
                ? { ...m, text: stripMarkers(m.text) }
                : m
            );
          const totalCount =
            Number(r.headers.get('X-Total-Count') || raw.length) - (raw.length - fresh.length);
          setTotal(totalCount);
          totalRef.current = totalCount;
          if (offlineMs !== null) {
            // the last known transcript, shown as it is: no run state, busy, voice or read mark is
            // taken from it (its X-Run-State says `offline`; nothing here may move the streaks)
            keepPlace();
            setMsgs([...fresh, ...echoesRef.current.filter((e) => !fresh.some((m) => echoLanded(e, m)))]);
            return;
          }
          const st = r.headers.get('X-Run-State') || '';
          liveRef.current = r.headers.get('X-Run-Live') === '1';
          const brainNow = r.headers.get('X-Run-Busy') === '1';
          if (brainNow !== brainBusyRef.current) {
            brainBusyRef.current = brainNow;
            if (brainNow) {
              // the run's own start when the transcript shows it (its un-completed step)
              const stepId = (r.headers.get('X-Run-State') || '').split('|')[0];
              const step = fresh.find((m) => m.id === stepId && m.role === 'assistant');
              brainSinceRef.current = Math.min(Date.now(), step?.time || Date.now());
              setBrainSecs(Math.max(0, Math.round((Date.now() - brainSinceRef.current) / 1000)));
            }
            diagEvent('busy', `${slug} brain run ${brainNow ? 'seen' : 'over'} (page busy=${busyRef.current ? 'yes' : 'no'})`);
            setBrainBusy(brainNow);
          }
          const failed = r.headers.get('X-Run-Failed') || '';
          failedBefore.current ??= failed;
          setFailedRun(failed === failedBefore.current ? '' : failed);
          // its message is not in the list (it has no words), so nothing below would see this run end: "working" would stay
          if (failed && failed !== failedSeen.current && failed !== failedBefore.current && busyRef.current) {
            diagEvent('busy', `clear ${slug}: the run failed`);
            setBusy(false);
            noReplyComingRef.current();
          }
          failedSeen.current = failed;
          const liveSinceMs = Number(r.headers.get('X-Run-Live-Since') || 0);
          runEndedRef.current = Number(r.headers.get('X-Run-Ended') || 0);
          runLastEventRef.current = Number(r.headers.get('X-Run-Last-Event') || 0);
          // "id|completed|lastRole" — completed=0 while a step runs or the
          // last raw message is the user's own prompt
          const [, done] = st.split('|');
          // a voice switch's line is no turn: the brain appends it while a run may still go
          const lastRaw = [...fresh].reverse().find((m) => !isSwitchLine(m));
          quietPollsRef.current =
            !liveRef.current && lastRaw?.role === 'assistant' && lastRaw.done === true
              ? quietPollsRef.current + 1
              : 0;
          if (st && st === runStateRef.current) {
            runStreakRef.current += 1;
          } else {
            // metric: every transcript/run-state transition, with what the
            // client saw — this is the primary "why is it still working" trail
            diagEvent(
              'run',
              `${slug} → ${st || '(none)'} live=${liveRef.current ? 1 : 0} total=${totalCount}`
            );
            runStateRef.current = st;
            // fresh state that already shows a completed run = seen once
            runStreakRef.current = done === '0' ? 0 : 1;
          }
          // entry arm: a prompt was sent before navigating away (or the run
          // is live from another client) → bring the working indicator back.
          // Stale unanswered prompts (aborted/failed, past the TTL) must NOT
          // re-arm — nothing is running there
          if (autoArmRef.current === slug) {
            autoArmRef.current = '';
            const lastMsg = fresh[fresh.length - 1];
            const lastT = lastMsg?.time || 0;
            const freshPrompt = st.endsWith('|0|user') && lastT > Date.now() - PENDING_TTL_MS;
            // a streaming step ("|0|assistant") is a live run too — voice
            // prompts bypass the proxy so their only trace is the transcript.
            // Freshness-gated: a hours-old un-completed step is opencode
            // bookkeeping debris, not a run
            const streamingStep =
              st.endsWith('|0|assistant') && lastT > Date.now() - PENDING_TTL_MS;
            if (liveSinceMs || liveRef.current || freshPrompt || streamingStep) {
              runBaseTotalRef.current = totalCount;
              // true elapsed: proxy-tracked start, else the last message's
              // time (best available estimate for voice-driven runs)
              const since = liveSinceMs || lastT || Date.now();
              busyStartRef.current = since;
              const elapsed = Math.max(0, Math.round((Date.now() - since) / 1000));
              setBusySecs(elapsed);
              setBusy(true);
              const via = liveSinceMs ? 'live' : streamingStep ? 'step' : 'prompt';
              diagEvent('busy', `arm ${slug} (entry ${via}) elapsed=${elapsed}s`);
            }
          }
          // backgrounded + the run's final answer landed = notify (a bare
          // assistant message is not enough — steps land mid-run)
          const lastFresh = fresh[fresh.length - 1];
          const arrived = arrivedAtTail(pollTailRef.current, fresh);
          pollTailRef.current = lastKey(fresh);
          // hands-free has no local send: the agent commits turns itself, so
          // the poll must arm the working indicator when new user speech
          // lands — otherwise nothing on screen reacts until a page reload.
          // EXCEPT the phone's own echo (pwa-flow-fix 11-03): a prompt that
          // matches what the deck just said is the mic hearing the speaker —
          // discarded: no working indicator, no answer treated as ours.
          if (
            modeRef.current === 'free' &&
            !busyRef.current &&
            !failed && // over already, without an answer
            arrived &&
            lastFresh?.role === 'user'
          ) {
            if (isEchoTranscript(lastFresh.text)) {
              diagEvent('voice', 'echo discard: prompt matches the spoken reply');
              echoDiscardedAtRef.current = lastFresh.time;
            } else {
              setBusy(true);
              armRunWatch();
            }
          }
          if (
            document.hidden &&
            runStreakRef.current >= 1 &&
            lastFresh?.role === 'assistant' &&
            arrived
          ) {
            void notifyReply(slug);
          }
          // keep optimistic echoes until the server transcript catches up
          const echoes = echoesRef.current.filter((e) => !fresh.some((m) => echoLanded(e, m)));
          keepPlace();
          setMsgs([...fresh, ...echoes]);
          try {
            if (JSON.stringify(fresh).length < 300_000) {
              sessionStorage.setItem(
                'oz-cache:' + slug,
                JSON.stringify({ msgs: fresh, total: totalCount })
              );
            }
          } catch {
            /* quota — skip cache */
          }
        }
      } catch {
        /* transient */
      }
    },
    [slug, limit]
  );
  // `follow`: run ended, after a send, load more — never the timer tick (lib/poll-gate.ts).
  // Backgrounded mobile tabs freeze in-flight polls for minutes and then fail in a
  // burst on resume — the gate never polls while hidden, never overlaps
  const loadMsgs = useCallback(
    (ask?: PollAsk) => pollGateRef.current!.ask(slug, fetchMsgs, ask),
    [slug, fetchMsgs]
  );

  useEffect(() => {
    loadMsgs();
    const t = setInterval(() => void loadMsgs(), 2500);
    // visibility metric + catch-up: log hide/show with the busy state at the
    // moment of the transition (background freeze is the #1 suspect for
    // stale indicators), then two polls back-to-back — the busy-clear needs
    // two identical run states, and after a long background freeze the first
    // poll only SEEDS the streak — without the second, a finished run shows
    // a stale "working… 700s+" until the user interacts (re-arming wrongly)
    const onVisible = () => {
      diagEvent(
        'vis',
        `${slug} → ${document.hidden ? 'hidden' : 'visible'}` +
          (document.hidden || !busyRef.current
            ? ` busy=${busyRef.current ? 'yes' : 'no'}`
            : ` busy=${Math.round((Date.now() - busyStartRef.current) / 1000)}s`)
      );
      if (document.hidden) return pollGateRef.current!.drop();
      void loadMsgs().then(() => loadMsgs());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadMsgs]);

  useEffect(() => {
    seenRef.current = Math.max(seenRef.current, msgs.length);
    // everything on screen counts as read — the list drops its unread badge
    const lastT = msgs.length ? msgs[msgs.length - 1].time : 0;
    if (slug && lastT) markRead(slug, lastT);
    // MAIN: a turn only session activity added is nothing new to read — the pill waits for the
    // coordinator's reply to it (by the page, not the log view: opening the log is no arrival)
    const last = lastKey(shownTurns(msgs, onMain));
    const arrived = !!lastKeyRef.current && !!last && last !== lastKeyRef.current;
    lastKeyRef.current = last;
    if (!stickRef.current) {
      if (arrived) setNewBelow(true);
      return;
    }
    // hard snap (scrollIntoView races late layout from images/fonts). Each one asks again: the
    // reader may have scrolled up since this list landed (a late snap yanked them back down).
    // Only for something new — a message arrived, or the transcript grew (a reply streaming in,
    // an image laid out): a poll that changed nothing leaves the reader where they are
    const snap = (force = false) => {
      const el = scrollRef.current;
      if (!el || !stickRef.current) return;
      if (!force && el.scrollHeight === snapHRef.current) return;
      el.scrollTop = el.scrollHeight;
      snapHRef.current = el.scrollHeight;
    };
    snap(arrived || !snapHRef.current);
    requestAnimationFrame(() => snap());
    const t = setTimeout(() => snap(), 300);
    return () => clearTimeout(t);
  }, [msgs, onMain]);
  // scrolled up: the message the reader was on goes back to the exact spot, before paint
  useLayoutEffect(() => {
    const a = anchorRef.current;
    anchorRef.current = null;
    const sc = scrollRef.current;
    if (!a || !sc || stickRef.current) return;
    const el = sc.querySelector<HTMLElement>(`[data-mid="${CSS.escape(a.id)}"]`);
    if (!el) return;
    const shift = anchorShift(a, el.getBoundingClientRect().top - sc.getBoundingClientRect().top);
    if (Math.abs(shift) >= 1) sc.scrollTop += shift;
  }, [msgs]);
  // the full log follows the bottom the same way while you sit there
  useEffect(() => {
    const el = scrollRef.current;
    if (logMsgs && el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [logMsgs]);

  // "working… Ns" for a run this page did not send — the busy ticker below only runs for its own
  useEffect(() => {
    if (!brainBusy || busy) return;
    const t = setInterval(
      () => setBrainSecs(Math.max(0, Math.round((Date.now() - brainSinceRef.current) / 1000))),
      1000
    );
    return () => clearInterval(t);
  }, [brainBusy, busy]);

  useEffect(() => {
    if (!busy) return;
    wedgeFiredRef.current = false;
    wedgeSeenRef.current = { state: '', at: 0 };
    stateSeenRef.current = { state: null, at: 0 }; // null: the first state seen is the baseline, not a change
    // escape window for the event-quiet corpse guard below. Default 5 min —
    // well over the longest silent-but-alive tool call (`sleep 45` measured
    // ~50s quiet) and 3x faster than the 09-30 incident's effective 15 min.
    // The `stall` URL param shrinks it for the e2e regression only.
    const stallMs =
      Number(new URLSearchParams(window.location.search).get('stall') || 0) * 1000 || 300_000;
    // elapsed derives from busyStartRef (true run start — survives refresh)
    const t = setInterval(() => {
      const sec = Math.max(0, Math.round((Date.now() - busyStartRef.current) / 1000));
      setBusySecs(sec);
      // heartbeat metric: every 10s of busy, record exactly WHY it's still
      // busy — live flag, clear-condition streak, run state, transcript growth
      if (sec - busyBeatRef.current >= 10) {
        busyBeatRef.current = sec;
        diagEvent(
          'busy',
          `tick ${slug} ${sec}s live=${liveRef.current ? 1 : 0} ` +
            `streak=${runStreakRef.current}/2 ${runStateRef.current || '(none)'} ` +
            `total=${totalRef.current}/${runBaseTotalRef.current}`
        );
      }
      // done = the proxy no longer reports a live run, two consecutive polls
      // saw the same run state, that state is a COMPLETED assistant message
      // (mid part "0" = in-progress — thinking models can hold it for
      // minutes), and the transcript grew past what existed at send time
      // heuristic: stable completed state across two polls…
      const settled = runStreakRef.current >= 2 && runStateRef.current.split('|')[1] !== '0';
      // …or the proxy itself saw the run finish after this busy period began
      // (opencode sometimes ends a run leaving completed=0 on the last
      // message — without this the indicator would stick forever)
      const endedAfterStart = !liveRef.current && runEndedRef.current > busyStartRef.current;
      // …or the transcript alone says so: two good polls in a row with no
      // live run and a completed assistant reply last. A dropped SSE 'idle'
      // frame leaves X-Run-State unseeded / total at its base (owner phone
      // 11-11: streak 4/2, live=0, reply 951/951 done, busy never cleared)
      const quietClear = quietPollsRef.current >= 2 && !liveRef.current;
      if (
        quietClear ||
        ((settled || endedAfterStart) &&
          totalRef.current > runBaseTotalRef.current &&
          !liveRef.current)
      ) {
        diagEvent('busy', `clear ${slug} after ${sec}s`);
        setBusy(false);
        busyBeatRef.current = 0;
        runStreakRef.current = 0;
        quietPollsRef.current = 0;
        clearAsked(slug);
        // arrival wait with no SSE idle in hand (subscribed late, run ended
        // between polls): nudge the same speak path idle would have taken,
        // or the mic stays paused forever (req 09-30)
        if (
          modeRef.current === 'free' &&
          freeCycleRef.current === 'processing' &&
          // R1231-27: a reply said early counts as spoken from its first sentence, but it is not over before its
          // finished text is matched — with the idle lost it stayed "being said" and the next reply was refused
          (earlyUnfinishedRef.current() || ((arrivedBusyRef.current || quietClear) && !freeSpokeMsgRef.current)) &&
          !runIdleRef.current
        ) {
          diagEvent('voice', 'the run is over (seen by the poll, its idle event did not come)');
          arrivedBusyRef.current = false;
          // an early reply keeps this turn's own floor: what was "played" last is stamped with its first sound, later
          // than the message it is matched with
          if (!earlyUnfinishedRef.current()) {
            freeWaitSinceRef.current = 0;
            speakFloorRef.current = openPlayedRef.current;
          }
          runIdleRef.current = true;
          setIdleTick((t) => t + 1);
          armFreeEscape(15_000, 'arrival busy-clear: no speech started in 15s');
        }
        if (document.hidden) void notifyReply(slug);
        return;
      }
      // wedge guard: 30s busy, NO live run, the LAST raw message is still
      // the user's own prompt → the runner never picked the message up
      // (hung earlier run, dead queue). Abort so the session un-wedges;
      // the prompt stays in the transcript, user can resend.
      // Poll-freshness gate: a frozen |0|user from FAILED polls is not
      // evidence (2026-09-29: flaky link froze the state, the guard
      // aborted a healthy 5-minute run) — only abort on fresh proof.
      // Not while the brain says it runs this session (X-Run-Busy): then the
      // runner HAS it — the prompt waits behind a turn (12-02 19:59: MAIN's
      // prompt behind a lead's hour-long turn; the owner opened the page and
      // this guard aborted the live turn). A dead run there is the corpse
      // escape's below (no stream event for the stall window).
      // The 30 s count starts when THIS exact `<msgid>|0|user` state was first seen on fresh polls
      // with no live run and an idle brain — and restarts whenever any of that stops holding. A
      // second voice turn spoken while run 1 works is the newest message in the gap after run 1
      // ends and before the brain starts it: it is seconds old, not `sec` old (duplex 12-23).
      const nowMs = Date.now();
      const rs = runStateRef.current;
      if (rs !== stateSeenRef.current.state)
        stateSeenRef.current = { state: rs, at: stateSeenRef.current.state === null ? 0 : nowMs };
      const wedgeCandidate =
        nowMs - lastGoodPollRef.current < 15_000 &&
        !liveRef.current &&
        !brainBusyRef.current &&
        rs.endsWith('|0|user');
      if (!wedgeCandidate) {
        if (wedgeSeenRef.current.at) wedgeSeenRef.current = { state: '', at: 0 };
      } else if (wedgeSeenRef.current.state !== rs) {
        wedgeSeenRef.current = { state: rs, at: nowMs };
      }
      if (
        !wedgeFiredRef.current &&
        sec >= 30 &&
        wedgeCandidate &&
        wedgeSeenRef.current.at > 0 &&
        nowMs - wedgeSeenRef.current.at >= 30_000
      ) {
        wedgeFiredRef.current = true;
        diagEvent('busy', `wedge ${slug} after ${sec}s (auto-abort)`);
        setError('no reply — the run seemed stuck, auto-stopped. Send again.');
        setBusy(false); // the aborted prompt never completes on its own
        void fetch(`/api/session/${slug}/abort`, {
          method: 'POST',
          headers: { ...pinHeaders(), 'content-type': 'application/json' },
          body: JSON.stringify({ by: 'page', reason: 'no run picked the message up for 30s' }),
        }).catch(() => {});
      }
      // corpse escape: busy, NO live prompt, and NO opencode stream event for
      // the whole stall window → the run is dead whatever the last message
      // claims. The |0|user guard above is blind to a run that died AFTER
      // creating its assistant placeholder: the un-completed |0|assistant
      // state then masks the corpse ("thinking model") — 2026-09-30 it held
      // "working…" for 15 minutes. Stream quiet is the tell: a working run
      // emits events (deltas, tool parts, steps); the server watchdog's
      // /event stream sees every run, proxy- or agent-driven, and this guard
      // reads its clock via X-Run-Last-Event. live=1 is exempt on purpose —
      // a healthy run owns the proxy prompt flag even while silent (long
      // builds emit nothing); those belong to the server's 10-min stall
      // watchdog, which now also pushes an error here when it aborts.
      if (
        !wedgeFiredRef.current &&
        Date.now() - lastGoodPollRef.current < 15_000 &&
        !liveRef.current &&
        Date.now() -
          Math.max(runLastEventRef.current, busyStartRef.current, stateSeenRef.current.at) >=
          stallMs
      ) {
        wedgeFiredRef.current = true;
        diagEvent(
          'busy',
          `wedge ${slug} after ${sec}s (event-quiet ≥${Math.round(stallMs / 1000)}s, auto-abort)`
        );
        setError('no reply — the run seemed stuck, auto-stopped. Send again.');
        setBusy(false);
        void fetch(`/api/session/${slug}/abort`, {
          method: 'POST',
          headers: { ...pinHeaders(), 'content-type': 'application/json' },
          body: JSON.stringify({ by: 'page', reason: `no events for ${Math.round(stallMs / 1000)}s` }),
        }).catch(() => {});
      }
    }, 1000);
    return () => clearInterval(t);
  }, [busy, slug]);

  // back on screen: the voice room's agent must be there before the owner speaks — after a long
  // background the pinned channel was lost and the agent left the empty room; nothing else brings
  // it back until a hold (live 12-07 18:50: 22 s, the owner's words went nowhere). lib/voice-return.ts
  useEffect(() => {
    let running = false;
    const onVisible = () => {
      if (document.hidden || running || !roomRef.current) return;
      running = true;
      void ensureAgentOnReturn({
        pin: pinSource,
        room: () => (unmountedRef.current ? null : roomRef.current),
        agentIn: agentInRoom,
        rearm: rearmAgent,
        // a room still reconnecting after a long background cannot win its backoff (the server
        // dropped the phone): disconnect it while it is still the CURRENT room, so the page's own
        // Disconnected handler connects a fresh one (new token + dispatch) — ~20 s sooner
        refresh: async (room) => {
          if (roomRef.current !== room || unmountedRef.current) return;
          diagEvent('voice', `back on screen: the room is still ${room.state} — a fresh connect now`);
          await room.disconnect();
        },
      })
        .then((r) => {
          if (r === 'rearmed' || r === 'missing')
            diagEvent('voice', `back on screen: the room's agent ${r === 'rearmed' ? 'came back (re-armed)' : 'is missing'}`);
        })
        .catch(() => {})
        .finally(() => {
          running = false;
        });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // disconnect voice when leaving the page
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (watchTimerRef.current) clearTimeout(watchTimerRef.current);
      clearHoldArm();
      roomRef.current?.disconnect();
      roomRef.current = null;
      stopSpeech(); // leaving the page kills the tts deck
    };
  }, []);

  // preconnect voice on page load: a PTT press must turn the mic on in
  // ~200ms, but a fresh token+signal+agent join takes seconds on a laggy
  // link — a hold shorter than the connect dropped the whole turn (live
  // 20:44:39: ready and released in the same second, mic never enabled).
  // The room connects with the mic off: no capture device is opened until
  // a hold enables it, so the phone shows no mic-in-use while idle.
  useEffect(() => {
    // runs when the slug lands (and on a slug change): preconnecting with an
    // empty slug minted a random fallback room — see ensureVoice's guard
    if (!slug) return;
    // the same component, another session (a client-side jump that kept it): the old session's
    // room is left cleanly — its agent serves THAT session — and this one gets its own
    const old = roomRef.current;
    if (old && roomSlugRef.current && roomSlugRef.current !== slug) {
      diagEvent('voice', `room ${roomSlugRef.current} left for ${slug}`);
      roomRef.current = null;
      voicePromiseRef.current = null;
      roomSlugRef.current = '';
      setVoiceState('off');
      void old.disconnect();
    }
    void (async () => {
      try {
        await ensureVoice();
        // restore hands-free across refresh (oz-mode written by switchMode/
        // exitFree): voice ready → arm the mic. If the browser refuses a
        // gesture-less mic (autoplay policy), fall back to keyboard loudly.
        let wantFree = false;
        try {
          wantFree = localStorage.getItem('oz-mode') === 'free';
        } catch {
          /* private mode */
        }
        // Android Chrome refuses the mic to a page that is not on screen:
        // NotAllowedError with the permission granted (live 12-07 18:51 — a
        // refresh, then the other window while voice connected: hands-free
        // fell to the keyboard and 'text' was stored for good). So the mic is
        // asked for on screen only, and a refusal that lands while the page
        // is off screen is that rule, not the owner's: ask again once back.
        for (
          let tries = 0;
          wantFree && modeRef.current === 'text' && !unmountedRef.current;
          tries++
        ) {
          if (document.hidden) {
            diagEvent('voice', 'hands-free restore waits until the page is on screen');
            await whenOnScreen();
            if (unmountedRef.current || modeRef.current !== 'text') break;
          }
          try {
            setMicOff(savedMicOff(readConv())); // off before the refresh = off after it: mic(true) below opens nothing
            owedRef.current = true; // (a run going now is taken for their turn's)
            sentAfterRef.current = 0;
            modeRef.current = 'free';
            setMode('free');
            setFreeCycle('listening');
            await mic(true);
            diagEvent('voice', 'hands-free restored after refresh');
            break;
          } catch (e) {
            modeRef.current = 'text';
            setMode('text');
            // a PERMISSION refusal is sticky — storing 'text' keeps every
            // future navigation from fighting the browser. Anything else
            // (transient voice failure, flaky link) keeps 'free' stored so
            // the next session/refresh retries hands-free on its own
            // (req 09-30: the mode must survive moving between sessions)
            const denied =
              e instanceof DOMException &&
              (e.name === 'NotAllowedError' || e.name === 'SecurityError');
            const offScreen = document.hidden;
            if (denied && offScreen && tries < 2) {
              diagEvent(
                'voice',
                'hands-free restore: mic refused off screen — again once on screen'
              );
              continue;
            }
            if (denied && !offScreen) {
              try {
                localStorage.setItem('oz-mode', 'text');
              } catch {
                /* private mode */
              }
            }
            setError('hands-free needs one tap after a refresh — tap the mic button');
            break;
          }
        }
      } catch {
        /* preconnect failure — the first press surfaces it */
      }
    })();
  }, [slug]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  // C5: the voice agent knows whether hands-free is on — in every fresh room (a switch's jump, a
  // reconnect) and on every hands-free on/off: "switch to …" and a bare "yes" act at once
  useEffect(() => {
    if (voiceState !== 'ready') return;
    const room = roomRef.current;
    // …and what the phone is saying right now (a switch's line starts before the new room is up):
    // its echo is not the owner's words
    void tellPhoneMode(room, mode === 'free' ? 'free' : 'text', undefined, micMuted).then(() => {
      if (deckAudible()) tellDeckState(room, true, lastSpoken().text);
    });
  }, [mode, voiceState, micMuted]);

  // --- tts deck handlers ---
  const lastAssistant = useMemo(
    () => [...speakMsgs].reverse().find((m) => m.role === 'assistant' && m.text.trim()),
    [speakMsgs]
  );

  function seekFracFromEvent(e: React.PointerEvent): number {
    const el = seekRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  }

  async function ensureVoice(): Promise<Room> {
    if (roomRef.current && voiceState === 'ready') return roomRef.current;
    if (voicePromiseRef.current) return voicePromiseRef.current;
    // known unavailable here: never ask again (the controls just say so)
    const na = voiceOff();
    if (na) {
      setVoiceNa(true);
      throw na;
    }
    // params unwrap is async: on first mount slug is still '' — minting
    // then would create a random fallback room in the token route (and the
    // agent would spawn a phantom opencode session titled after it, live
    // 2026-09-29: room "" → session_6898). No token until the slug lands;
    // the preconnect effect re-runs on [slug].
    if (!slug) throw new Error('voice: session slug not ready yet');
    setVoiceState('connecting');
    voicePromiseRef.current = connectVoice();
    return voicePromiseRef.current;
  }

  /** Single self-heal path for a dropped/stale room: deduped by timer,
   *  exponential backoff while connects keep failing. */
  function reconnectVoice() {
    if (unmountedRef.current || reconnectTimerRef.current) return;
    reconnectTimerRef.current = setTimeout(
      () => {
        reconnectTimerRef.current = null;
        if (unmountedRef.current) return;
        ensureVoice()
          .then((r) => {
            reconnectFailsRef.current = 0;
            // NOREFRESH4: do NOT reset norefreshOnceRef here — the guard must
            // survive the reconnect itself. Only user-driven re-arms (exitFree/
            // switchMode) reset it; automatic reconnects never do, so QUIET-ALIVE
            // sessions (room present, agent thinking 30-90s) stop after ONE
            // self-heal instead of looping teardown+rejoin every 15s forever.
            if (modeRef.current === 'free') return mic(true, r);
            return undefined;
          })
          .catch((e) => {
            if (isVoiceUnavailable(e)) return; // a state of the connection: nothing to retry
            reconnectFailsRef.current += 1; // next attempt waits longer
            if (!norefreshOnceRef.current) {
              // mic-norefresh2: the ONE auto retry — a second failure hands
              // the loss to the user as busy instead of looping forever
              norefreshOnceRef.current = true;
              reconnectVoice();
              return;
            }
            // NOREFRESH4 (re-review): the guard stays SPENT here — no
            // automatic path ever refills it (the old reset made every
            // third failure re-arm a fresh retry pair)
            setBusy(true);
            setError('voice connection lost — reconnect failed. Hold the mic to retry.');
          });
      },
      Math.min(4_000, 250 * 2 ** reconnectFailsRef.current)
    );
  }

  /** norefresh3: the hands-free silence watchdog (armed inside connectVoice)
   *  is disarmed the moment hands-free ends — exitFree/switchMode call this,
   *  so the stale `free` closure can never fire it in text mode
   *  (e2e/base.spec.ts:74: endless teardown+rejoin loop froze the composer). */
  function disarmVoiceWatch() {
    if (watchTimerRef.current) clearTimeout(watchTimerRef.current);
    watchTimerRef.current = null;
  }

  async function connectVoice(again = false): Promise<Room> {
    // the signal rides the pinned channel on the trunk: a stall or loss of it is waited out
    // (lib/voice-channel.ts, live 12-01 21:23 "signal timeout (12s)")
    const channel = watchChannel(pinSource);
    try {
      try {
        const p = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        diagEvent('voice', `mic permission: ${p.state}`);
        if (p.state === 'denied') {
          // a blocked mic only matters where voice can work at all: on the
          // trunk the answer is the calm line, never "allow the mic"
          if (!(await voiceProbe())) throw voiceOff() ?? new Error('voice unavailable');
          throw new Error('microphone blocked — allow it in browser site settings (lock icon)');
        }
      } catch (e) {
        if (String(e).includes('blocked') || isVoiceUnavailable(e)) throw e;
        diagEvent('voice', 'permissions API unavailable');
      }
      // empty / non-JSON answers become a clear error; voice-unavailable a state
      const d = await voiceToken(slug);
      const room = new Room({ adaptiveStream: false });
      if ((window as unknown as { __ozRig?: boolean }).__ozRig) (window as unknown as { __ozRoom?: Room }).__ozRoom = room; // rig hook: the specs cut the line with it
      room.on(RoomEvent.SignalConnected, () => diagEvent('voice', 'signal connected'));
      room.on(RoomEvent.Connected, () => {
        diagEvent('voice', 'room connected');
        lineCueRef.current?.back(); // a room that came back after the line was lost (E2)
      });
      room.on(RoomEvent.Disconnected, (reason) => {
        diagEvent('voice', `room disconnected${displaced(reason) ? ' (another page joined this room)' : ''}`);
        // NOREFRESH4 (re-review): only the CURRENT room's death may act —
        // every deliberate teardown (silence watchdog, stale-turn recovery,
        // unmount) nulls roomRef BEFORE disconnecting, so its own event
        // lands here as not-current and is ignored (no double-spend of the
        // one-reconnect budget, and a late disconnect of an OLD room can
        // never drop the NEW room's refs). An organic death still matches.
        if (roomRef.current !== room) return;
        if (modeRef.current === 'free' && !displaced(reason)) lineCueRef.current?.lost(); // E2: until a room is up again
        // the room's join token is stale now — reconnecting with it just 401s
        // ("token is expired"). Drop it so the next connect mints a fresh one.
        roomRef.current = null;
        voicePromiseRef.current = null;
        setVoiceState('off');
        // self-heal ONLY while voice is actually wanted (e.g. the phone slept
        // past the token TTL and the server dropped the room). A deliberate
        // keyboard-mode release fires this event too: reconnecting there
        // spawned a muted zombie room with no voice agent in it — the
        // "listening" animation kept running but nothing transcribed or sent
        // (2026-09-25 veraldar-org---home). Explicit reconnectVoice() callers
        // (stale-turn recovery in pttUp) bypass this gate on purpose.
        // A page the server displaced (another page of the phone joined the same room) stays
        // down: joining again would kick that page back and the two would take turns
        // (lib/voice-duplicate.ts). The next tap or hold here joins on purpose.
        if (displaced(reason)) {
          if (modeRef.current === 'free') void exitFree();
          return;
        }
        const wantsVoice = modeRef.current !== 'text' || pttWantRef.current;
        if (!unmountedRef.current && wantsVoice) {
          if (!norefreshOnceRef.current) {
            // NOREFRESH4: the ONE self-heal per armed session — same budget
            // the silence watchdog spends, never refilled automatically. The
            // next failure is the user's call (busy below / hold to retry).
            norefreshOnceRef.current = true;
            reconnectVoice();
          } else {
            setBusy(true);
            setError('voice connection lost — reconnect failed. Hold the mic to retry.');
          }
        }
      });
      room.on(RoomEvent.MediaDevicesError, (e: Error) => diagEvent('voice-fail', String(e)));
      // mic-norefresh2: a room can die WITHOUT a Disconnected reaching us
      // (server killed mid-hold, socket wedged) — the pill keeps saying ready
      // on a corpse. One heartbeat + one armed retry, both only in free mode.
      // norefresh3 (regression from integ-validate): this timer must be
      // ONE-SHOT per silence window and FULLY owned by hands-free — re-arming
      // itself on its own reconnect's events looped teardown+rejoin forever
      // (e2e/base.spec.ts:74), and the stale `free` closure kept it firing
      // after the exit click lost the race to the 400ms ghost guard. So: the
      // timer is nulled when it fires or is cleared, expiry re-checks
      // `modeRef.current === 'free'` LIVE, exit paths disarm it, retry once.
      const armWatch = () => {
        if (watchTimerRef.current) clearTimeout(watchTimerRef.current);
        watchTimerRef.current = setTimeout(
          async () => {
            watchTimerRef.current = null; // one-shot: never re-arms itself
            if (roomRef.current === room && modeRef.current === 'free') {
              // NOREFRESH4: QUIET-ALIVE is not a corpse. 15s with no events
              // is NORMAL hands-free while the brain works a run (30–90s) —
              // the room is up and the agent is in it. Only a room with no
              // agent is SILENT-DEAD: wait one grace window for a laggy join
              // / dispatch, then (and only then) spend the ONE reconnect.
              // A quiet room with its agent never gets torn down.
              const alive = await agentInRoom(room, 5_000);
              // re-review N1: the grace await is a 5s window — the SDK may
              // have delivered Disconnected (spending the guard there), or
              // the user may have left hands-free. Only the still-current
              // hands-free room may act on the probe's verdict.
              if (roomRef.current !== room || modeRef.current !== 'free') return;
              if (
                alive &&
                roomRef.current === room &&
                modeRef.current === 'free'
              ) {
                diagEvent('voice', 'room quiet 15s but agent present — staying put');
                return;
              }
              if (norefreshOnceRef.current) {
                // the one reconnect is already spent — no loop, and no lying
                // pill: surface the loss (re-review: this branch must stay
                // REACHABLE — it is the honest answer to a second silent death)
                diagEvent('voice-fail', 'room dead and reconnect already spent');
                setBusy(true);
                setError('voice connection lost — reconnect failed. Hold the mic to retry.');
                return;
              }
              norefreshOnceRef.current = true;
              diagEvent('voice-fail', 'room silent 15s while hands-free — one reconnect');
              roomRef.current = null;
              voicePromiseRef.current = null;
              setVoiceState('off');
              void room.disconnect();
              reconnectVoice();
            }
          },
          15_000
        );
      };
      const lastEvt = () => {
        if (roomRef.current === room && modeRef.current === 'free') armWatch();
      };
      room.on(RoomEvent.Connected, lastEvt);
      room.on(RoomEvent.SignalConnected, lastEvt);
      room.on(RoomEvent.ParticipantConnected, lastEvt);
      // C5: an agent that joins (first dispatch, a re-arm, a replacement) learns the phone's mode
      const tellAgent = () =>
        void tellPhoneMode(room, modeRef.current === 'free' ? 'free' : 'text', undefined, micOffRef.current !== null).then(() => {
          if (deckAudible()) tellDeckState(room, true, lastSpoken().text);
          void tellConvMode(room, convRef.current); // the A/B chip: an agent that joins learns it too
        });
      room.on(RoomEvent.ParticipantConnected, (p) => {
        if (p.isAgent || p.identity.startsWith('agent-')) tellAgent();
      });
      // …and again once it says it serves: at its join the one it replaces may still be listed (and was told instead)
      room.on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
        if (changed[SERVING] === '1' && p !== room.localParticipant) tellAgent();
      });
      room.on(RoomEvent.ParticipantDisconnected, lastEvt);
      room.on(RoomEvent.ActiveSpeakersChanged, lastEvt);
      room.on(RoomEvent.DataReceived, lastEvt);
      armWatch();
      diagEvent('voice', 'connecting signal…');
      await signal(room, d.serverUrl, d.participantToken);
      channel.stop();
      voiceRoom(room); // the reply's sound may ride this room (lib/voice-tts.ts)
      diagEvent('voice', 'connected, mic stays muted until a mode/handler turns it on');
      // the agent calls this on "over and out": leave hands-free, teardown
      // to keyboard (the final reply lands as text in the session instead
      // of being spoken — radio "out" expects no answer)
      room.localParticipant.registerRpcMethod('end_free', async () => {
        diagEvent('voice', 'end_free rpc — exiting hands-free');
        void exitFree();
        return 'ok';
      });
      // keyword turn cycle: processing = mute mic + working animation while
      // opencode runs; the phone itself speaks the reply (auto-listen below)
      // and returns the mic when playback ends
      room.localParticipant.registerRpcMethod('free_state', async (data) => {
        let state = '';
        let words = true;
        try {
          const o = JSON.parse(data.payload);
          state = o.state;
          words = o.words !== false; // false = a bare "over": nothing was sent
        } catch {
          return 'bad-payload';
        }
        if (state === 'processing') {
          // "over" sent a turn — the strip shows the work. "classic": the mic goes off until the reply is over
          // (micSent); "new": it stays, the owner's next words are the next turn (duplex 12-17). A reply paused
          // under their words (D1) goes on when the agent closes the turn (turn_state), not here.
          setFreeCycle('processing');
          diagEvent('voice', convLine(convRef.current, 'turn sent ("over")'));
          if (words && modeRef.current === 'free') micSentRef.current();
          firstFreeRef.current(); // the walk's hands-free way: "over" said
        }
        return 'ok';
      });
      // early-start speech (12-23): a completed sentence of the reply being written — said at once
      room.localParticipant.registerRpcMethod('reply_early', async (data) => {
        try {
          const o = JSON.parse(data.payload);
          return earlyRpcRef.current(String(o.turn || ''), Number(o.seq) || 0, String(o.text || ''), !!o.done) ? 'ok' : 'ignored';
        } catch {
          return 'bad-payload';
        }
      });
      // E1: the agent sent the owner's turn ("over" or a tap, with words) — one short soft tick. Never for a backchannel, junk or
      // echo: the agent says it only at a commit. A second one within 300 ms is the same turn.
      let tickAt = 0;
      room.localParticipant.registerRpcMethod('cue', async (data) => {
        try {
          const o = JSON.parse(data.payload);
          if (o.kind !== 'sent') return 'ignored';
          if (!cuesOn() || modeRef.current !== 'free') return 'ignored';
          if (Date.now() - tickAt < 300) return 'ignored';
          tickAt = Date.now();
          diagEvent('voice', 'cue: your turn was sent — one tick');
          playTick();
        } catch {
          return 'bad-payload';
        }
        return 'ok';
      });
      // T4 (new conversation): the agent heard the owner's voice over the playing reply — it goes to 30 % at once; back to
      // full when what it heard was echo, noise, a backchannel or one junk word (real words pause it through turn_state)
      room.localParticipant.registerRpcMethod('duck', async (data) => {
        try {
          const o = JSON.parse(data.payload);
          if (o.on && convRef.current !== 'new') return 'ignored'; // "back to full" is taken in either mode
          duckSpeech(!!o.on && micOffRef.current === null); // (a push that crosses his mute lowers nothing)
          diagEvent('voice', convLine('new', `duck ${o.on ? 'on' : 'off'}`));
        } catch {
          return 'bad-payload';
        }
        return 'ok';
      });
      // W3 (slice 2, on hold): "send?" — the words he said sit unsent after a quiet; the card asks, nothing is said
      room.localParticipant.registerRpcMethod('send_offer', async (data) => {
        try {
          const o = JSON.parse(data.payload);
          if (!slice2On()) return 'ignored';
          setOffer(o.on ? { words: Number(o.words) || 0 } : null);
          diagEvent('voice', convLine(convRef.current, o.on ? `send? ${o.words} words wait` : 'send? withdrawn'));
        } catch {
          return 'bad-payload';
        }
        return 'ok';
      });
      // F1: a reconnect of this room is a cut — told to the agent once the line is back
      let cutAt = 0;
      room.on(RoomEvent.Reconnecting, () => {
        if (!cutAt) cutAt = Date.now();
        lineCueRef.current?.lost(); // E2
      });
      room.on(RoomEvent.Reconnected, () => {
        const ms = cutAt ? Date.now() - cutAt : 0;
        cutAt = 0;
        lineCueRef.current?.back(); // E2
        if (ms > 0 && modeRef.current === 'free') void tellLineBack(room, ms, 'reconnected');
      });
      // duplex 12-17 (R7): the agent tells the phone each time the owner's turn opens or closes
      room.localParticipant.registerRpcMethod('turn_state', async (data) => {
        try {
          const o = JSON.parse(data.payload);
          turnRpcRef.current(!!o.open, Number(o.seq) || 0, o.then === 'answer' || o.then === 'resume' ? o.then : undefined);
        } catch {
          return 'bad-payload';
        }
        return 'ok';
      });
      // voice commands (owner 11-13): "stop" / "faster" / "slower" said over a reply — the agent
      // recognizes the whole utterance and the deck does what its buttons do (never a message)
      room.localParticipant.registerRpcMethod('voice_command', async (data) => {
        let o: { cmd?: unknown; lang?: unknown } | null = null;
        try {
          o = JSON.parse(data.payload);
        } catch {
          return 'bad-payload';
        }
        const cmd = typeof o?.cmd === 'string' ? o.cmd : '';
        diagEvent('voice', `voice command: ${cmd}`);
        // F1: the line cut the end of what the owner said — the agent dropped it and asks once
        if (cmd === 'lost_end') {
          lostEndRef.current(o?.lang === 'fr' ? 'fr' : 'en');
          return 'ok';
        }
        // "switch to thor" (C1, lib/root-switch.ts): answered at once (the agent waits for the
        // answer), acted on right after — the jump leaves this room
        if (cmd === 'switch' || cmd === 'switch_dropped') {
          const sw = parseSwitch(o);
          if (!sw) return 'bad-payload';
          const at = Date.now();
          setTimeout(() => switchRef.current(sw, at), 0);
          return 'ok';
        }
        return voiceCommand(cmd) ? 'ok' : 'unknown';
      });
      roomRef.current = room;
      roomSlugRef.current = slug;
      setVoiceState('ready');
      diagEvent('voice', 'ready');
      return room;
    } catch (e) {
      if (e instanceof SignalFailed) diagEvent('voice-fail', `signal: ${e.message}`);
      // the channel's failure, not voice's: once it is back, one more connect (fresh token)
      if (!again && (await channel.back(e)) && !unmountedRef.current) {
        diagEvent('voice', 'the pinned channel is back — connecting again');
        return connectVoice(true);
      }
      channel.stop();
      if (isVoiceUnavailable(e)) {
        diagEvent('voice', `voice unavailable here — ${e.why || 'no reason given'}`);
        setVoiceNa(true);
      } else {
        setError(`voice connect failed: ${e instanceof Error ? e.message : e}`);
      }
      setVoiceState('off');
      voicePromiseRef.current = null;
      throw e;
    }
  }

  /** a voice control was touched where voice cannot work: the one calm line
   *  (no error box, no fix offer) — and the control stays as it was */
  function voiceNaTap(what: string) {
    setError('');
    setVoiceNa(true);
    setVoiceNaNote(true);
    setVoiceNaTick((n) => n + 1);
    diagEvent('voice', `${what}: voice unavailable here — type instead`);
  }

  /** THE guard of a mic that is off: every way the page opens the mic goes through here. Off → nothing is
   *  asked of the phone, and whatever is (or was just being) captured is released. True = the mic is live. */
  const micShut = () => modeRef.current === 'free' && micOffRef.current !== null;
  async function openMic(room: Room): Promise<boolean> {
    if (!micShut()) {
      await room.localParticipant.setMicrophoneEnabled(true);
      // the device takes ~half a second: he may have muted, or left hands-free, meanwhile
      if (!micShut() && (modeRef.current === 'free' || pttWantRef.current)) return true;
    }
    releaseMicDevice(room);
    return false;
  }

  /** the mic goes off: the device released, hands-free and the replies go on */
  function shutMic(off: 'hand' | 'sent') {
    micOpenSeqRef.current++;
    setMicOff(off);
    setMicOpening(false);
    echoHeldRef.current = false;
    if (roomRef.current) releaseMicDevice(roomRef.current);
    diagEvent('voice', off === 'sent' ? 'turn sent — mic off until the reply is over' : 'muted by the owner — mic device released, hands-free stays on');
    releaseHeldReply('muted'); // he is not talking now: replies come as usual, what he said stays unsent
    duckSpeech(false); // …and a reply lowered under his voice is back at full volume
  }

  /** …and on again: by their tap, or by itself after a send (`self`) */
  async function reopenMic(self: boolean) {
    const n = ++micOpenSeqRef.current;
    if (!self) setError(''); // by itself, what the page just said stays readable ("nothing heard …")
    micRefusedHiddenRef.current = false;
    setMicOff(null);
    setMicOpening(true); // the bars stay flat until the mic is really live
    diagEvent('voice', self ? 'mic on again by itself — nothing left to wait for' : 'unmuted by the owner — opening the mic');
    try {
      await openMic(await ensureVoice());
    } catch (e) {
      if (n === micOpenSeqRef.current && modeRef.current === 'free') {
        // the phone refuses the mic to a page off screen: not their choice — once more when it is back
        if (self && document.hidden) {
          micRefusedHiddenRef.current = true;
          setMicOff('sent');
        } else {
          setMicOff('hand'); // it did not open: say so, never look as if he is heard
          setError(micErrorText(e));
        }
      }
    } finally {
      if (n === micOpenSeqRef.current) setMicOpening(false);
    }
  }

  /** "classic": a turn is really on its way (lib/hf-mute.ts rule 1) */
  function micSent() {
    setSendingMic(false);
    owedRef.current = true;
    sentAfterRef.current = msgsRef.current.reduce((t, m) => (m.role === 'assistant' && m.time > t ? m.time : t), 0);
    if (micStep(convRef.current, micOffRef.current, { kind: 'sent' }).act === 'shut') shutMic('sent');
  }
  const micSentRef = useRef(micSent);
  micSentRef.current = micSent;

  /** nothing is left to wait for: a mic that a send turned off opens again */
  function openSentMic() {
    if (modeRef.current !== 'free') return;
    sendSeqRef.current++;
    setSendingMic(false);
    if (micStep(convRef.current, micOffRef.current, { kind: 'nothing-left' }).act === 'open') void reopenMic(true);
  }
  const openSentMicRef = useRef(openSentMic);
  openSentMicRef.current = openSentMic;

  /** the microphone key of the hands-free bar ("new" only: on "classic" the bars do it) */
  function toggleMute() {
    if (micOffRef.current === null) shutMic('hand');
    else void reopenMic(false);
  }

  /** a tap on the bars. `seen` = what they showed when the finger went down: the tap does that, and nothing
   *  when it has happened meanwhile (the mic opened by itself, or a send turned it off) */
  async function tapBars(seen: MicOff) {
    if (modeRef.current !== 'free') return;
    const conv = convRef.current;
    if (conv === 'new') return void commitFreeTurn(false);
    if (seen) {
      // off: the tap opens it — also while a reply plays; kept words stay kept and do not pause it
      if (sendingRef.current) {
        sendSeqRef.current++; // the send goes on; the mic just is not turned off by it
        setSendingMic(false);
      } else if (micStep(conv, micOffRef.current, { kind: 'tap', words: false }).act === 'open') {
        keptWordsRef.current = turnOpenRef.current && getSpeech().phase !== 'idle';
        await reopenMic(false);
      }
      return;
    }
    if (micOffRef.current || sendingRef.current) return;
    let words = turnOpenRef.current;
    if (!words && roomRef.current) {
      const n = micOpenSeqRef.current;
      words = await askTurnOpen(true); // no answer = words may wait: the send path finds the agent again
      if (n !== micOpenSeqRef.current || modeRef.current !== 'free' || micOffRef.current || sendingRef.current) return;
    } else if (!words) return;
    const step = micStep(conv, micOffRef.current, { kind: 'tap', words });
    if (step.act === 'shut') shutMic('hand');
    else if (step.act === 'send') await commitFreeTurn(true);
  }

  async function mic(on: boolean, room: Room | null = roomRef.current) {
    // in hands-free the mic goes off only through lib/hf-mute.ts (their tap, or on "classic" a turn they
    // sent) and by leaving the mode (the red ■, "over and out" — those leave free mode first, or release the
    // device). A run, a report, a synthesis or a playback never shuts it, so every automatic mic(false) of the
    // free cycle ends here.
    if (!on && modeRef.current === 'free') {
      diagEvent('voice', 'mic kept open (hands-free: only you shut it)');
      return;
    }
    if (on && echoGated()) {
      // the phone is still talking (or its tail is): the mic comes back
      // when the echo gate opens, never into its own voice
      echoHeldRef.current = true;
      return;
    }
    if (!on) echoHeldRef.current = false;
    if (on) {
      if (room) await openMic(room);
    } else await room?.localParticipant.setMicrophoneEnabled(false);
  }

  // radio "out": the agent committed the final turn — release the capture
  // device exactly like switchMode('text'), but without its same-mode guard
  // (the RPC handler must work no matter what the closure saw). The room and
  // the agent in it stay warm: a PTT hold right after "over and out" must
  // find the agent present, not race its re-dispatch (see switchMode).
  async function exitFree() {
    clearMic(); // the next hands-free starts with the mic on
    modeRef.current = 'text';
    setMode('text');
    setFreeCycle('listening');
    disarmVoiceWatch(); // norefresh3: leaving hands-free disarms the watchdog — the stale closure must never fire it in text mode (e2e/base.spec.ts:74)
    norefreshOnceRef.current = false; // and its one retry is spendable again on the next hands-free arm
    try {
      localStorage.setItem('oz-mode', 'text');
    } catch {
      /* private mode */
    }
    const room = roomRef.current;
    if (room) releaseMicDevice(room);
    diagEvent('voice', 'released (over and out) — mic device released, room stays warm');
  }

  function micErrorText(e: unknown): string {
    const name = e instanceof Error ? e.name : '';
    const msg = e instanceof Error ? e.message : String(e);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|not allowed/i.test(msg))
      return 'microphone blocked — allow it in browser site settings (lock icon)';
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError')
      return 'no microphone found on this device';
    if (name === 'NotReadableError' || name === 'TrackStartError')
      return 'microphone is busy in another app';
    return msg || 'could not open the microphone';
  }

  async function switchMode(next: Mode) {
    if (next === mode) return;
    if (next === 'free' && voiceOff()) {
      // hands-free needs the voice line, which this connection does not have
      voiceNaTap('hands-free');
      return;
    }
    setError('');
    clearMic(); // his own start or end of hands-free: a mic that was off never outlives it
    setMode(next); // optimistic — bottom UX must react immediately
    // sync the ref NOW: the disconnect below fires RoomEvent.Disconnected
    // asynchronously and the self-heal must already see the new mode, or it
    // reconnects a room the user just left (socket that never closes)
    modeRef.current = next;
    disarmVoiceWatch(); // norefresh3: any explicit mode switch disarms the hands-free watchdog (its expiry re-checks modeRef live, this just kills the pending timer)
    if (next === 'free') norefreshOnceRef.current = false; // fresh arm = fresh single retry
    // survive refresh: mode is component state, a reload silently dropped
    // hands-free to keyboard (req 09-29 'it switching from hf to keyboard')
    try {
      localStorage.setItem('oz-mode', next);
    } catch {
      /* private mode — restore just won't happen */
    }
    let connected = false;
    try {
      if (next === 'text') {
        // Keyboard mode releases the CAPTURE DEVICE, not the room: tearing
        // the room down here forced the next PTT press to re-dispatch the
        // voice agent (~1-2s) — a hold shorter than that join delivered
        // neither ptt_begin nor commit_turn (both are guarded on the agent
        // being present) and the whole turn was dropped (req 09-29
        // 'switching from hand free to keyboard and then using the push to
        // talk is not working'). The unpublish closes the device (the phone
        // mic-in-use indicator clears); room + agent stay warm so the next
        // hold re-acquires the mic in ~200ms.
        const room = roomRef.current;
        if (room) releaseMicDevice(room);
        diagEvent('voice', 'keyboard mode — mic device released, room stays warm');
      } else {
        // hands-free: mic stays on, turns are keyword-driven — the agent
        // buffers everything until "over" / "over and out" (agent.py).
        // PTT from the composer works in both modes (mic mutes on release).
        setFreeCycle('listening');
        // fresh entry: the arrival cycle (req 09-30) must re-evaluate — a
        // stale flag from an exited session would block the next arm
        arrivedBusyRef.current = false;
        // an in-session tap must not auto-play old replies (req 09-30 live
        // pass: 'only when I enter, not if I am in it')
        freeJustArmedRef.current = true;
        const room = await ensureVoice();
        connected = true;
        await mic(true);
        // honesty check: hands-free renders "listening" from local mic levels
        // alone — if the voice agent never joined (lk-agent down, dispatch
        // lost), surface it instead of faking it (2026-09-25: the animation
        // ran for minutes with nobody transcribing)
        window.setTimeout(async () => {
          if (unmountedRef.current || modeRef.current !== 'free') return;
          if (roomRef.current !== room || room.remoteParticipants.size > 0) return;
          // the dispatch may have died with the first agent job (network-flap
          // self-reconnect) — re-arm into this room before blaming lk-agent
          const agent = await rearmAgent(room, 10_000);
          if (unmountedRef.current || modeRef.current !== 'free') return;
          if (agent || roomRef.current !== room || room.remoteParticipants.size > 0) return;
          diagEvent('voice-fail', 'hands-free: no voice agent in the room after 10s (+re-arm)');
          setError('voice agent missing from the room — is lk-agent running? tap the mic button to retry');
        }, 10_000);
      }
    } catch (e) {
      setMode('text'); // connect/mic failed
      modeRef.current = 'text';
      if (isVoiceUnavailable(e)) {
        // learned on this very tap: back to the keyboard, for good — a reload
        // must not try to restore a hands-free that cannot work here
        try {
          localStorage.setItem('oz-mode', 'text');
        } catch {
          /* private mode */
        }
        voiceNaTap('hands-free');
      } else if (connected) {
        const why = micErrorText(e);
        diagEvent('voice-fail', `hands-free mic: ${why}`);
        setError(why);
      }
    }
  }

  async function pttDown(e?: React.PointerEvent<HTMLButtonElement>) {
    if (voiceOff()) {
      // nothing can be captured on this connection: no hold UI, no connect
      voiceNaTap('hold');
      return;
    }
    // deliberately NOT gated on busy: talking while the agent works queues
    // the turn (opencode serializes per session); stop is the only cancel
    pttWantRef.current = true;
    holdBeforeRef.current = lastUserTime(); // the walk: a hold's turn is newer than its press
    // L16: the same for the held reply — server times only (a typed turn's quick local copy
    // carries the phone's clock), from the list as it is NOW (this runs 250 ms after the press)
    heldPressRef.current = {
      before:
        [...msgsRef.current]
          .reverse()
          .find((m) => m.role === 'user' && !m.queued && !echoesRef.current.includes(m))?.time || 0,
      at: Date.now(),
    };
    pttCancelArmRef.current = false;
    setPttCancelArm(false);
    setMicLive(false);
    // barge-in: a hold while the phone talks stops the talking — the reply
    // would otherwise ride into the held turn (echo gate, UX-BATCH #4)
    if (getSpeech().phase !== 'idle') {
      stopSpeech();
      diagEvent('voice', 'barge-in: the hold stopped the reply');
    }
    stopLine();
    // instant feedback: hold UI (equalizer slot) appears on press — the bars
    // stay flat until the room + mic track are actually live
    setHolding(true);
    if (e) pttStartRef.current = { x: e.clientX, y: e.clientY };
    let connected = false;
    try {
      // lazily connect from any mode (first press pays the connect cost)
      const room = await ensureVoice();
      connected = true;
      if (!pttWantRef.current) {
        // finger lifted before the room was ready — mic was never enabled,
        // so nothing was captured: the spoken words are gone. Never silent
        // again (req 09-29 'after refresh push to talk doesn't go through'):
        // the user must know the press was pre-connect, not swallowed.
        setHolding(false);
        diagEvent('ptt', 'lifted before the voice room was ready — turn not captured');
        setError('was still connecting — hold the mic again');
        return;
      }
      // agent holds turns manual until release — a mid-sentence pause while
      // the button is down must not flush a partial message (fire & forget)
      const agent = servingAgent(room);
      if (agent) {
        void room.localParticipant
          .performRpc({
            destinationIdentity: agent.identity,
            method: 'ptt_begin',
            payload: '{}',
            responseTimeout: 4_000,
          })
          .catch(() => {});
      }
      const live = await openMic(room);
      if (live && pttWantRef.current) {
        // capturing now: the cue turns "heard" + one haptic tick — the beat
        // a walkie-talkie chirp gives (the attack of the first word survives)
        setMicLive(true);
        const ms = Math.round(performance.now() - (pressAtRef.current || performance.now()));
        diagEvent('ptt', `mic live ${ms}ms after press`);
        try {
          navigator.vibrate?.(12);
        } catch {
          /* no haptics: the words + amber carry it */
        }
      } else if (modeRef.current !== 'free') {
        // finger lifted or browser permission dialog fired pointercancel while
        // getUserMedia was awaiting: never leave the capture device hot
        releaseMicDevice(room);
      }
    } catch (err) {
      setHolding(false);
      if (isVoiceUnavailable(err)) {
        pttWantRef.current = false; // the release has nothing to send or blame
        voiceNaTap('hold');
      } else if (connected) {
        pttWantRef.current = false;
        const why = micErrorText(err);
        diagEvent('voice-fail', `ptt mic: ${why}`);
        setError(why);
      }
    }
  }

  // Discord-style slide-to-cancel: sliding left past the threshold enters a
  // "deleting" zone — mic stays hot, nothing is lost; slide back right and
  // the talk continues; releasing inside the zone discards the turn
  const [pttCancelArm, setPttCancelArm] = useState(false);
  // synchronous mirror of pttCancelArm: pointer events fire faster than
  // React state settles, the release must see the same truth the move saw
  const pttCancelArmRef = useRef(false);
  const pttStartRef = useRef({ x: 0, y: 0 });
  // tap-vs-hold (req 09-30): a quick press is the hands-free TOGGLE, a hold
  // is push-to-talk. The PTT path (hold UI + mic enable) arms only after the
  // press survives 250ms — a tap NEVER touches the capture device, so
  // toggling can't churn the publisher transport (rapid enable/disable
  // killed ICE in the live room 2026-09-30) and a tap can't buffer audio.
  const holdArmRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // when the current press began — classifies a press that armed PTT but
  // released fast (see the <400ms reinterpret in pttUp)
  const pttDownAtRef = useRef(0);
  // entering hands-free replaces the composer with the strip MID-GESTURE: the
  // same lift's synthesized click lands on whatever now sits under the finger
  // — the 'leave hands-free' exit — and instantly un-toggles (diag 10-02
  // 09:38: five mic taps, each followed 30-40ms by a 'leave hands-free'
  // click; the user saw a flash and 'never hands-free'). Free-dock clicks
  // within 400ms of the toggle are that ghost, not a user. (HF-CLICK 10-27:
  // this branch forked before that fix — every tap logged only 'leave
  // hands-free' again; e2e/hf-quick-tap.spec.ts taps with a real touch.)
  const freeGhostGuardRef = useRef(0);
  function clearHoldArm() {
    if (holdArmRef.current) {
      clearTimeout(holdArmRef.current);
      holdArmRef.current = null;
    }
  }

  function pttDiscardRpc() {
    const room = roomRef.current;
    const agent = room && servingAgent(room);
    if (room && agent) {
      void room.localParticipant
        .performRpc({
          destinationIdentity: agent.identity,
          method: 'ptt_abort',
          payload: '{}',
          responseTimeout: 4_000,
        })
        .catch(() => {});
    }
  }

  function pttCancel() {
    // finger left the button (back-gesture / pointercancel) — release = discard
    void pttUp(true);
  }

  async function pttUp(forceDiscard?: boolean) {
    // browsers double-fire releases on touch (pointerup then pointerleave);
    // without this guard a second pttUp would tear down the room its first
    // invocation just reconnected — the reconnect storm of 2026-09-25
    if (!pttWantRef.current) return;
    const discard = forceDiscard ?? pttCancelArmRef.current;
    // HUMAN taps run 250-400ms — slower than the 250ms PTT arm, so every
    // 'single click' armed PTT and hands-free never toggled (diag 10-02
    // 09:16: the user's tap logged 'hold — push to talk armed'; their words:
    // 'I can push the talk, but nothing happened if I single click'). A press
    // that armed PTT but released this fast held ~0-150ms of room tone, not
    // speech: abort that nothing agent-side and treat the gesture as what it
    // was — a tap (req 09-30 tap-toggle, restored for slow human fingers).
    const heldMs = Date.now() - pttDownAtRef.current;
    if (!discard && heldMs < 400) {
      pttWantRef.current = false;
      pttCancelArmRef.current = false;
      setPttCancelArm(false);
      setHolding(false);
      const room = roomRef.current;
      if (room) {
        pttDiscardRpc(); // the buffered 0-150ms is noise — die agent-side
        try {
          if (modeRef.current !== 'free') await mic(false); // hands-free keeps listening
        } catch {
          /* release below still applies */
        }
        if (modeRef.current !== 'free') releaseMicDevice(room);
      }
      diagEvent('ptt', `released after ${heldMs}ms — short press = tap`);
      pressTap();
      return;
    }
    pttWantRef.current = false;
    pttCancelArmRef.current = false;
    setPttCancelArm(false);
    setHolding(false);
    const room = roomRef.current;
    if (!room && voiceOff()) {
      voiceNaTap('hold'); // no room will ever come on this connection
      return;
    }
    if (!room) {
      // released while the room was still connecting (refresh + immediate
      // press on a laggy link): nothing was captured — say so, don't swallow
      diagEvent('ptt', 'released before the voice room existed — turn not captured');
      setError('was still connecting — hold the mic again');
      return;
    }
    if (discard) {
      // released inside the delete zone — drop the buffered turn
      if (modeRef.current !== 'free') await mic(false);
      pttDiscardRpc();
      // text mode: release the capture device (room stays warm for the
      // next press; the abort RPC already went out over the live room)
      if (modeRef.current !== 'free') releaseMicDevice(room);
      return;
    }
    if (modeRef.current !== 'free') await mic(false); // hands-free keeps listening
    // L16: the reply to this held turn is spoken (hands-free speaks its own)
    if (modeRef.current !== 'free') {
      heldRef.current = [...heldRef.current, { ...heldPressRef.current }];
      setHeldTick((t) => t + 1);
    }
    firstSent('hold');
    stickRef.current = true;
    setBusy(true); // cleared when the run state settles (see poller)
    armRunWatch();
    // the agent may turn this hold into a voice command (a switch): onSwitch undoes the turn's wait
    commitRef.current = { at: Date.now(), total: totalRef.current, held: modeRef.current !== 'free' };
    try {
      // the agent may still be joining (press right after a page reload) —
      // wait it out instead of dropping the commit into an empty room
      let agent = await agentInRoom(room, 4_000);
      if (!agent) {
        // dispatch may have died with the first agent job (network-flap
        // self-reconnect) — re-arm into this room before blaming lk-agent
        agent = await rearmAgent(room, 10_000);
      }
      if (pttWantRef.current) {
        // a newer hold began while we waited — ITS release owns the commit
        // now; flushing here would cut the new hold's audio mid-sentence
        return;
      }
      if (!agent) {
        diagEvent('voice-fail', 'commit: no voice agent in the room after 4s (+re-arm)');
        setError('voice agent missing from the room — is lk-agent running? try again in a moment');
        setBusy(false);
        return;
      }
      const res = await room.localParticipant.performRpc({
        destinationIdentity: agent.identity,
        method: 'commit_turn',
        payload: '{}',
        // agent worst case: 1.5s flush + 8s transcript wait — an RPC
        // timeout here reads as "stale room" and drops a commit that
        // would still have landed
        responseTimeout: 14_000,
      });
      // agent answered but its session is dead (stale room) → reconnect
      if (res && res !== 'ok') throw new Error(res);
    } catch {
      // stale voice session (e.g. the agent's session closed earlier) — a
      // retry against the same room keeps failing, so drop it and reconnect
      // with a fresh token; the agent side ends the job with its session,
      // so the fresh room gets a fresh agent (no zombie to fail again)
      setError('voice session stale — reconnecting…');
      setBusy(false);
      if (roomRef.current === room) {
        // only drop OUR room — a newer reconnect must not be torn down
        roomRef.current = null;
        voicePromiseRef.current = null;
        setVoiceState('off');
        void room.disconnect();
      }
      // the fresh-room self-heal only matters while voice is still wanted;
      // in text mode the next hold reconnects anyway — a reconnect here
      // would re-open the mic device the release contract just closed
      if (modeRef.current === 'free') reconnectVoice();
      return;
    }
    // text mode: the turn is committed and the reply arrives over the
    // session poller — release the capture device for real (muting alone
    // keeps it open; the phone kept showing mic-in-use). The room stays
    // warm: the next press re-acquires the mic without a reconnect.
    if (modeRef.current !== 'free') releaseMicDevice(room);
  }

  // hands-free turn cycle, driven by the agent's free_state RPCs: "over"
  // mutes the mic while the reply is generated + spoken ("processing"),
  // then the mic comes back ("listening") for the next turn
  const [freeCycle, setFreeCycle] = useState<'listening' | 'processing'>('listening');
  // synchronous mirror: the escape timer's callback must see the CURRENT
  // cycle, not the one the timeout was armed from (busyRef pattern)
  const freeCycleRef = useRef(freeCycle);
  freeCycleRef.current = freeCycle;

  // ── echo gate (UX-BATCH #4, 10-23; narrowed pwa-flow-fix 11-03): door
  // lines (short status speech) still mute the published mic track — nothing
  // worth interrupting, pure echo risk. The TTS DECK no longer mutes: during
  // a spoken reply the mic stays hot so the agent hears the owner's keywords
  // (owner 11-13) — deck-echo is suppressed by discard instead (isEchoTranscript).
  // ?echogate=0 = off (the replay test's A/B).
  const audible = lineVoice === 'speaking';
  const echoGateOffRef = useRef<boolean | null>(null);
  const audibleUntilRef = useRef(0); // epoch ms the mic may be hot again (Infinity: audible now)
  const echoHeldRef = useRef(false); // the gate holds the mic down — reopen at its end
  function echoGated(): boolean {
    if (echoGateOffRef.current === null)
      echoGateOffRef.current =
        new URLSearchParams(window.location.search).get('echogate') === '0';
    return !echoGateOffRef.current && Date.now() < audibleUntilRef.current;
  }
  useEffect(() => {
    if (audible) {
      audibleUntilRef.current = Infinity;
      if (!echoGated()) return;
      if (modeRef.current === 'free') return; // duplex 12-17: a door line never shuts the owner's mic
      const pub = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone);
      if (pub?.track && !pub.isMuted) {
        echoHeldRef.current = true;
        void pub.mute();
        diagEvent('voice', 'echo gate: mic paused while the phone speaks');
      }
      return;
    }
    if (audibleUntilRef.current !== Infinity) return; // nothing was audible
    audibleUntilRef.current = Date.now() + ECHO_TAIL_MS;
    const t = setTimeout(() => {
      if (!echoHeldRef.current) return;
      echoHeldRef.current = false;
      const want =
        pttWantRef.current || (modeRef.current === 'free' && freeCycleRef.current === 'listening');
      diagEvent('voice', `echo gate: the phone is quiet — mic ${want ? 'back' : 'stays off'}`);
      if (want && roomRef.current) void openMic(roomRef.current);
    }, ECHO_TAIL_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audible]);

  // auto-listen cycle: while waiting for the reply (free_state "processing"),
  // the first assistant message that lands is spoken via the same TTS as the
  // listen chip. The mic stays muted from "over" until the playback is
  // finished or stopped — synthesis alone is not enough (it can start and
  // still fail), only real audio playback counts. The agent never speaks
  // over the room.
  const freeWaitSinceRef = useRef(0); // Date.now() when "over" committed
  // the oldest reply the free cycle may say (11-30, L16 — every unheard reply, oldest first): its own
  // wait = replies since "over" (−20 s grace); an arrival = the reply the arrival path picked; 0 = no
  // stretch yet on this page → the newest only, as before (an old backlog is never read out)
  const speakFloorRef = useRef(0);
  const freeSpokeMsgRef = useRef(0); // time of the message we auto-started
  // EARLY-START SPEECH (12-23, lib/early-speech.ts): the agent forwards each completed sentence of the turn
  // it posted (reply_early); the first is said while the rest is still being written, and when the run is
  // over only what was not said follows. `earlyRef.current.busy()` = the reply is still being said or awaited:
  // the mic is not handed back. EARLY_SPEECH off (the app: localStorage oz-early-speech=0; the agent: its env)
  // = today's behaviour verbatim.
  const [earlyTick, setEarlyTick] = useState(0);
  const earlyAskedRef = useRef(0); // the time of the owner's message the early reply answers (0 = not known)
  // his turn opened while the early reply was being said or awaited: he talked over it — the time of HIS newest message then
  const talkedOverRef = useRef<number | null>(null);
  // …and whether that was OVER it (his voice after its first audio): taken when the turn closes, null while it is open
  const earlyOverRef = useRef<boolean | null>(null);
  const earlyHeardRef = useRef(0); // the heard watermark when the early reply began: every reply at or under it is not this one
  // a talked-over reply that was not in the transcript yet when it was superseded: marked heard when it shows up
  const droppedRef = useRef<EarlyAsk | null>(null);
  const earlyNoneSinceRef = useRef(0); // since when the newest reply does not read as this early reply's
  const earlyPortRef = useRef<{
    speak: (u: { text: string; cues?: import('@/lib/feel-plan').Cue[] }) => boolean;
    prefetch: (u: { text: string; cues?: import('@/lib/feel-plan').Cue[] }) => void;
  }>({ speak: () => false, prefetch: () => {} });
  const earlyRef = useRef<EarlyReply | null>(null);
  if (!earlyRef.current) {
    earlyRef.current = new EarlyReply({
      speak: (u) => earlyPortRef.current.speak(u),
      prefetch: (u) => earlyPortRef.current.prefetch(u),
      idle: () => getSpeech().phase === 'idle',
      changed: () => setEarlyTick((t) => t + 1),
      log: (m) => diagEvent('voice', m),
    });
  }
  earlyUnfinishedRef.current = () => !!earlyRef.current?.active() && !earlyRef.current.finished;
  earlyEchoRef.current = () => (earlyRef.current?.busy() ? earlyRef.current.echoText() : '');
  earlyPortRef.current = {
    speak: (u) => {
      // the once-only guards see this reply as spoken from its first sentence (the message itself is
      // bound when the run ends): the on-open auto-play and "catch up" never say it again
      if (!freeSpokeMsgRef.current) freeSpokeMsgRef.current = Date.now();
      // a reply that has already been audible is never "held" between its units (replay R2, 12-25): his words over
      // the gap before its next unit pause it like any playing reply — the first unit alone is held for an open turn
      const hold = turnHolds() && earlyRef.current!.unitCount() === 0;
      const ok = startSpeech(u.text, slug, {
        hold,
        gated: true,
        ...(u.cues ? { shaped: { cues: u.cues } } : {}),
      });
      if (ok && hold) diagEvent('voice', 'a reply is due while your turn is open — synthesized, held');
      return ok;
    },
    prefetch: (u) => prefetchSpeech(u.text, slug, { shaped: !!u.cues }),
  };
  useEffect(() => onSpeechEnd((natural) => earlyRef.current?.deckEnded(natural)), []);
  useEffect(
    () =>
      onSpeechSounded((at) => {
        const ev = earlyRef.current;
        if (ev?.onDeck() && !ev.soundedAt) ev.soundedAt = at;
      }),
    [],
  );
  useEffect(() => {
    const ev = earlyRef.current;
    return () => ev?.cancel('left the page');
  }, []);
  const freeSpokeRef = useRef(false); // real playback happened (phase=playing)
  const runIdleRef = useRef(false); // session.idle nudge seen — run fully over
  const escapedRef = useRef(false); // dead-stream escape fired this cycle
  const resumeRef = useRef(false); // re-entering processing to speak a late reply
  // arrival cycle (req 09-30): entered hands-free while the session was
  // already working — mic stays paused until the run settles, then the reply
  // auto-speaks via the normal idle path
  const arrivedBusyRef = useRef(false);
  // on-open autoplay bookkeeping: the last reply we already ATTEMPTED to
  // auto-play on arrival (a TTS failure must not loop on every poll)
  const openPlayedRef = useRef(0);
  // the backlog cap (MAIN 11-30: at most 5 replies said in a row, the older ones named): replies
  // skipped and waiting for "catch up", the count line still to say, the "catch up" queue, and the
  // arrival path's explicit pick for the speak effect (a catch-up reply or the count line)
  const skippedRef = useRef<Msg[]>([]);
  const noticeDueRef = useRef(0);
  const catchupRef = useRef<Msg[]>([]);
  const sayRef = useRef<{ text: string; time: number; autoReply?: boolean } | null>(null);
  const [backlogTick, setBacklogTick] = useState(0);
  // A reply on the deck that is not the early one — a report, a "catch up" reply, the count line — is never cut and lost
  // by his answer (replay s01, 12-25). His turn opened while those words were there, and he made a sound after their
  // first audio = he talked over it. The push alone says nothing: it comes 2-3 s after his last sound (the
  // recogniser's time), and the reply may have begun in between (replay s01 on db913cf0).
  const talkedDeckRef = useRef<{ words: string; since: number; over: boolean | null } | null>(null); // since: HIS newest message then
  const spokeOver = (soundedAt: number) => soundedAt > 0 && voiceAt() > soundedAt;
  const earlyTalkedOver = () => talkedOverRef.current !== null && (earlyOverRef.current ?? spokeOver(earlyRef.current!.soundedAt));
  const countLineRef = useRef(''); // the skipped-count line as the deck says it
  useEffect(() => onSpeechEnd(() => { talkedDeckRef.current = null; }), []);
  const spokenForm = (text: string) => buildSpeechRequest(stripMarkers(text)).text; // as startSpeech says it
  const deckForeign = () => getSpeech().phase !== 'idle' && !earlyRef.current!.onDeck();
  const deckTalkedOver = () => {
    const t = talkedDeckRef.current;
    return deckForeign() && t?.words === lastSpoken().text && (t.over ?? spokeOver(speechSoundedAt()));
  };
  const turnRpcRef = useRef<(open: boolean, seq: number, then?: 'answer' | 'resume') => void>(() => {});
  const earlyRpcRef = useRef<(turn: string, seq: number, text: string, done: boolean) => boolean>(() => false);
  /** a message of HIS as the server has it: typed or said — never a session's, the brain's own wake (a report), an
   *  onboarding prompt, or the echo of a send (no id yet, the phone's clock) */
  const isHis = (m: Msg) => m.role === 'user' && !!m.id && !m.from && !m.auto && !isOnboardPrompt(m.text);
  const hisNewest = (list: Msg[]) => list.reduce((t, m) => (isHis(m) ? Math.max(t, m.time) : t), 0);
  /** a reply to something HE sent after `since` — never a report's: the brain names the message each reply answers
   *  (parentID); a brain that does not: a reply newer than his newest message */
  function answersSince(list: Msg[], m: Msg, since: number): boolean {
    if (m.parent) {
      const q = list.find((x) => x.id === m.parent);
      return !!q && isHis(q) && q.time > since;
    }
    const sent = hisNewest(list);
    return sent > since && m.time > sent;
  }
  /** `m` answers a message of HIS from the time this early reply was made for (the brain's parentID names it). A
   *  parent that is not in the list (a report's prompt, or his own not fetched yet) is not his */
  function answersAsk(list: Msg[], m: Msg, ask: EarlyAsk): boolean {
    const q = m.parent ? list.find((x) => x.id === m.parent) : undefined;
    return !!q && isHis(q) && q.time >= ask.asked && q.time <= ask.upTo;
  }
  /** the finished reply an early reply was reading. The brain's link decides: a reply that names the message it
   *  answers counts only when answersAsk — never a report's or a newer turn's, however its words read (the short
   *  anchor matches on two shared closing words). Words only choose among those, and are all there is for a reply
   *  that names none. Nothing said: nothing matches by words. undefined: not found (yet) */
  function replyOfEarly(list: Msg[], ask: EarlyAsk): Msg | undefined {
    const done = list.filter((m) => m.role === 'assistant' && m.done !== false && !!m.text.trim() && m.time > Math.max(ask.heard, ask.asked));
    const byWords = (m: Msg) => !!ask.said && restAfter(ask.said, m.text).how !== 'none';
    const linked = done.filter((m) => answersAsk(list, m, ask));
    // runs are serialized: the earliest is this turn's, its last step message
    if (linked.length) return linked.find(byWords) || linked.filter((m) => m.parent === linked[0].parent).pop();
    return done.find((m) => !m.parent && byWords(m));
  }
  /** his answer takes the deck from a reply he talked over: nothing of that reply is lost — whole, to "catch up",
   *  counted aloud once (already marked heard or not). The count line itself: the count stays due */
  function yieldDeck() {
    const words = lastSpoken().text;
    if (words === countLineRef.current) noticeDueRef.current = skippedRef.current.length;
    else {
      const m = [...msgsRef.current].reverse().find((x) => x.role === 'assistant' && x.done !== false && !isSwitchLine(x) && spokenForm(x.text) === words);
      if (m) {
        markHeard(slug, m.time);
        noteSkipped([m]);
      }
    }
    diagEvent('voice', `his answer takes the deck from what he talked over (${words.length}c) — it is not lost`);
    talkedDeckRef.current = null;
    talkPausedRef.current = false;
    freeSpokeMsgRef.current = 0;
    stopSpeech();
  }
  /** the talked-over reply that had not reached the transcript when it was dropped: heard now that it is there */
  function settleDropped() {
    const d = droppedRef.current;
    if (!d) return;
    const a = replyOfEarly(msgsRef.current, d);
    if (!a) return;
    droppedRef.current = null;
    markHeard(slug, a.time);
    diagEvent('voice', 'early speech: the reply he talked over has landed — not read out');
  }
  /** The owner talked over an early reply and a newer turn of his is being answered (replay c05 final pass, 12-25): the
   *  new reply wins. ONLY the talked-over reply is dropped (he talked over it). Every other finished reply nobody heard —
   *  a session's report that landed meanwhile — waits for "catch up", counted aloud, like on the finish path. The deck
   *  is free at once: the old early reply no longer holds the new one for the 8 s none-wait. `keepFrom`: a finished
   *  reply created at or after this time is the new turn's. */
  function supersedeEarly(why: string, keepFrom = Infinity) {
    const ev = earlyRef.current!;
    const list = msgsRef.current;
    const ask: EarlyAsk = { asked: earlyAskedRef.current, heard: earlyHeardRef.current, upTo: talkedOverRef.current ?? Infinity, said: ev.said };
    // why it never finished (the replay could not say): times, lengths and results only — never a reply's words
    const after = list.filter((m) => m.role === 'assistant' && m.done !== false && m.time > ask.asked).slice(-6);
    diagEvent(
      'voice',
      `early speech: supersede asked=${ask.asked} his=${hisNewest(list)} heard=${ask.heard} said=${ev.said.length}c runIdle=${runIdleRef.current} finished=${ev.finished} busy=${ev.busy()} after=[${after
        .map((m) => `${m.time}:${m.text.length}c:${restAfter(ev.said, m.text).how}`)
        .join(' ')}]`,
    );
    ev.cancel(why);
    if (getSpeech().phase !== 'idle') stopSpeech();
    talkPausedRef.current = false;
    const a = replyOfEarly(list.filter((m) => m.time < keepFrom), ask);
    droppedRef.current = a ? null : ask;
    const floor = Math.max(lastHeard(slug), ask.asked, ask.heard);
    const others = list.filter((m) => m !== a && m.role === 'assistant' && m.done !== false && !!m.text.trim() && !isSwitchLine(m) && m.time > floor && m.time < keepFrom);
    noteSkipped(others);
    const upTo = Math.max(a?.time ?? 0, others.length ? others[others.length - 1].time : 0);
    if (upTo) markHeard(slug, upTo);
    ev.reset();
    freeSpokeMsgRef.current = 0;
    earlyNoneSinceRef.current = 0;
    talkedOverRef.current = earlyOverRef.current = null;
    diagEvent('voice', `early speech: ${why} — the new reply goes first`);
  }
  /** the early reply's finished text: what it holds beyond the sentences said follows, and the once-only guards
   *  know this message as spoken */
  function finishEarly(m: Msg) {
    earlyRef.current!.finish(m.text, m.time);
    // a reply that finished BEFORE this one but was not in the transcript when its first sentence came (a
    // second run queued right behind the first): it is not lost — it waits for "catch up", counted aloud
    const older = planBacklog(speakMsgs, Math.max(lastHeard(slug), speakFloorRef.current)).say.filter((x) => x.time < m.time);
    if (older.length) {
      diagEvent('voice', `early speech: ${older.length} older repl${older.length === 1 ? 'y' : 'ies'} landed behind this one — kept for "catch up"`);
      noteSkipped(older);
    }
    freeSpokeMsgRef.current = m.time;
    markHeard(slug, m.time);
    openPlayedRef.current = Math.max(openPlayedRef.current, m.time);
    sayRef.current = null;
  }
  earlyRpcRef.current = (turn, seq, text, done) => {
    // only while a hands-free turn is being answered (after "over", the cycle is processing)
    if (modeRef.current !== 'free' || freeCycleRef.current !== 'processing') {
      if (seq === 1) diagEvent('voice', `early speech: ignored (${modeRef.current}/${freeCycleRef.current})`);
      return false;
    }
    try {
      if (localStorage.getItem('oz-early-speech') === '0') return false;
    } catch {
      /* private mode: the default (on) */
    }
    // R1231-27: the last reply has said all that came of it and its end was never seen: match it to its finished
    // text now. What that holds beyond (a line of the brain's) is said first, and this turn waits for it; a text
    // that is not in the transcript yet is asked for, and this turn is taken with its full text
    const last = earlyRef.current!;
    if (last.turn && last.turn !== turn && last.saidOut() && !earlyTalkedOver()) {
      const own = replyOfEarly(msgsRef.current, { asked: earlyAskedRef.current, heard: earlyHeardRef.current, upTo: Infinity, said: last.said });
      if (!own) {
        void loadMsgsRef.current({ follow: true });
        if (seq === 1) diagEvent('voice', `early speech: the last reply's end is not here yet — turn ${turn} waits for its full text`);
        return false;
      }
      finishEarly(own);
    }
    // something else is on the deck: the answer takes it only when he talked over that (rule of 12-25); else the deck
    // plays it to its end and this reply takes the full-text path. Decided at the first sentence
    const foreign = (!earlyRef.current!.active() || earlyRef.current!.complete()) && deckForeign();
    if (foreign && (seq !== 1 || !deckTalkedOver())) {
      if (seq === 1) diagEvent('voice', `early speech: a reply he did not talk over is on the deck — turn ${turn} waits for its full text`);
      return false;
    }
    // replies that finished and wait to be said come first (oldest first, as ever): a newer reply never
    // starts ahead of them — it waits for its full text and takes its place in the line (the tap-while-a-run-
    // is-going case: the first turn's reply is in the transcript when the second turn's first sentence comes)
    if (!earlyRef.current!.active() || earlyRef.current!.complete()) {
      // (not those kept for "catch up", nor the talked-over one on the deck: neither is going to be said before this)
      const kept = new Set(skippedRef.current.map((m) => m.time));
      const waiting = planBacklog(speakMsgs, Math.max(lastHeard(slug), speakFloorRef.current)).say.filter(
        (m) => !kept.has(m.time) && !(foreign && spokenForm(m.text) === lastSpoken().text),
      );
      if (waiting.length) {
        if (seq === 1) diagEvent('voice', `early speech: ${waiting.length} finished repl${waiting.length === 1 ? 'y waits' : 'ies wait'} to be said first — turn ${turn} waits for its full text`);
        return false;
      }
    }
    // the reply being written answers a message of his OLDER than his newest (his waits are long: a second message
    // goes out before the first sentence): these sentences may be from either run, and a reply that already shows some
    // text reads as "answered" to the count below — full text, the classic way (DX-24)
    if (!earlyRef.current!.active() || earlyRef.current!.complete()) {
      const writing = [...msgs].reverse().find((m) => m.role === 'assistant' && m.done === false);
      const q = writing?.parent ? msgs.find((m) => m.id === writing.parent) : undefined;
      if (q && isHis(q) && q.time < hisNewest(msgs)) {
        if (seq === 1) diagEvent('voice', `early speech: his newer message waits behind the reply being written — turn ${turn} waits for its full text`);
        return false;
      }
    }
    // an older turn of the owner's is still unanswered (its run goes on behind this one): its reply lands later
    // and must not be spoken after this one — this turn waits for its full text, the line keeps its order
    if (!earlyRef.current!.active()) {
      const floor = Math.max(lastHeard(slug), speakFloorRef.current);
      const asked = speakMsgs.filter((m) => m.role === 'user' && m.time > floor && !isOnboardPrompt(m.text)).length;
      const answered = speakMsgs.filter((m) => m.role === 'assistant' && m.time > floor && !!m.text.trim()).length;
      if (asked - answered > 1) {
        if (seq === 1) diagEvent('voice', `early speech: an older turn is still unanswered — turn ${turn} waits for its full text`);
        return false;
      }
    }
    settleDropped();
    if (foreign) yieldDeck();
    let ok = earlyRef.current!.feed(turn, seq, text, done);
    if (!ok && earlyTalkedOver()) {
      // he talked over the old reply and has sent a new turn since: this one answers him, the old rest is dropped
      supersedeEarly('talked over — a newer turn is being answered');
      ok = earlyRef.current!.feed(turn, seq, text, done);
    }
    if (!ok) diagEvent('voice', `early speech: turn ${turn} waits for the full reply (another early reply is still being said)`);
    else if (seq === 1) {
      diagEvent('voice', `early speech: turn ${turn} — first sentence in`);
      talkedOverRef.current = earlyOverRef.current = null;
      // the owner's message this reply answers (his newest now): its own finished reply comes after it
      earlyAskedRef.current = hisNewest(msgs);
      earlyHeardRef.current = lastHeard(slug);
    }
    return ok;
  };
  /** the agent says whether the owner's turn is open (words since the last "over", or speaking);
   *  no agent / no answer = closed (`unanswered`), a reply is never held hostage */
  async function askTurnOpen(unanswered = false): Promise<boolean> {
    try {
      const room = roomRef.current;
      const agent = room && servingAgent(room);
      if (!room || !agent) return unanswered;
      const res = await room.localParticipant.performRpc({
        destinationIdentity: agent.identity,
        method: 'turn_open',
        payload: '{}',
        responseTimeout: 2_000,
      });
      return !!JSON.parse(res).open;
    } catch {
      return unanswered;
    }
  }
  // ── duplex 12-17: the agent's view of the owner's turn, pushed (turn_state) ─────────────────
  // open = words since the last "over" / the owner speaking now. A reply never starts while it is
  // open (R2): it is synthesized and HELD; real words over a playing reply pause it (D1); both go
  // on the moment the turn closes (R4). No agent / an old agent = never open = today's behaviour.
  const [turnOpen, setTurnOpen] = useState(false);
  const turnOpenRef = useRef(false);
  const turnSeqRef = useRef({ seq: 0, at: 0 });
  const toneTurnRef = useRef(false); // T2 (slice 2): this turn already had its tone
  // O4 (slice 2, on hold): the reply the owner talked over and an answer replaced — what it had not said, kept for ▶ "rest"
  const [rest, setRest] = useState<{ key: string; text: string } | null>(null);
  // W3 (slice 2, on hold): the agent asks, on the card and never aloud, whether to send the words that have waited
  const [offer, setOffer] = useState<{ words: number } | null>(null);
  const talkPausedRef = useRef(false); // the deck is paused because the owner's words opened their turn
  const playNowRef = useRef(false); // the owner chose to hear it now (▶): their open turn does not pause it
  /** his open turn holds a reply back — not while his mic is off: he cannot be talking then */
  const turnHolds = () => turnOpenRef.current && micOffRef.current === null;
  const keptWordsRef = useRef(false); // "classic": the mic was opened over a reply with words kept — they do not pause it
  function releaseHeldReply(why: string, then?: 'answer' | 'resume') {
    const sp = getSpeech();
    if (talkPausedRef.current) {
      talkPausedRef.current = false;
      if (sp.phase === 'paused' && then === 'answer' && slice2On()) {
        // O4 (slice 2, on hold): his words over the reply were a question or a correction — the agent answers them; the rest
        // of the old reply is not spoken, it stays readable with ▶ "rest" on its bubble
        const text = unsaidRest();
        const target = lastAssistant;
        earlyRef.current?.cancel('talk-over answered');
        stopSpeech();
        if (text && target) setRest({ key: target.id || String(target.time), text });
        diagEvent('voice', convLine(convRef.current, `turn closed (${why}) — an answer comes; the rest of the old reply (${text.length} chars) is not spoken`));
      } else if (sp.phase === 'paused') {
        diagEvent('voice', `turn closed (${why}) — the paused reply goes on`);
        resumeSpeech();
      }
    }
    if (sp.held) {
      diagEvent('voice', `turn closed (${why}) — the held reply plays`);
      releaseSpeech();
    }
  }
  function applyTurnOpen(open: boolean, why: string, then?: 'answer' | 'resume') {
    if (turnOpenRef.current === open) return;
    turnOpenRef.current = open;
    setTurnOpen(open);
    if (open) {
      if (earlyRef.current?.busy()) {
        talkedOverRef.current ??= hisNewest(msgsRef.current);
        if (!earlyOverRef.current) earlyOverRef.current = null; // a new turn: judged anew
      }
      const t = talkedDeckRef.current;
      if (deckForeign() && !(t?.words === lastSpoken().text && t.over)) talkedDeckRef.current = { words: lastSpoken().text, since: hisNewest(msgsRef.current), over: null };
    } else {
      // judged at the close: all he said is in, and what sounds from here on is another matter
      let notOver = false;
      if (talkedOverRef.current !== null && earlyOverRef.current === null) notOver = !(earlyOverRef.current = spokeOver(earlyRef.current!.soundedAt));
      const t = talkedDeckRef.current;
      if (t && t.over === null && t.words === lastSpoken().text) notOver = !(t.over = spokeOver(speechSoundedAt())) || notOver;
      if (notOver) diagEvent('voice', 'your turn was not over the reply (silent since before it sounded) — it plays to its end');
    }
    diagEvent('voice', `your turn ${open ? 'opened' : 'closed'} (${why})`);
    if (!open) {
      keptWordsRef.current = false;
      toneTurnRef.current = false; // T2 (slice 2): one tone per turn
      releaseHeldReply(why, then);
    }
  }
  turnRpcRef.current = (open, seq, then) => {
    const last = turnSeqRef.current;
    // an older push that arrived late is ignored; a restarted agent counts from 1 again
    if (seq && seq <= last.seq && Date.now() - last.at < 3000) return;
    turnSeqRef.current = { seq, at: Date.now() };
    applyTurnOpen(open, 'agent', then);
  };
  // the owner may open their turn while a reply is being made: its first audio asks again (speech.ts)
  useEffect(() => {
    setPlayGate(() => {
      // …nor at the first audio of a later unit of an early reply that was already playing: it starts and pauses
      const midReply = !!earlyRef.current?.busy() && earlyRef.current.unitCount() >= 2;
      const hold = modeRef.current === 'free' && turnHolds() && !playNowRef.current && !midReply;
      if (hold) diagEvent('voice', 'your turn opened while the reply was being made — held at its first audio');
      return hold;
    });
    return () => setPlayGate(null);
  }, []);
  // S2: a reply the page starts waits until 0.4 s after the owner's last sound, and as long as he goes on speaking
  // (lib/speech.ts asks `again` when a wait is over). Not asked again: a later unit of an early reply that is already
  // sounding (it starts, and pauses under his words), and his own ▶
  useEffect(() => {
    setQuietGate((again) => {
      if (!again) return quietWait();
      const midReply = !!earlyRef.current?.onDeck() && earlyRef.current.unitCount() >= 2;
      return midReply || playNowRef.current ? 0 : voiceWait();
    });
    return () => setQuietGate(null);
  }, []);
  // D1: real words over a playing reply pause it (the agent opened the turn); the owner's own ▶ wins
  useEffect(() => {
    if (speech.phase === 'idle') playNowRef.current = false;
    if (mode !== 'free' || !turnOpen || micMuted || speech.phase !== 'playing' || playNowRef.current) return;
    // a turn that opened and closed again right away: this render still says open, the close has already run and found
    // nothing paused — pausing now would leave the reply silent until the 3 s query below
    if (!turnHolds() || keptWordsRef.current) return;
    diagEvent('voice', 'your words over the reply — it pauses until you say over');
    talkPausedRef.current = true;
    pauseSpeech();
  }, [turnOpen, speech.phase, mode, micMuted]);
  // a pushed "closed" that never arrived must not hold a reply for good: while one is held (or
  // paused under the owner's words) ask the agent every 3 s — the old turn_open query, fallback only
  useEffect(() => {
    if (!speech.held && !talkPausedRef.current) return;
    const t = setInterval(() => {
      void askTurnOpen().then((open) => {
        if (!open && turnOpenRef.current) applyTurnOpen(false, 'asked');
        else if (!open && (getSpeech().held || talkPausedRef.current)) releaseHeldReply('asked');
      });
    }, 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speech.held, speech.phase, turnOpen]);
  // leaving hands-free (the red ■, "over and out") ends the duplex: a reply still held is dropped
  // (it is in the transcript, the listen chip plays it), a pause under his words is forgotten
  useEffect(() => {
    if (mode === 'free') return;
    earlyRef.current?.cancel('left hands-free');
    talkPausedRef.current = false;
    if (getSpeech().held) {
      diagEvent('voice', 'left hands-free — the held reply is dropped');
      stopSpeech();
    }
  }, [mode]);
  // the rest of a talked-over reply goes with the next reply that plays (slice 2, O4)
  useEffect(() => {
    if (speech.phase === 'playing') setRest((r) => (r && lastAssistant && (lastAssistant.id || String(lastAssistant.time)) !== r.key ? null : r));
  }, [speech.phase]);
  // T2 (slice 2, on hold — lib/slice2.ts): one soft two-note tone per turn when a reply has been held ≥ 20 s and he has paused ≥ 2 s
  // — never over his voice
  useEffect(() => {
    if (!slice2On() || mode !== 'free' || !speech.held || !speech.ready) return;
    const since = Date.now();
    const t = setInterval(() => {
      if (toneTurnRef.current || Date.now() - since < toneHoldMs() || quietFor() < TONE_PAUSE_MS) return;
      toneTurnRef.current = true;
      diagEvent('voice', convLine(convRef.current, 'a reply has waited for you ≥ 20 s and you paused — one soft tone'));
      playTone();
    }, 250);
    return () => clearInterval(t);
  }, [mode, speech.held, speech.ready]);
  // the "wants to speak" card's clock
  const [wantSecs, setWantSecs] = useState(0);
  useEffect(() => {
    if (!(speech.held && speech.ready)) return;
    const t0 = Date.now();
    setWantSecs(0);
    const t = setInterval(() => setWantSecs(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, [speech.held, speech.ready]);
  // ▶ on the card: it plays now, by the owner's choice; their words stay in their turn (D3)
  function playHeldNow() {
    playNowRef.current = true;
    diagEvent('voice', 'play now (▶) — the owner chose to hear it');
    releaseSpeech();
  }

  // armed by a tap IN this session (switchMode 'free'), not by an arrival —
  // auto-play of old replies is for ARRIVALS only (req 09-30 live pass:
  // 'only when I enter, not if I am in it')
  const freeJustArmedRef = useRef(false);
  const escapeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [idleTick, setIdleTick] = useState(0); // re-runs the speak effect on idle
  function freeMicGiveBack() {
    // the wait of their sent turn is over — unless what was just said is not its answer (lib/hf-mute.ts)
    const said = freeSpokeMsgRef.current;
    if (!notTheirReply(msgsRef.current.find((m) => m.time === said), sentAfterRef.current)) owedRef.current = false;
    freeSpokeRef.current = false;
    freeSpokeMsgRef.current = 0;
    setFreeCycle('listening');
    if (modeRef.current === 'free') void mic(true);
  }
  // The mic is only given back unspeaked when the run-end channel is DEAD:
  // any SSE traffic (heartbeat, step, idle) proves it alive and re-arms this
  // timer. Real agent runs work 1-3 minutes (req 09-29: a flat 20s cap opened
  // the mic mid-work on every multi-step run and the reply then never spoke
  // itself), so silence alone is never evidence of a stuck run. A genuinely
  // hung run is the stall watchdog's job (abort at 10min → session.idle).
  function armFreeEscape(ms: number, why: string) {
    if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
    escapeTimerRef.current = setTimeout(() => {
      escapeTimerRef.current = null;
      // an early reply that is waiting for its run to end is "spoken" too — but a run-events stream that is
      // dead for 35 s ends it (the deck still playing a unit keeps it: asked again once it is idle)
      const ev = earlyRef.current;
      const earlyWait = !!ev && ev.active() && !ev.finished;
      if (earlyWait && getSpeech().phase !== 'idle') return armFreeEscape(15_000, why);
      if (freeCycleRef.current !== 'processing' || (freeSpokeMsgRef.current && !earlyWait)) return;
      if (earlyWait) ev!.cancel('the run-events stream is dead');
      diagEvent('voice', `hands-free: ${why} — mic back unspeaked`);
      escapedRef.current = true;
      freeMicGiveBack();
      openSentMicRef.current();
    }, ms);
  }
  useEffect(() => {
    if (freeCycle === 'processing') {
      if (resumeRef.current) {
        // late-idle resume: the "over" timestamp and the idle flag must
        // survive, or the already-landed reply fails the speak gates below
        resumeRef.current = false;
      } else {
        freeWaitSinceRef.current = Date.now();
        speakFloorRef.current = Date.now() - 20_000;
        // a new turn: an early reply of the last one that is still being said runs on (its next turn waits
        // for it, as one reply at a time always did); one still waiting for its run to end is over
        const ev = earlyRef.current;
        if (ev?.active() && !ev.finished) ev.cancel('a new turn was sent');
        if (ev && !ev.busy()) ev.reset();
        freeSpokeMsgRef.current = ev?.busy() ? freeSpokeMsgRef.current : 0;
        freeSpokeRef.current = false;
        runIdleRef.current = false;
        escapedRef.current = false;
      }
      // heartbeat every 25s — 35s of nothing means the stream is truly gone
      armFreeEscape(35_000, 'run-events stream dead 35s');
    }
    return () => {
      if (escapeTimerRef.current) {
        clearTimeout(escapeTimerRef.current);
        escapeTimerRef.current = null;
      }
    };
  }, [freeCycle]);
  useEffect(() => {
    if (freeCycle !== 'processing') return;
    // opencode completes one assistant message PER STEP: a mid-run step is a
    // "completed" message, and speaking it restarts the deck when the next
    // step lands 10-20s later (req 09-28: audio restarted from the start).
    // Speak only once the run is fully over (session.idle nudge).
    if (!runIdleRef.current) return;
    // EARLY-START SPEECH: this reply began speaking sentence by sentence while it was written. The run is
    // over: the rest of the finished reply follows, and the guards below never see it again.
    const early = earlyRef.current!;
    settleDropped();
    // a line the arrival path queued (the skipped-count line, a "catch up" reply) once the early reply has said all it
    // had: the finished early reply stayed "active" until a newer reply came and swallowed it — it goes the normal way
    if (early.complete() && sayRef.current) early.reset();
    if (early.active() && !early.finished && earlyTalkedOver()) {
      // a newer turn's finished reply while the one he talked over is still unfinished — only one that answers something
      // HE has sent since (a report landing after words he never sent, or behind what he did send, drops nothing)
      const since = Math.max(talkedOverRef.current!, earlyAskedRef.current);
      const newer = msgs.find((m) => m.role === 'assistant' && m.done !== false && !!m.text.trim() && answersSince(msgs, m, since) && early.peek(m.text) === 'none');
      if (newer) supersedeEarly('talked over — the newer turn\'s finished reply is here', newer.time);
    }
    if (early.active()) {
      let la = lastAssistant;
      let certain = false; // `la` is this early reply's own by the message it answers
      // a QUEUED turn (replay c05, 12-25): he said "over" again while this reply's run was still going, so his next
      // message is already in the transcript when this run ends — the "newer than his last message" test below would
      // never accept this reply, the early reply would stay unfinished (and busy) and hold the next turn for its 8 s
      // none-wait. This turn's own reply is the first finished one after the message it answers that reads as the
      // continuation of what was said, else the one the brain says answers it: bind that one (a report that landed
      // behind it is never taken for its rest).
      // (bounded only by a real talk-over: a push alone may come before the poll has even the message this one answers —
      // "his newest then" was an older one and the reply was never matched, DX-26d)
      const ask: EarlyAsk = { asked: earlyAskedRef.current, heard: earlyHeardRef.current, upTo: earlyTalkedOver() ? talkedOverRef.current! : Infinity, said: early.said };
      if (!early.finished) {
        const own = replyOfEarly(msgs, ask);
        if (own) {
          la = own;
          certain = true;
        }
      }
      if (early.finished && la && early.boundTime !== la.time) {
        // a newer reply than the early one: it waits for the early one to be said, then goes the normal way
        if (early.busy()) return;
        early.reset();
      } else {
        if (!la || la.done === false || early.finished) return;
        // the finished reply of THIS turn: created after the owner's turn and after "over" (a poll that has
        // not caught up yet still shows the last turn's — that one is never matched against these sentences)
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
        if ((!certain && lastUser && la.time <= lastUser.time) || la.time < speakFloorRef.current) return;
        // one that names the message it answers and was not found above is another's (a report's), or his message
        // is not in the list: never taken for this one's rest. His own still being written: wait for it
        const other = !certain && !!la.parent;
        if (other && msgs.some((m) => m.role === 'assistant' && m.done === false && answersAsk(msgs, m, ask))) {
          earlyNoneSinceRef.current = 0;
          return;
        }
        // …and one that names none must read as the continuation of what was said. One that does not is most likely
        // the last turn's reply while this turn's has not been polled yet: wait for the real one (a few seconds),
        // and only then take it whole — a reply that was never matched is said in full, never dropped
        if (other || (!certain && early.peek(la.text) === 'none')) {
          if (!earlyNoneSinceRef.current) earlyNoneSinceRef.current = Date.now();
          if (Date.now() - earlyNoneSinceRef.current < 8_000) {
            window.setTimeout(() => setEarlyTick((t) => t + 1), 1_500);
            return;
          }
        }
        earlyNoneSinceRef.current = 0;
        if (other) {
          // no reply can be told to be this turn's: what was said stands, and the waiting replies are said whole,
          // oldest first, as ever — nothing is lost
          diagEvent('voice', 'early speech: no reply of this turn can be told — the waiting replies are said whole');
          early.finish(early.said, 0);
          setEarlyTick((t) => t + 1);
          return;
        }
        finishEarly(la);
        return;
      }
    }
    // the OLDEST unheard finished reply first (L16, 11-30): replies that landed in one wait are said
    // one after another — the newest alone left the others unspoken.
    // a.time is the message CREATED time: a fast run creates the reply before
    // the client stamps "over" (data-channel latency), so allow a grace and
    // gate on the heard-watermark instead — else the reply is never spoken
    const pick = sayRef.current;
    const heard = lastHeard(slug);
    // a reply still being written holds the line — but not a finished reply to an EARLIER message of his: with a
    // second message queued, the first reply does not wait for the second one's run (DX-24c)
    const earlierDone =
      lastAssistant?.done === false &&
      !!lastAssistant.parent &&
      speakMsgs.some((m) => m.role === 'assistant' && m.done !== false && !!m.text.trim() && m.time > heard && !!m.parent && m.parent !== lastAssistant.parent);
    if (lastAssistant?.done === false && !pick && !earlierDone) return;
    let a: { text: string; time: number; done?: boolean; autoReply?: boolean } | undefined;
    if (pick) {
      a = pick; // the arrival path's pick: a "catch up" reply, or the skipped-count line
    } else if (speakFloorRef.current) {
      // capped (MAIN 11-30): the 5 most recent, oldest first; the older ones wait for "catch up"
      const plan = planBacklog(speakMsgs, Math.max(heard, speakFloorRef.current));
      noteSkipped(plan.skipped);
      a = plan.say[0];
    } else {
      a = lastAssistant && lastAssistant.time > heard ? lastAssistant : undefined;
    }
    if (!a) return;
    // the reply streams: opencode creates the assistant message the moment
    // the run starts — speaking it then would read out a growing fragment.
    // Only a completed reply (time.completed) may be spoken.
    if (a.done === false) return;
    // message polls recreate objects — the SAME message must not restart
    // (a second startSpeech stops the first one mid-playback)
    if (freeSpokeMsgRef.current === a.time) return;
    // the new conversation: his finished answer takes the deck from a reply he talked over (that one waits for "catch
    // up"); anything else on the deck plays to its end first. Classic: as ever — the reply goes on, then the answer
    if (convRef.current === 'new' && deckForeign()) {
      const over = talkedDeckRef.current;
      if (pick || !over || !deckTalkedOver() || !answersSince(msgs, a as Msg, over.since)) return;
      yieldDeck();
    }
    // ONE reply at a time (30 Nov rule, kept 12-09): while any reply is out loud, loading or
    // paused, every other waiting reply waits — a report AND an answer. The cycle ends with the
    // playing reply, the mic comes back, and the arrival path speaks the next unheard one then.
    if (freeSpokeMsgRef.current && getSpeech().phase !== 'idle') return;
    freeSpokeMsgRef.current = a.time;
    sayRef.current = null; // a pick is said once
    // the echo's answer is never spoken (pwa-flow-fix 11-03): the reply to a
    // discarded echo prompt — the user message right before it — stays silent
    const ai = msgs.findIndex((m) => m.role === 'assistant' && m.time === a.time);
    const pre =
      ai > 0 ? [...msgs.slice(0, ai)].reverse().find((m) => m.role === 'user') : undefined;
    if (pre && pre.time === echoDiscardedAtRef.current) {
      diagEvent('voice', 'echo discard: the echo answer stays unspoken');
      freeMicGiveBack();
      return;
    }
    // L16: hands-free is the exception — while it is on, every answer is spoken, a typed turn's
    // too (you switched it on to listen; lead-review L16, decided again 11-23)
    try {
      if (!shouldAutoSpeak(a, isMainSlug(slug))) {
        // quiet-assess: silent verdict reply — give the mic back, no voice
        diagEvent('voice', 'auto-verdict reply — not spoken');
        freeMicGiveBack();
        return;
      }
      // R2/R3: synthesis never waits, playback waits for the owner's turn to close
      startSpeech(a.text, slug, { hold: turnHolds(), gated: true });
      if (turnHolds()) diagEvent('voice', 'a reply is due while your turn is open — synthesized, held');
    } catch {
      freeMicGiveBack(); // TTS failed to start — don't leave the mic hostage
    }
    return;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freeCycle, lastAssistant, slug, idleTick, earlyTick]);
  useEffect(() => {
    if (freeCycle !== 'processing') return;
    // LIVE store read, not the render snapshot: startSpeech() sets phase to
    // 'loading' during the previous effect — this effect's `speech` closure
    // still says 'idle', and trusting it handed the mic back immediately
    const live = getSpeech();
    if (live.phase === 'playing') {
      freeSpokeRef.current = true;
      // real audio went out — this reply counts as heard (req 09-30): a
      // later arrival in this session must not auto-play it again
      if (freeSpokeMsgRef.current) {
        markHeard(slug, freeSpokeMsgRef.current);
        // something was played here: the next waiting replies follow oldest first — never the
        // "newest only" of a freshly opened page, which would skip a middle reply (12-09)
        openPlayedRef.current = Math.max(openPlayedRef.current, freeSpokeMsgRef.current);
      }
      // barge-in window (pwa-flow-fix 11-03): the mic comes back while the
      // reply plays — speech over it pauses the deck (the watcher below);
      // deck-echo is discarded by match, not by mute
      if (modeRef.current === 'free') void mic(true);
      return;
    }
    // loading/paused keep the mic muted — nothing to hand back yet. But a deck
    // stuck there (TTS stalled in loading, a barge-in pause nobody resumed)
    // held the mic hostage forever (owner 11-11 "mic dead after the reply"):
    // the escape timer is cancelled once speech started, so this is the only
    // exit — a bounded wait, then stop the deck and rearm the mic.
    // …but not a reply HELD for the owner's open turn, nor one paused under their words (D1): those
    // wait for them, as long as they talk
    // …nor one that waits for him to finish speaking (the quiet gate, 15 s at most)
    if (live.held || live.waiting || talkPausedRef.current) return;
    if (live.phase !== 'idle' && freeSpokeMsgRef.current) {
      const stuck = live.phase;
      const t = setTimeout(() => {
        if (freeCycleRef.current !== 'processing' || getSpeech().phase !== stuck) return;
        diagEvent('voice', `hands-free: deck stuck in ${stuck} — mic back`);
        stopSpeech();
        freeMicGiveBack();
      }, stuck === 'paused' ? 30_000 : FIRST_AUDIO_MS); // armed after the deck's own limit: that one says it failed
      return () => clearTimeout(t);
    }
    // an early reply between two of its units, or still waiting for its run to end: not over
    if (earlyRef.current?.busy()) return;
    if (live.phase !== 'idle' || !freeSpokeMsgRef.current) return;
    // idle after a start attempt: natural end or user stop (freeSpokeRef
    // true), or playback never got going (TTS failure) — either way the
    // cycle is over, the mic goes back
    freeMicGiveBack();
  }, [freeCycle, speech.phase, speech.held, speech.waiting, turnOpen, earlyTick]);

  // "classic": a mic turned off by a send opens by itself once nothing is left to wait for. Judged from what is
  // there, not from one event: a reply heard or stopped, a quiet one, a failed run or speech, a discarded echo,
  // a jump to another root, a refresh — none can leave it dead (lib/hf-mute.ts openAfter)
  useEffect(() => {
    if (mode !== 'free' || micOff !== 'sent') return;
    let quietSince = 0;
    const t = setInterval(() => {
      const wait = openAfter({
        up: voiceStateRef.current === 'ready' && !!lastGoodPollRef.current && !(micRefusedHiddenRef.current && document.hidden),
        speaking: getSpeech().phase !== 'idle' || !!earlyRef.current?.busy(),
        committing: committingRef.current > 0,
        owed: owedRef.current,
        processing: freeCycleRef.current === 'processing',
        running: busyRef.current || brainBusyRef.current || liveRef.current,
      });
      if (wait === null) return void (quietSince = 0);
      quietSince ||= Date.now();
      if (Date.now() - quietSince < wait) return;
      quietSince = 0;
      // their own wait died: end the cycle with it (a "processing" that is not theirs is left alone)
      if (owedRef.current && freeCycleRef.current === 'processing') giveBackRef.current();
      openSentMicRef.current();
    }, 200);
    return () => clearInterval(t);
  }, [mode, micOff]);
  /** a run failed: no reply is coming, so the wait of a sent turn is over */
  function noReplyComing() {
    if (micOffRef.current === 'sent' && freeCycleRef.current === 'processing' && getSpeech().phase === 'idle' && !earlyRef.current?.busy())
      giveBackRef.current();
  }
  const noReplyComingRef = useRef(noReplyComing);
  noReplyComingRef.current = noReplyComing;

  // KEYWORDS, not barge-in (owner 11-13 r2): sound in the mic never touches a
  // playing reply — the agent turns a whole command utterance into
  // 'voice_command' (stop / pause / resume / faster / slower). A prompt that
  // MATCHES the spoken text is the phone hearing itself: discarded (above).
  const echoDiscardedAtRef = useRef(0);

  // e2e seam (voice-test opt-in only — lib/voice-test.ts): the voice specs
  // start the deck directly and send the agent's commands. No production
  // surface, no new deps.
  useEffect(() => {
    if (!voiceTestOn()) return;
    const w = window as unknown as {
      __ozSpeak?: (t: string) => void;
      __ozVoiceCommand?: (cmd: string) => boolean;
    };
    w.__ozSpeak = (t: string) => startSpeech(t, slug);
    // what the agent's 'voice_command' RPC does — sim rooms have no agent
    w.__ozVoiceCommand = (cmd: string) => voiceCommand(cmd);
  }, [slug]);

  // run-completion + failure channel, subscribed for the WHOLE session in
  // every mode (not just hands-free): 'idle' late — after the dead-stream
  // escape already gave the mic back — must still arrive somewhere to trigger
  // the recovery below, and 'error|…' (rejected prompt, watchdog stall abort)
  // must end the "working…" wait the second it happens. Heartbeats are
  // liveness only; 'step' refreshes the transcript.
  const loadMsgsRef = useRef(loadMsgs);
  loadMsgsRef.current = loadMsgs;
  const armFreeEscapeRef = useRef(armFreeEscape);
  armFreeEscapeRef.current = armFreeEscape;
  const giveBackRef = useRef(freeMicGiveBack);
  giveBackRef.current = freeMicGiveBack;
  useEffect(() => {
    setPlayFailHandler(() => {
      if (modeRef.current !== 'free') return;
      diagEvent('voice', 'tts play() rejected — mic back unspeaked');
      giveBackRef.current();
    });
    return () => setPlayFailHandler(null);
  }, []);
  useEffect(() => {
    if (!slug) return;
    // openRunEvents, not a bare EventSource: a reconnect the worker answers
    // 503 (pinned channel coming back) CLOSES an EventSource for good — on
    // 11-30 the page then had no run-events from 15:24 on (lib/run-events-client.ts)
    resetRunSignals();
    const onRunEvent = (ev: { data: string }) => {
      // the new lines a brain with `caps` sends (tree|…, file|in|…, file|out|…): the skin feed's, nobody else's
      if (feedRunLine(ev.data)) return;
      // failure channel: a dead run must never hold "working…" while the
      // server already knows (2026-09-30: 15 minutes of held busy state)
      if (ev.data.startsWith('error|')) {
        const msg = ev.data.slice('error|'.length);
        diagEvent('busy', `run-error ${slug}: ${msg}`);
        if (busyRef.current) {
          wedgeFiredRef.current = true;
          setError(`no reply — ${msg}. Send again.`);
          setBusy(false);
        }
        noReplyComingRef.current();
        return;
      }
      // hands-free voice-cycle logic needs the room live; the error channel
      // above is the only part text mode consumes
      if (modeRef.current !== 'free' || voiceStateRef.current !== 'ready') return;
      // any traffic proves the stream alive — re-arm the dead-stream escape
      // (no-op while listening: the callback checks the cycle)
      armFreeEscapeRef.current(35_000, 'run-events stream dead 35s');
      // 'idle' = session.idle = the whole run (every step) is over — the only
      // signal that may trigger the auto-listen; 'step' = one step message
      // completed mid-run, refresh-only
      if (ev.data === 'idle') {
        // arrived mid-run (req 09-30): the reply may have completed before
        // this cycle armed — the "not older than this cycle" gate would skip
        // it forever, so an arrival wait speaks any completed reply
        if (arrivedBusyRef.current) {
          arrivedBusyRef.current = false;
          freeWaitSinceRef.current = 0;
          speakFloorRef.current = openPlayedRef.current;
        }
        void loadMsgsRef.current({ follow: true }); // pull the completed reply instantly
        runIdleRef.current = true;
        setIdleTick((t) => t + 1);
        // stuck-cycle escape: idle arrived but nothing may speak (reply never
        // completes, or is older than this cycle) — 15s to start or mic goes
        // back; a real speech start flips freeSpokeMsgRef and cancels it
        armFreeEscapeRef.current(15_000, 'idle seen but no speech started in 15s');
        // the escape already fired (mic back unspeaked) and the reply
        // finished anyway — re-enter the cycle to speak it. Mutes the mic
        // for the playback (one voice path); the user's speech keeps
        // buffering agent-side meanwhile (manual keyword turns), nothing lost
        if (escapedRef.current && freeCycleRef.current === 'listening') {
          escapedRef.current = false;
          resumeRef.current = true;
          setFreeCycle('processing');
        }
      } else if (ev.data === 'step') {
        void loadMsgsRef.current();
      }
    };
    const sub = openRunEvents(slug, (data) => onRunEvent({ data }), {
      onReopen: (n, w) => diagEvent('voice', `run-events stream refused — reopening in ${w}ms (#${n})`),
    });
    return () => sub.close();
  }, [slug]);

  // on-arrival voice cycle (req 09-30): entering a session hands-free must
  // match the room's reality BEFORE the mic goes hot —
  //  · session working → 'processing' (mic paused) until the run settles,
  //    then the reply auto-speaks (SSE idle above, or the busy-clear nudge)
  //  · idle + unheard completed reply → auto-play it once, mic muted for the
  //    playback like every other cycle
  //  · idle + everything heard → listening immediately, mic hot, talk away
  useEffect(() => {
    if (mode !== 'free' || voiceState !== 'ready' || freeCycle !== 'listening' || !slug) return;
    // arrived by a voice switch: its line is said first, the waiting replies are counted, not read
    // (the switch effect below) — then this looks again (a run going here still speaks its answer)
    // (and a page leaving a dead root says nothing in the moment before it is gone)
    if (
      switchHereRef.current ||
      backNoticeRef.current ||
      settleOnPollRef.current ||
      deadLeftRef.current ||
      pendingFor(slug, pinRef.current)
    )
      return;
    if (freeJustArmedRef.current) {
      // hands-free was just switched ON here — the user is about to talk,
      // not catch up: never read an old reply now (mid-run the pause below
      // still applies, and its RESULT still auto-speaks when it lands)
      freeJustArmedRef.current = false;
      if (!busy) {
        const a = lastAssistant;
        if (a && a.done !== false) {
          openPlayedRef.current = Math.max(openPlayedRef.current, a.time);
        }
        return;
      }
    }
    if (busy) {
      // arrivals only: the user's own commits (over / tap / text send) run
      // their own cycle — and arrivedBusyRef keeps the busy ticks that
      // follow from re-arming anything
      if (!arrivedBusyRef.current && freeCycleRef.current === 'listening') {
        arrivedBusyRef.current = true;
        void mic(false); // working — no talking into a run you didn't start
        setFreeCycle('processing');
        // (hands-free: mic(false) is a no-op — only the owner shuts the mic; the cycle label alone moves)
        diagEvent('voice', 'arrived mid-run — working, reply speaks when it settles (hands-free mic stays open)');
      }
      return;
    }
    // stale sessionStorage paint must never speak: wait for the first real
    // poll (a mid-run step message can sit completed in the cache)
    if (!lastGoodPollRef.current) return;
    const newest = lastAssistant;
    if (!newest || newest.done === false) return;
    // duplex 12-17: an open turn no longer holds the reply BACK (the old 12-09 gate asked the agent
    // 2–3 times a second and kept the reply from even being synthesized): it enters the cycle now,
    // is synthesized, and the speak effect holds its PLAYBACK until the agent says the turn closed.
    // inside a hands-free stretch (something was played or armed here): every unheard reply, oldest
    // first (11-30: two replies in one wait — the older one was never said), at most the 5 most
    // recent; then the count of the older ones, which "catch up" reads (MAIN 11-30). Opening the
    // page: the newest only, as before — an old backlog is never read out.
    let a: Msg | undefined;
    let line = '';
    if (catchupRef.current.length) {
      a = catchupRef.current.shift();
      sayRef.current = a ? { text: a.text, time: a.time, autoReply: a.autoReply } : null;
    } else if (openPlayedRef.current) {
      const plan = planBacklog(speakMsgs, Math.max(openPlayedRef.current, lastHeard(slug)));
      noteSkipped(plan.skipped);
      a = plan.say[0];
      if (!a && noticeDueRef.current) {
        line = skippedLine(noticeDueRef.current);
        noticeDueRef.current = 0;
        countLineRef.current = spokenForm(line);
        sayRef.current = { text: line, time: -Date.now() }; // its own unique stamp, never "heard"
      }
      if (a && (a.time <= openPlayedRef.current || a.time <= lastHeard(slug))) return;
      if (a) openPlayedRef.current = a.time;
    } else {
      a = newest;
      if (a.time <= lastHeard(slug)) return;
      openPlayedRef.current = a.time;
    }
    if (!a && !line) return;
    freeWaitSinceRef.current = 0; // the heard-watermark gates, not "over"
    // say exactly the reply picked here (then the next one) — a pick in sayRef needs no floor
    if (a && !sayRef.current) speakFloorRef.current = a.time - 1;
    runIdleRef.current = true; // pretend the idle nudge arrived
    resumeRef.current = true; // entering processing must not wipe the flags
    void mic(false); // the playback holds the mic, same as every other cycle
    setFreeCycle('processing');
    setIdleTick((t) => t + 1);
    armFreeEscape(15_000, 'on-open unheard reply: no speech started in 15s');
    diagEvent('voice', line ? `backlog: ${line}` : 'on-open unheard reply — auto-play');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, voiceState, busy, freeCycle, lastAssistant, slug, backlogTick]);

  // ── first turn: the door ends on the walk-through in MAIN ─────────────
  // (the door walked, nothing heard from this device yet) → the card: type,
  // hold, hands-free + "over" — each done once, for real. STT is proven by
  // the transcript landing as your message; each reply arrives before the
  // next way; then "you are in". Re-walkable: ?teach=1 (settings → the three
  // ways), and a walk left halfway resumes here (TEACH_KEY).
  useEffect(() => {
    let on = false;
    let lang: Lang = 'en';
    let start: Ways = ALL_TODO;
    try {
      const q = new URLSearchParams(window.location.search);
      // MAIN after the door — or any session a ?first=1 link names (the
      // door's own link carries it) — while no turn came through here
      const asked = q.get('first') === '1';
      const again = q.get('teach') === '1';
      const saved = JSON.parse(localStorage.getItem(TEACH_KEY) || 'null') as {
        slug?: string;
        ways?: Ways;
      } | null;
      const resume = !again && saved?.slug === slug && saved.ways ? saved.ways : null;
      on =
        !!slug &&
        (again ||
          !!resume ||
          (!localStorage.getItem(FIRST_TURN_KEY) &&
            ((isMainSlug(slug) && !!localStorage.getItem(DOOR_KEY)) || asked)));
      if (resume) start = { ...ALL_TODO, ...resume };
      // kept from the first frame: dropping ?teach=1 below re-keys the page
      // (Next remounts it on a search-param change) — the remount resumes
      if (on) localStorage.setItem(TEACH_KEY, JSON.stringify({ slug, ways: start }));
      if (on && again) {
        // one walk per ask: a reload resumes it (TEACH_KEY), never restarts it.
        // Only once the slug is here — the first pass runs with slug ''
        q.delete('teach');
        const rest = q.toString();
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${rest ? `?${rest}` : ''}`
        );
      }
      const p = JSON.parse(localStorage.getItem(TF_PREFS_KEY) || '{}') as { lang?: string };
      lang = p.lang === 'fr' ? 'fr' : 'en';
      setFirstLang(lang);
    } catch {
      on = false;
    }
    setWays(start);
    waysRef.current = start;
    walkSlugRef.current = on ? slug : '';
    setFirstHint('');
    if (!on) {
      setFirst('off');
      return;
    }
    diagEvent(
      'voice',
      `first-turn: card up (${WAYS.filter((k) => start[k] === 'todo').join(' ')})`
    );
    // the card's lines are in memory before they are needed (no dead air)
    warmLines(['heard', 'not_heard', 'in', 'mic_denied'], lang);
    // the room warms while they read the card (v0.7 repro: a fast walker held
    // the mic <1s after MAIN opened — the agent was still joining and the
    // turn was captured into an empty room, "nothing transcribed")
    void ensureVoice().catch(() => {});
    enterWay(nextWay(start));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // the walk survives leaving the page: its progress is kept until it ends
  // (ref reads: on a slug change this runs before the stale card state goes)
  useEffect(() => {
    if (!slug || first === 'off' || walkSlugRef.current !== slug) return;
    try {
      if (first === 'in') localStorage.removeItem(TEACH_KEY);
      else localStorage.setItem(TEACH_KEY, JSON.stringify({ slug, ways: waysRef.current }));
    } catch {
      /* private mode: a reload starts the walk over */
    }
  }, [slug, first, ways]);

  // voice learned unavailable while the walk is up: its voice ways go at once
  // (struck through on the card) — on a voice way now, the walk moves on
  useEffect(() => {
    if (!voiceNa || first === 'off' || first === 'in') return;
    const w = waysRef.current;
    if (w.hold === 'todo' || w.free === 'todo') {
      const n = withoutVoice(w);
      setWays(n);
      waysRef.current = n;
      diagEvent('voice', 'first-turn: voice unavailable here — the voice ways skipped');
    }
    if (way !== 'type' && (first === 'practice' || first === 'mic' || first === 'denied'))
      enterWay(nextWay(waysRef.current));
  }, [voiceNa, first, way]);

  // type and hold need the composer: a hands-free carried over from an
  // earlier visit (oz-mode, restored once the room is up) goes back to the
  // keyboard for them — the walk reaches hands-free by its own tap
  useEffect(() => {
    if ((first === 'practice' || first === 'mic') && way !== 'free' && mode === 'free') {
      diagEvent('voice', `first-turn: way ${way} needs the keyboard — hands-free off`);
      toggleHandsFree();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, way, mode]);

  /** put one way on the card (null = all three walked → "you are in"). The
   *  voice ways ask for the mic by their own step — never mid-hold, where the
   *  prompt steals the finger and the turn is lost */
  function enterWay(w: Way | null) {
    setFirstHint('');
    if (w && w !== 'type' && voiceOff()) {
      const n = withoutVoice(waysRef.current);
      setWays(n);
      waysRef.current = n;
      diagEvent('voice', `first-turn: voice unavailable here — way ${w} skipped`);
      w = nextWay(n);
    }
    if (!w) {
      try {
        // walked (or skipped) to the end: this device is through the door
        if (!localStorage.getItem(FIRST_TURN_KEY))
          localStorage.setItem(FIRST_TURN_KEY, String(Date.now()));
      } catch {
        /* private mode */
      }
      diagEvent('voice', 'first-turn: walk-through done');
      setFirst('in');
      return;
    }
    setWay(w);
    wayRef.current = w;
    setFirst('practice');
    diagEvent('voice', `first-turn: way ${w}`);
    if (w === 'type') return;
    navigator.permissions
      ?.query({ name: 'microphone' as PermissionName })
      .then((p) => {
        if (wayRef.current !== w) return;
        if (p.state === 'prompt') setFirst((f) => (f === 'practice' ? 'mic' : f));
        if (p.state === 'denied') setFirst((f) => (f === 'practice' ? 'denied' : f));
      })
      .catch(() => {});
  }

  /** skip: this way stays unwalked, the next one comes up */
  function skipWay() {
    unlockLines();
    const w: Ways = { ...waysRef.current, [way]: 'skip' };
    setWays(w);
    waysRef.current = w;
    diagEvent('voice', `first-turn: way ${way} skipped`);
    enterWay(nextWay(w));
  }

  /** ✕: the walk ends here, wherever it is (it can be walked again) */
  function closeWalk() {
    stopLine();
    try {
      if (!localStorage.getItem(FIRST_TURN_KEY))
        localStorage.setItem(FIRST_TURN_KEY, String(Date.now()));
      localStorage.removeItem(TEACH_KEY);
    } catch {
      /* private mode */
    }
    diagEvent('voice', `first-turn: walk-through closed at ${way}`);
    walkSlugRef.current = '';
    setFirst('off');
  }

  async function allowMic() {
    unlockLines(); // this tap is the gesture the later lines need
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      st.getTracks().forEach((t) => t.stop());
      diagEvent('voice', 'first-turn: mic granted');
      setFirst('practice');
      void ensureVoice().catch(() => {}); // the room warms while they read
    } catch (e) {
      diagEvent('voice', `first-turn: mic denied — ${e instanceof Error ? e.name : e}`);
      setFirst('denied');
      void say('mic_denied', firstLang);
    }
  }

  /** the newest user turn on screen (server time) — "newer than this" is
   *  how the walk knows a turn landed */
  function lastUserTime(): number {
    return [...msgs].reverse().find((m) => m.role === 'user' && !isOnboardPrompt(m.text))?.time || 0;
  }
  // a held turn can land BEFORE its release: the agent also commits on a
  // spoken "over" mid-hold (keyword turn-taking is armed in every room), and
  // the release then commits nothing — so a hold counts from its press
  const holdBeforeRef = useRef(0);

  // L16 (owner rule 11-20): a turn you speak is answered aloud, a turn you type in writing.
  // Hands-free speaks its own replies (the free cycle). A HELD turn in text mode is spoken
  // here, once: the completed reply to the spoken user message that landed after the press
  // (lib/held-reply.ts: the brain marks it `voice`; a typed message never is, so it is never
  // spoken for a hold that caught nothing). The written reply stays on screen as always.
  // A list: two holds in a row each get their own answer.
  const heldRef = useRef<Held[]>([]);
  const heldPressRef = useRef({ before: 0, at: 0 });
  const [heldTick, setHeldTick] = useState(0); // a hold was armed: look now, not at the next poll
  useEffect(() => {
    heldRef.current = []; // another session: its holds are its own
  }, [slug]);
  useEffect(() => {
    const list = heldRef.current;
    if (!list.length) return;
    const now = Date.now();
    const keep: Held[] = [];
    let say: Msg | undefined;
    for (const h of list) {
      const others = list.filter((x) => x !== h && x.user).map((x) => x.user as string);
      const r = heldReply(msgs, h, others);
      if (r.user) h.user = r.user;
      if (r.over) continue; // stopped or failed: what is left of it is not said
      if (!r.reply) {
        // still coming — but a hold that caught nothing (no turn 45 s after the release) is over,
        // so no later spoken turn is ever taken for it
        if (h.user ? now - h.at < 30 * 60_000 : now - h.at < 45_000) keep.push(h);
        continue;
      }
      if (modeRef.current === 'free') continue; // hands-free came on: its cycle says it
      if (r.reply.time > lastHeard(slug)) say = r.reply;
    }
    heldRef.current = keep;
    if (!say) return;
    diagEvent('voice', 'held turn: its reply is spoken');
    markHeard(slug, say.time);
    try {
      startSpeech(say.text, slug);
    } catch {
      /* the deck could not start: the reply is on screen */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, slug, mode, heldTick]);

  /** pttUp, a typed send, or a hands-free commit ("over" / the bars): the
   *  turn is going out, from here a message must land. A typed turn may start
   *  before the mic was ever asked for — or after it was refused: typing never
   *  needs it */
  function firstSent(kind: Way) {
    const from: FirstTurn[] =
      kind === 'type'
        ? ['practice', 'mic', 'denied']
        : kind === 'free'
          ? ['practice', 'mic']
          : ['practice', 'sent'];
    if (!from.includes(first)) return;
    const before = kind === 'hold' ? holdBeforeRef.current : lastUserTime();
    firstRef.current = {
      ...firstRef.current,
      sentAt: Date.now(),
      before,
      typed: kind === 'type',
      kind,
    };
    diagEvent('voice', `first-turn: ${kind === 'type' ? 'typed' : 'voice'} turn sent (${kind})`);
    setFirstHint('');
    setFirst('sent');
  }
  // the hands-free commit arrives in an RPC handler bound at connect time —
  // it calls the CURRENT card through this ref
  const firstFreeRef = useRef(() => {});
  firstFreeRef.current = () => {
    // hands-free only: the agent also reports an "over" said INSIDE a held
    // turn (push-to-talk) — that turn is the hold, not this way
    if (modeRef.current === 'free' && first !== 'off' && first !== 'in') firstSent('free');
  };

  // the hands-free way, once in hands-free, says what to do there — a mic
  // granted by the tap itself (no separate ask) moves the card on too
  useEffect(() => {
    if (first === 'mic' && way === 'free' && mode === 'free') setFirst('practice');
  }, [first, way, mode]);

  /** the card's "type it": the composer takes the turn (keyboard up) */
  function firstType() {
    unlockLines(); // a tap: the card's later lines may play
    diagEvent('voice', 'first-turn: type chosen');
    inputRef.current?.focus();
  }

  // sent → heard: a user message newer than the last one before the release
  // (server times only — the phone's clock never decides; a typed turn's
  // optimistic echo carries the phone's clock, so it never counts as landed)
  useEffect(() => {
    if (first !== 'sent') return;
    const f = firstRef.current;
    const u = [...msgs]
      .reverse()
      .find(
        (m) =>
          m.role === 'user' &&
          m.time > f.before &&
          !m.queued &&
          !echoesRef.current.includes(m) &&
          !isOnboardPrompt(m.text)
      );
    if (u) {
      f.heard = u.text;
      f.heardTime = u.time;
      f.heardAt = Date.now();
      diagEvent(
        'voice',
        f.typed
          ? `first-turn: typed turn landed ${Date.now() - f.sentAt}ms after send`
          : `first-turn: transcript ${Date.now() - f.sentAt}ms after release — STT alive`
      );
      try {
        localStorage.setItem(FIRST_TURN_KEY, String(Date.now()));
      } catch {
        /* private mode: the card comes back next time, harmless */
      }
      const w: Ways = { ...waysRef.current, [f.kind]: 'done' };
      setWays(w);
      waysRef.current = w;
      setFirst('heard');
      // "heard." is the STT's proof — typed words were never listened for
      if (!f.typed && getSpeech().phase === 'idle') void say('heard', firstLang);
      return;
    }
    const t = setTimeout(
      () => {
        if (f.kind !== 'hold') {
          // the send itself failed or stalled (typed), or "over" committed
          // nothing that landed (hands-free): the error line says why
          diagEvent(
            'voice-fail',
            `first-turn: ${f.kind} turn not in the transcript 15s after send`
          );
          setFirstHint(f.kind === 'free' ? FT[firstLang].lostFree : FT[firstLang].lost);
          setFirst('practice');
          return;
        }
        diagEvent('voice-fail', 'first-turn: nothing transcribed 15s after release');
        setFirstHint(line('not_heard', firstLang));
        setFirst('practice');
        void say('not_heard', firstLang);
      },
      Math.max(0, f.sentAt + 15_000 - Date.now())
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, msgs]);

  // heard → the next way: the brain's reply to it (you talked, it talks back).
  // The reply is found by ORDER — the first completed assistant message after
  // the heard one: yggdrasil stamps a prompt and its reply in the same or the
  // next millisecond, so a time comparison can miss it (10-19 referee run)
  useEffect(() => {
    if (first !== 'heard') return;
    const f = firstRef.current;
    const ui = msgs.findIndex(
      (m) => m.role === 'user' && m.time === f.heardTime && m.text === f.heard
    );
    const a =
      ui < 0
        ? undefined
        : [...msgs.slice(ui + 1)].reverse().find((m) => m.role === 'assistant' && m.text.trim());
    if (a && a.done !== false && !busy) {
      diagEvent(
        'voice',
        `first-turn: reply ${Date.now() - f.sentAt}ms after ${f.typed ? 'send' : 'release'}`
      );
      // a held turn: it talks back here. Typed: it writes back (the deck can
      // still speak it). Hands-free speaks its own replies (the free cycle)
      if (f.kind === 'hold' && modeRef.current !== 'free') {
        // (the held-reply path above may already have said it: once is enough)
        if (a.time > lastHeard(slug)) {
          markHeard(slug, a.time);
          startSpeech(a.text, slug);
        }
      } else if (f.kind === 'type') {
        markHeard(slug, a.time);
      }
      enterWay(nextWay(waysRef.current));
      return;
    }
    // a slow or failed brain: the turn is proven anyway, the error channel
    // says why. Anchored to the heard moment — every poll re-runs this effect
    const t = setTimeout(
      () => enterWay(nextWay(waysRef.current)),
      Math.max(0, f.heardAt + 45_000 - Date.now())
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, msgs, busy]);

  // in: said once the reply has been spoken (or could not be)
  useEffect(() => {
    if (first !== 'in' || firstRef.current.saidIn || speech.phase !== 'idle') return;
    const t = setTimeout(() => {
      firstRef.current.saidIn = true;
      void say('in', firstLang);
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, speech.phase]);

  useEffect(() => {
    if (!holding) return;
    setPttSecs(0);
    const secs = setInterval(() => setPttSecs((s) => s + 1), 1_000);
    return () => clearInterval(secs);
  }, [holding]);

  // hands-free live timer: how long the always-on mic has been armed
  const [freeSecs, setFreeSecs] = useState(0);
  useEffect(() => {
    if (mode !== 'free') return;
    setFreeSecs(0);
    const secs = setInterval(() => setFreeSecs((s) => s + 1), 1_000);
    return () => clearInterval(secs);
  }, [mode]);
  // the newest message when hands-free began: the line under the figure shows only what came after it
  const [freeFrom, setFreeFrom] = useState(Infinity);
  const loaded = msgs.length > 0;
  useLayoutEffect(() => {
    if (mode !== 'free') setFreeFrom(Infinity);
    else if (loaded) setFreeFrom((t) => (t === Infinity ? (msgsRef.current.at(-1)?.time ?? 0) : t));
  }, [mode, loaded]);

  async function loadOlder() {
    if (loadingOlder || !slug || total <= msgs.length) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight || 0;
    const next = limit + 120;
    setLimit(next);
    await loadMsgs({ follow: true, limit: next });
    // keep the viewport anchored to the same content after prepending
    requestAnimationFrame(() => {
      const s = scrollRef.current;
      if (s) s.scrollTop = s.scrollHeight - prevHeight;
    });
    setLoadingOlder(false);
  }

  async function abortGeneration() {
    diagEvent(
      'busy',
      `abort ${slug} after ${Math.max(0, Math.round((Date.now() - busyStartRef.current) / 1000))}s (stop btn)`
    );
    heldRef.current = []; // stopped by hand: what is left of the reply is not said aloud
    try {
      await fetch(`/api/session/${slug}/abort`, { method: 'POST', headers: pinHeaders() });
    } catch {
      /* best effort */
    } finally {
      setBusy(false);
      runStreakRef.current = 0;
      await loadMsgs({ follow: true });
    }
  }

  /** The ONE stop (req 09-30 live pass): the deck's red ■ kills the speech
   *  AND a working run behind it — audio ends, deck closes, the free cycle
   *  hands the mic back, and the user can talk or leave hands-free. */
  function stopSpeechAndWork() {
    stopSpeech();
    dropBacklog();
    if (busyRef.current) void abortGeneration();
    openSentMicRef.current(); // "classic": stopped = over, the mic is back
  }

  /** A stop (said or tapped) ends the reply playing — the replies still waiting are NOT dropped:
   *  they move to the "catch up" list and one line says how many (12-09; a stop used to mark them
   *  heard without a word — a reply was lost that way). */
  function dropBacklog() {
    const slugNow = slugNowRef.current;
    // the stopped reply (and what is older) is heard; the replies still waiting are not marked —
    // they go to the "catch up" list and the arrival path names their count once
    markHeard(slugNow, Math.max(freeSpokeMsgRef.current || 0, lastHeard(slugNow)));
    const waiting = msgsRef.current.filter(
      (m) => !isSwitchLine(m) && m.role === 'assistant' && m.done !== false && !!m.text.trim() && m.time > lastHeard(slugNow)
    );
    catchupRef.current = [];
    noticeDueRef.current = 0;
    sayRef.current = null;
    if (waiting.length) {
      noteSkipped(waiting); // keeps them (deduped), counts them, and moves the played mark past them
      setBacklogTick((t) => t + 1);
    }
  }

  /** a capped backlog's older replies: kept (deduped) for "catch up", named once the 5 are said */
  function noteSkipped(skipped: Msg[]) {
    if (!skipped.length) return;
    const have = new Set(skippedRef.current.map((m) => m.time));
    skippedRef.current = [...skippedRef.current, ...skipped.filter((m) => !have.has(m.time))];
    noticeDueRef.current = skippedRef.current.length;
    openPlayedRef.current = Math.max(openPlayedRef.current, skipped[skipped.length - 1].time);
    diagEvent('voice', `backlog capped: ${skippedRef.current.length} older replies wait for "catch up"`);
  }

  /** the deck's voice commands (the agent recognizes them), plus the page's own: "stop" also ends
   *  the backlog; "catch up" reads the skipped replies, oldest first */
  function voiceCommand(cmd: string): boolean {
    if (cmd === 'catchup') {
      catchupRef.current = [...catchupRef.current, ...skippedRef.current];
      skippedRef.current = [];
      noticeDueRef.current = 0;
      diagEvent('voice', `catch up: ${catchupRef.current.length} older replies`);
      setBacklogTick((t) => t + 1);
      return true;
    }
    if (cmd === 'stop') dropBacklog();
    return applyVoiceCommand(cmd);
  }

  // ── switch roots by voice (lib/root-switch.ts; spec root-switch-spec.md rev 4, S1–S6) ──────
  // registered once per room: the RPC calls the current render's handler
  const switchRef = useRef<(c: SwitchCmd, at: number) => void>(() => {});
  switchRef.current = (c, at) => void onSwitch(c, at);
  // the last hold/tap this page committed, and the last switch command it got
  const commitRef = useRef<{ at: number; total: number; held: boolean } | null>(null);
  const switchSeenRef = useRef(0);

  /** B1: a held (or tapped) turn the agent turned into a switch answered commit_turn "ok" — no turn
   *  lands and no reply comes: its "working…", its held-reply mark and the processing wait go */
  function undoSwitchCommit() {
    const c = commitRef.current;
    commitRef.current = null;
    if (!c || Date.now() - c.at > 20_000 || totalRef.current > c.total) return;
    diagEvent('voice', 'the committed turn was a switch — no turn, no reply to wait for');
    if (c.held) heldRef.current = heldRef.current.slice(0, -1);
    if (!liveRef.current && !brainBusyRef.current) setBusy(false);
    if (freeCycleRef.current === 'processing') freeMicGiveBack();
  }

  /** C1: what the agent heard ("switch to tour"). Already there, or the root is off: a fixed
   *  notice, no jump, hands-free goes on here. Else the reply being spoken ends, the root's line is
   *  asked at once (C3) and the page moves to that root's MAIN — client-side, never a reload: the
   *  mic stays allowed and the sound unlocked; the new page says the line (the effect below). */
  async function onSwitch(c: SwitchCmd, at: number) {
    if (unmountedRef.current) return;
    switchSeenRef.current = at;
    undoSwitchCommit();
    if (c.cmd === 'switch_dropped') {
      // S5b: what was said on that root never got there. Home asks; a "yes" takes you back (C2)
      const d = droppedSwitch(c, await rootsTree(60_000), homeRoot);
      diagEvent('voice', `switch dropped: ${c.root} stopped answering — back to ${d.yes.root}?`);
      showNote(d.note, 10_000);
      // the refused turn left the cycle waiting for a reply that never comes: the mic comes back
      if (freeCycleRef.current === 'processing') freeMicGiveBack();
      sayAndArm(d.say, d.yes);
      return;
    }
    showNote(heardNote(c.heard, c.root)); // S1c: what was heard, where it leads — at once
    const here = { slug: slugNowRef.current, pin: pinRef.current, root: sessionRootRef.current };
    // the warm copy of home's root list decides at once (the line's 1.5 s run from the command);
    // a copy that says "off" while the agent's own fresh list says reachable is asked again
    let d = decideSwitch(c, await rootsTree(60_000), here, homeRoot);
    if (d.kind === 'unreachable' && c.reachable)
      d = decideSwitch(c, await rootsTree(0), here, homeRoot);
    if (unmountedRef.current) return;
    if (d.kind !== 'jump') {
      diagEvent(
        'voice',
        `switch to ${d.root}: ${d.kind === 'already' ? 'already there' : 'not answering — no jump'}`
      );
      showNote(d.note);
      sayAndArm(d.say, null);
      return;
    }
    let t = d.target;
    if (!t.id && t.adopt) {
      // a root whose MAIN home never stood in for yet (the roots page's adoptIfNeeded)
      const proxy = await adoptMain(t.root, t.adopt);
      if (unmountedRef.current) return;
      if (!proxy) {
        diagEvent('voice', `switch to ${t.root}: no MAIN to land on — no jump`);
        showNote(noteOf('unreachable', t.root));
        sayAndArm(notice('unreachable', c.lang, t.root, d.from), null);
        return;
      }
      t = { ...t, id: proxy, href: `/session/${t.slug}?id=${encodeURIComponent(proxy)}` };
    }
    if (getSpeech().phase !== 'idle') stopSpeech(); // the reply being spoken ends here
    // the line is asked before the page moves; a dead root (C3's word) sends the owner back here
    startSwitch(t, c, d.from, at, {
      back: {
        path: window.location.pathname + window.location.search,
        slug: slugNowRef.current,
        pin: pinRef.current,
      },
    });
    diagEvent('voice', `switch to ${t.root}: ${t.href} (${Date.now() - at} ms after the command)`);
    router.push(t.href);
  }

  /** a fixed notice, said by the phone at once (the deck, like a reply); then, hands-free, one bare
   *  yes/no may answer it without "over" (C2) */
  function sayAndArm(text: string, yes: Record<string, unknown> | null) {
    startSpeech(text, slugNowRef.current);
    if (yes) void afterSpeech(getSpeech, subscribeSpeech).then(() => expectYes(yes));
  }

  /** C2 (phone → agent): the next whole utterance that is a bare yes/no acts, for ttl_ms */
  async function expectYes(payload: Record<string, unknown>) {
    // a page a switch just opened restores hands-free once its room is up: wait for it a little
    for (let i = 0; i < 25 && modeRef.current !== 'free' && !unmountedRef.current; i++) {
      let want = false;
      try {
        want = localStorage.getItem('oz-mode') === 'free';
      } catch {
        /* private mode */
      }
      if (!want) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    const room = roomRef.current;
    if (!room || modeRef.current !== 'free' || unmountedRef.current) return;
    const agent = await agentInRoom(room, 4_000);
    if (!agent || roomRef.current !== room || unmountedRef.current) return;
    diagEvent('voice', `expect_yes ${JSON.stringify(payload)}`);
    await room.localParticipant
      .performRpc({
        destinationIdentity: agent.identity,
        method: 'expect_yes',
        payload: JSON.stringify(payload),
        responseTimeout: 4_000,
      })
      .catch((e) => diagEvent('voice', `expect_yes: ${e instanceof Error ? e.message : e}`));
  }

  // a switch landed on this page: say its line once (C3's, else the phone's fallback at 1.5 s);
  // the replies that waited here are counted, not read — "catch up" reads them (plan steps 5–7)
  const switchHereRef = useRef<SwitchPending | null>(null);
  const [switchSaid, setSwitchSaid] = useState<SwitchLine | null>(null);
  const deadLeftRef = useRef(false);
  /** C3 says the root is dead: no line here — back to the page the owner came from */
  function leaveDeadRoot(p: SwitchPending) {
    if (deadLeftRef.current || unmountedRef.current) return;
    deadLeftRef.current = true;
    switchHereRef.current = null;
    clearPending(p);
    if (getSpeech().phase !== 'idle') stopSpeech(); // a fallback already going is no truth
    const back = goBackNotice(p, notice('unreachable', p.lang, p.root, p.from));
    diagEvent(
      'voice',
      `switch to ${p.root}: the root did not answer (C3) — back to ${back.path || 'main'}`
    );
    if (back.path) router.back(); // the jump was a push: back is where the owner was
    else router.replace(`/session/${MAIN_SLUG}`);
  }
  // back here from a dead root: this page says the notice AT ONCE (the room comes up after it and
  // hears what is being said, deck_state). Nothing jumped, as far as the owner goes — "you're still
  // on omarchy": what was there is not read out as on a fresh open (settled on the first poll)
  useEffect(() => {
    const bn = backNoticeRef.current;
    if (!bn) return;
    backNoticeRef.current = null;
    settleOnPollRef.current = { heardBefore: null };
    showNote(bn.note);
    sayAndArm(bn.text, null);
    diagEvent('voice', `back from a dead root: notice said ${Date.now() - bn.at} ms after the verdict`);
    setSwitchKick((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchKick, slug]);
  useEffect(() => {
    if (!slug) return;
    const bn = takeBackNotice({
      slug,
      pin: pinRef.current,
      path: window.location.pathname + window.location.search,
    });
    if (bn) {
      backNoticeRef.current = bn;
      showNote(bn.note);
      setSwitchKick((k) => k + 1);
    }
    const p = pendingFor(slug, pinRef.current);
    switchHereRef.current = p;
    setSwitchSaid(null);
    if (!p) return;
    diagEvent(
      'voice',
      `arrived by a switch to ${p.root} (${Date.now() - p.at} ms after the command)`
    );
    let live = true;
    void p.line.then((l) => {
      if (live) setSwitchSaid(l);
    });
    // C3's message, even when it came late: never auto-spoken, marked heard once it shows. A dead
    // root (C3: 502/503 without root_status — home's reachable flag lags ~30 s), in time or late:
    // the owner goes back to where they were, and that page says "‹Root› isn't answering"
    void p.answer.then((a) => {
      if (a?.dead) {
        if (live) leaveDeadRoot(p);
        return;
      }
      if (!a?.id) return;
      switchIdsRef.current.add(a.id);
      if (live) setSwitchKick((k) => k + 1);
    });
    return () => {
      live = false;
    };
  }, [slug]);
  useEffect(() => {
    if (!slug || !switchIdsRef.current.size) return;
    const heard = lastHeard(slug);
    for (const m of msgs) {
      if (!m.id || !switchIdsRef.current.has(m.id) || m.time <= heard) continue;
      // the watermark goes by creation time: marking the line must never swallow a reply that
      // started before it and is not said yet (a run going when the switch landed — its answer is
      // said when it ends, S2a); the line is marked once that one is
      const unsaid = msgs.some(
        (x) =>
          x.role === 'assistant' &&
          !isSwitchLine(x) &&
          x.time < m.time &&
          x.time > heard &&
          !!x.text.trim()
      );
      if (!unsaid) markHeard(slug, m.time);
    }
  }, [msgs, slug, switchKick]);
  useEffect(() => {
    const p = switchHereRef.current;
    if (!p || !switchSaid) return;
    if (switchSaid.dead) return; // the root is dead: leaveDeadRoot takes the owner back
    // said the moment it is decided — never behind the voice room or the transcript poll (that
    // poll goes through home to the root: B4 step 11, a hung root held it 20 s). The room hears
    // what is being said once it is up (deck_state, re-told on voice ready and on an agent joining)
    switchHereRef.current = null;
    clearPending(p);
    settleOnPollRef.current = { heardBefore: p.heardBefore };
    diagEvent(
      'voice',
      `switch line (${switchSaid.from}${switchSaid.fallback ? ', fallback' : ''}, ${Date.now() - p.at} ms after the command)`
    );
    if (getSpeech().phase !== 'idle') stopSpeech();
    startSpeech(switchSaid.text, slug, { root: p.rootId }); // the page may not know its root yet
    // after the line a bare "yes"/"no" goes to this MAIN, which asked (C2 then:"send")
    void afterSpeech(getSpeech, subscribeSpeech).then(() => expectYes({ ...YES_SEND }));
    setSwitchKick((k) => k + 1);
  }, [switchSaid, switchKick, slug]);
  // the first REAL poll after a switch's line (or a dead root's notice): the replies that waited
  // are counted for "catch up", never read; the on-open auto-play finds them opened
  useEffect(() => {
    const c = settleOnPollRef.current;
    if (!c || !lastGoodPollRef.current || !slug) return;
    settleOnPollRef.current = null;
    const all = msgsRef.current.filter((m) => !isSwitchLine(m));
    const newest = newestReplyTime(all);
    if (c.heardBefore !== null) {
      const waiting = planBacklog(all, c.heardBefore, Number.MAX_SAFE_INTEGER).say;
      skippedRef.current = waiting; // "catch up" reads them, oldest first
      noticeDueRef.current = 0; // the line itself says how many wait
      markHeard(slug, newest);
      diagEvent('voice', `switch settled: ${waiting.length} replies wait for "catch up"`);
    }
    openPlayedRef.current = Math.max(openPlayedRef.current, newest);
    setBacklogTick((t) => t + 1); // the arrival path looks again: a run going here still speaks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, switchKick, slug]);
  // home's root list, warm while hands-free listens: a switch decides without waiting for it
  useEffect(() => {
    if (mode === 'free' && voiceState === 'ready') void rootsTree(60_000);
  }, [mode, voiceState]);

  /** The chips change: the list, the view, and what the draft keeps (only REFs: a chip still
   *  uploading is written when its REF lands) */
  function putChips(next: Attach[]) {
    attachmentsRef.current = next;
    setAttachments(next);
    try {
      saveDraftFiles(localStorage, chipsSlugRef.current, next);
    } catch {
      /* private mode */
    }
  }

  /** Picked (or pasted) files: each goes to the brain at once, in pieces; the chip breathes
   *  until the brain has all of it. A file the brain refuses (over the limit) is dropped with
   *  the brain's own words. */
  async function addAttachments(files: FileList | File[] | null) {
    if (!files?.length) return;
    const all = Array.from(files);
    const room =
      FILES_PER_MESSAGE - attachmentsRef.current.length - pendingAttachRef.current.length;
    if (all.length > room) setError(`at most ${FILES_PER_MESSAGE} files in one message`);
    const take = all.slice(0, Math.max(0, room));
    pendingAttachRef.current = [...pendingAttachRef.current, ...take];
    const at = chipsSlugRef.current; // the session they were added in
    // one after the other: a paste made while the last one is still being resized must not
    // pass it, or the chips would no longer match the image markers in the draft
    const run = addChainRef.current.then(async () => {
      for (const f of take) {
        try {
          await addOne(f, at);
        } finally {
          pendingAttachRef.current = pendingAttachRef.current.filter((x) => x !== f);
        }
      }
    });
    addChainRef.current = run.catch(() => {});
    await run;
  }

  async function addOne(f: File, at: string) {
    let blob: Blob = f;
    let name = f.name || 'file';
    let mime = f.type || 'application/octet-stream';
    if (isImageMime(mime) && mime !== 'image/gif' && mime !== 'image/svg+xml') {
      const small = await downscaleImage(f);
      if (small) {
        blob = small;
        mime = 'image/jpeg';
        name = name.replace(/\.[^.]*$/, '') + '.jpg';
      }
    }
    if (chipsSlugRef.current !== at) return; // left that session while it was resized
    const key = ++attachKeyRef.current;
    const preview = isImageMime(mime) ? URL.createObjectURL(blob) : undefined;
    pendingAttachRef.current = pendingAttachRef.current.filter((x) => x !== f); // in the list now
    putChips([...attachmentsRef.current, { key, name, mime, preview, blob }]);
    startUpload(key);
  }

  /** A pasted picture goes the picked files' way, and leaves `📷 image N` in the draft where the
   *  caret was (owner 12-16), so the agent reads where each picture belongs. N = the picture's
   *  place among the message's images (the Nth image ref). No caret from the browser → the end. */
  function pasteFiles(el: HTMLTextAreaElement | null, pasted: File[]) {
    const room =
      FILES_PER_MESSAGE - attachmentsRef.current.length - pendingAttachRef.current.length;
    const images = pasted.slice(0, Math.max(0, room)).filter((f) => isImageMime(f.type)).length;
    if (images > 0) {
      // the images before this one: in the list, and still being resized
      const before =
        attachmentsRef.current.filter((a) => isImageMime(a.mime)).length +
        pendingAttachRef.current.filter((f) => isImageMime(f.type)).length;
      const caret = typeof el?.selectionStart === 'number' ? el.selectionStart : null;
      const r = insertMarkers(el ? el.value : input, caret, before + 1, images);
      liveEdit(r.text);
      try {
        if (slug) localStorage.setItem('oz-draft:' + slug, r.text);
      } catch {
        /* private mode */
      }
      requestAnimationFrame(() => {
        if (!el) return;
        el.setSelectionRange(r.caret, r.caret);
        autogrow(el);
      });
    }
    void addAttachments(pasted);
  }

  /** every way a picture reaches the composer ends in pasteFiles: long-press paste, the
   *  keyboard's clipboard chip (a `beforeinput` carrying files, or a paste whose files sit in
   *  `items`), a drop, and the paper-clip picker (caret = where the draft's caret last was). */
  function filesOf(dt: DataTransfer | null | undefined): File[] {
    if (!dt) return [];
    const out = Array.from(dt.files || []);
    for (const it of Array.from(dt.items || [])) {
      if (it.kind !== 'file') continue;
      const f = it.getAsFile();
      if (f && !out.some((x) => x.name === f.name && x.size === f.size && x.type === f.type)) {
        out.push(f);
      }
    }
    return out;
  }

  /** one chip's bytes to the brain (lib/file-upload: it waits out a channel that is down). A
   *  failure that a retry can mend keeps the chip — marked, its bytes kept — so one tap sends it
   *  again; the error box says why and offers "fix this" (owner 11-29: an attachment never
   *  vanishes). Only the brain's own refusal (over the limit) takes the chip away. */
  function startUpload(key: number) {
    const a = attachmentsRef.current.find((x) => x.key === key);
    if (!a?.blob || a.ref) return;
    const { blob, name, mime } = a;
    const mark = (patch: Partial<Attach>) => {
      putChips(attachmentsRef.current.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    };
    const stop = new AbortController();
    mark({ failed: false, have: 0, stop });
    void uploadFile(blob, name, mime, {
      signal: stop.signal,
      onProgress: (have) => mark({ have }),
    }).then((res) => {
      if (!attachmentsRef.current.some((x) => x.key === key)) return; // removed meanwhile
      if ('error' in res) {
        setErrorDetail({ text: input.trim(), lostFile: `${name} (${mime})` });
        setError(res.error);
        // the brain refused it in its own words (over the limit): sending it again cannot help —
        // the chip goes, the words stay. Anything else: the chip stays, one tap from a retry
        if (res.refused) dropAttachment(key);
        else mark({ failed: true });
        return;
      }
      mark({ ref: res.ref, blob: undefined, failed: false });
    });
  }

  function retryAttachment(key: number) {
    setError('');
    setErrorDetail(null);
    startUpload(key);
  }

  function dropAttachment(key: number) {
    const gone = attachmentsRef.current.find((a) => a.key === key);
    gone?.stop?.abort();
    if (gone?.preview) URL.revokeObjectURL(gone.preview);
    if (gone && isImageMime(gone.mime)) {
      // its marker goes from the draft, the ones after it move down
      const n =
        attachmentsRef.current.filter((a) => isImageMime(a.mime)).findIndex((a) => a.key === key) +
        1;
      setInput((prev) => {
        const next = removeMarker(prev, n);
        try {
          if (slug && next !== prev) localStorage.setItem('oz-draft:' + slug, next);
        } catch {
          /* private mode */
        }
        return next;
      });
    }
    putChips(attachmentsRef.current.filter((a) => a.key !== key));
  }

  function sendText() {
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    // every file must be with the brain before the message goes (its REF rides the message)
    if (attachmentsRef.current.some((a) => !a.ref)) return;
    // idempotency (owner 11-11 "turn committed twice"): Enter + button tap or a
    // double tap fire in one tick, before setInput('') re-renders the closure
    const sig = text + '|' + attachments.map((a) => a.ref?.hash).join(',');
    if (lastSendRef.current.sig === sig && Date.now() - lastSendRef.current.at < 1500) return;
    lastSendRef.current = { sig, at: Date.now() };
    setInput('');
    // sent → composer history position back to live, parked draft dropped
    histPosRef.current = null;
    setHistPos(null);
    draftRef.current = '';
    try {
      localStorage.removeItem('oz-draft:' + slug);
    } catch {
      /* private mode */
    }
    if (inputRef.current) inputRef.current.style.height = 'auto';
    const sent = attachmentsRef.current;
    putChips([]);
    stickRef.current = true;
    if (first !== 'off') firstSent('type'); // the walk-through's typed turn
    void sendTextAsync(text, sent);
  }

  async function sendTextAsync(text: string, sent: Attach[]) {
    const at = slug; // the session these files go to (a failed send gives them back to it)
    const refs = sent.map((a) => a.ref!);
    const { images, files } = refViews(refs);
    markAsked(slug);
    void ensureNotifyPermission();
    // sending while busy = queue behind the current run (opencode serializes
    // per session) — stopping is a separate, explicit action.
    // ALWAYS through the REST proxy — never via the room: the room carries
    // the text only to a voice agent, and when the agent job has ended
    // (human-left grace after any navigation, session close) sendText()
    // publishes into an empty room — no error, no transcript entry, nothing:
    // the message is gone while "working…" runs forever (live 09-30
    // hf-improve: two sends, total=56 frozen, list never showed working).
    // The agent's audio output is off anyway — the REST path lands the same
    // reply in the transcript AND arms the proxy run tracker (list dot,
    // live flag, wedge guard, busy clear).
    const willQueue = busyRef.current; // server will hold it in the proxy queue
    const echo: Msg = { role: 'user', text: text || ATTACH_ONLY, images, files, time: 0 };
    const before = msgsRef.current.filter((x) => echoLanded(echo, x)).length;
    setBusy(true);
    armRunWatch();
    try {
      // the channel can be down (11-29 10:01: "503 pin-reconnecting", "Failed to fetch"): the
      // send waits it out and goes again when it is back (lib/wire.ts) — under ONE key, so a
      // try whose answer was lost is not a second turn (the app and the brain take a key once).
      // A hung try still ends at 30 s and is tried again; the send gives up after 10 minutes.
      const r = await patientFetch(
        `/api/session/${slug}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...pinHeaders() },
          body: JSON.stringify({ text, refs, async: true, key: newKey() }),
        },
        { untilMs: 10 * 60_000, tryMs: 30_000 }
      );
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setErrorDetail({ text, refs: refs });
        setError(d.code === 'session_gone' ? GONE : d.error || `send failed (${r.status})`);
        setInput((prev) => (prev.trim() ? prev : text)); // draft back, no clobber
        restoreAttachments(sent, at);
        setBusy(false);
      } else {
        for (const a of sent) if (a.preview) URL.revokeObjectURL(a.preview);
        if (!willQueue) addEcho(text, images, before, files); // queued sends come back via the poll
      }
      await loadMsgs({ follow: true });
    } catch {
      setErrorDetail({ text, refs: refs });
      setError('send failed');
      setInput((prev) => (prev.trim() ? prev : text)); // draft back, no clobber
      restoreAttachments(sent, at);
      setBusy(false);
    }
  }

  /** a send that failed: its files back in the composer (they are with the brain already) */
  function restoreAttachments(sent: Attach[], at: string) {
    if (!sent.length) return;
    if (chipsSlugRef.current !== at) {
      // left the session meanwhile: its draft keeps them, they come back when it opens again
      try {
        if (!loadDraftFiles(localStorage, at).length) saveDraftFiles(localStorage, at, sent);
      } catch {
        /* private mode */
      }
      return;
    }
    if (attachmentsRef.current.length) return;
    putChips(sent);
  }

  /** The voice toggle (req 09-30): a TAP on the composer mic. Enters
   *  hands-free; tapping again leaves it — and anything buffered mid-speech
   *  is discarded FIRST, so an exit never sends a half-said message. */
  function toggleHandsFree() {
    // the docks swap under the finger: what lands there ignores the rest of this gesture (freeGhostGuardRef)
    freeGhostGuardRef.current = Date.now() + 400;
    if (modeRef.current === 'free') {
      pttDiscardRpc(); // clear_user_turn agent-side: the buffer dies here
      void switchMode('text');
    } else {
      void switchMode('free');
    }
  }

  /** pointerup with the PTT path never armed (press released inside 250ms):
   *  pure tap — toggle hands-free. No mic was touched, nothing to discard. */
  function micTap() {
    clearHoldArm();
    // mic taps fire no click (pointerdown preventDefault) — invisible in the
    // tap diag. Log the gesture so a 'the tap did nothing' report is readable
    // in the log (2026-10-02 hands-free hunt)
    diagEvent('voice', 'mic tap — toggle hands-free');
    toggleHandsFree();
  }

  /** a press that was a TAP — released before the arm, or armed and let go
   *  under 400ms (see pttUp): the hands-free toggle. During the walk's type
   *  and hold ways a tap is not a turn, and hands-free ("over") is the next
   *  way — say what happened instead of switching modes. The hands-free way
   *  is walked BY this tap. */
  function pressTap() {
    if (voiceOff()) {
      // a tap is the hands-free toggle — which needs the voice line
      clearHoldArm();
      voiceNaTap('tap');
      return;
    }
    if ((first === 'practice' || first === 'sent' || first === 'mic') && way !== 'free') {
      clearHoldArm();
      setFirstHint(FT[firstLang].released);
      diagEvent('ptt', 'first-turn: tap — released, nothing sent');
      // a fresh page whose voice connect has not answered yet: on a computer without voice,
      // "hold the mic" is the wrong advice — the true line, with its way out, replaces it
      if (!voiceNa)
        void voiceProbe().then((ok) => {
          if (ok || unmountedRef.current) return;
          setFirstHint((h) => (h === FT[firstLang].released ? '' : h));
          voiceNaTap('tap');
        });
      return;
    }
    micTap();
  }

  /** Tap the live equalizer to commit the turn — the tap equivalent of
   *  saying "over" (both stay: keyword OR tap, req 09-30). Reuses pttUp's
   *  free-mode commit path minus the hold-specific state. */
  async function commitFreeTurn(words: boolean) {
    const room = roomRef.current;
    if (!room || modeRef.current !== 'free') return;
    const classic = convRef.current === 'classic'; // `words` is then known (tapBars)
    // mid-cycle the agent owns the turn — unless the owner has gone on talking (duplex 12-17: the mic
    // stayed open, their words are an open turn the bars may send)
    if (!words && freeCycleRef.current !== 'listening' && !turnOpenRef.current) return;
    // muted with nothing kept: there is nothing to send, and no run to wait for
    if (!words && micOffRef.current && !turnOpenRef.current && !(await askTurnOpen())) return;
    const send = ++sendSeqRef.current;
    let shut: ReturnType<typeof setTimeout> | undefined;
    if (classic) setSendingMic(true);
    // the send came to nothing: the mic they were told is off comes back
    const notSent = () => {
      clearTimeout(shut);
      if (send !== sendSeqRef.current) return;
      setSendingMic(false);
      openSentMicRef.current();
    };
    committingRef.current++;
    stickRef.current = true;
    setBusy(true); // cleared when the run state settles (see poller)
    armRunWatch();
    commitRef.current = { at: Date.now(), total: totalRef.current, held: false };
    const tapAt = Date.now();
    try {
      let agent = await agentInRoom(room, 4_000);
      if (!agent) {
        // dispatch may have died with the first agent job (network-flap
        // self-reconnect) — re-arm into this room before blaming lk-agent
        agent = await rearmAgent(room, 10_000);
      }
      if (!agent) {
        diagEvent('voice-fail', 'tap-to-send: no voice agent in the room after 4s (+re-arm)');
        setError('voice agent missing from the room — is lk-agent running? try again in a moment');
        setBusy(false);
        notSent();
        return;
      }
      const asked = room.localParticipant.performRpc({
        destinationIdentity: agent.identity,
        method: 'commit_turn',
        payload: '{}',
        responseTimeout: 14_000,
      });
      // "classic": the agent has the tap — the last of their audio lands within the settle, then the mic goes.
      // Not before: a mic shut first would cut the end of their words
      if (classic && send === sendSeqRef.current)
        shut = setTimeout(() => {
          if (send === sendSeqRef.current && modeRef.current === 'free') micSentRef.current();
        }, MIC_TAIL_MS);
      const res = await asked;
      if (res && res !== 'ok') throw new Error(res);
      // tap = "over" (req 09-30: 'should be the same behavior as if I say
      // over'): the strip leaves listening — auto-speak on idle. The agent
      // only sends free_state processing on the KEYWORD path; a tapped
      // commit would otherwise leave the reply never spoken.
      // the agent turned the words into a switch (C1 came while this waited): no turn, no reply
      if (switchSeenRef.current >= tapAt) return notSent();
      setFreeCycle('processing');
      firstFreeRef.current(); // the walk's hands-free way: the bars tapped
      // an empty tap (nothing said — or only the phone's own voice, which the
      // echo gate kept out): no turn lands, no run starts, no idle ever comes,
      // and heartbeats keep re-arming the escape — the strip sat on "working
      // on it · mic paused" with nothing working. The commit already waited
      // for the STT final; a turn lands within a poll or two of it.
      const base = totalRef.current;
      setTimeout(() => {
        if (modeRef.current !== 'free' || freeCycleRef.current !== 'processing') return;
        if (totalRef.current > base || liveRef.current || freeSpokeMsgRef.current) return;
        diagEvent('voice', 'tap-to-send: nothing was heard — mic back');
        setBusy(false);
        setError('nothing heard — talk, then tap the bars');
        freeMicGiveBack();
        openSentMicRef.current();
      }, 10_000);
    } catch {
      // same stale-room recovery as pttUp: drop OUR room, reconnect fresh
      setError('voice session stale — reconnecting…');
      setBusy(false);
      notSent();
      if (roomRef.current === room) {
        roomRef.current = null;
        voicePromiseRef.current = null;
        setVoiceState('off');
        void room.disconnect();
      }
      // the fresh-room self-heal only matters while voice is still wanted —
      // an exit-to-keyboard during the wait must not re-open the mic device
      if (modeRef.current === 'free') reconnectVoice();
    } finally {
      committingRef.current--;
    }
  }

  // Shared pointer handlers for the mic button — ONE button, both modes
  // (req 09-30): tap toggles hands-free, hold (+slide) is push-to-talk.
  // It never moves: text mode renders it right of the input, free mode
  // right of the strip — the exit is always where the entry was.
  const micHoldHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      clearHoldArm();
      if (voiceOff() || voiceNa) {
        // Voice is already known unavailable on this computer: surface the
        // install banner immediately on touch — never wait 250ms and never let
        // a slight finger drift (pointerleave/pointercancel) swallow the tap.
        voiceNaTap('tap');
        return;
      }
      pttStartRef.current = { x: e.clientX, y: e.clientY };
      pressAtRef.current = performance.now();
      // physical press start — the <400ms tap reinterpret in pttUp measures
      // from HERE, not from pttDown (which runs 250ms later, at arm time)
      pttDownAtRef.current = Date.now();
      // PTT arms at 250ms — a shorter press is a tap (see micTap)
      holdArmRef.current = setTimeout(() => {
        holdArmRef.current = null;
        void pttDown();
      }, 250);
    },
    onPointerUp: () => {
      unlockLines(); // a release is a gesture: the first-turn lines may play later
      if (voiceOff() || voiceNa) return; // already surfaced on pointerdown
      // tap = the arm timer never fired → no PTT state exists at all
      if (holdArmRef.current) pressTap();
      else void pttUp();
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      if (e.detail === 0 && (voiceOff() || voiceNa)) voiceNaTap('tap');
    },
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!holding) return;
      const dx = e.clientX - pttStartRef.current.x;
      // slide left arms the delete zone; slide back right disarms
      // (hysteresis so a shaky finger can't flicker the zone)
      if (dx < -24 && !pttCancelArmRef.current) {
        pttCancelArmRef.current = true;
        setPttCancelArm(true);
      } else if (dx > -8 && pttCancelArmRef.current) {
        pttCancelArmRef.current = false;
        setPttCancelArm(false);
      }
    },
    onPointerLeave: () => {
      // left before the arm threshold: that press is dead — a tap on the
      // way out must not fire on a lost pointerup
      if (holdArmRef.current) {
        clearHoldArm();
        return;
      }
      if (holding) pttCancel();
    },
    onPointerCancel: () => {
      clearHoldArm();
      if (holding) pttCancel();
    },
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => e.preventDefault(),
  };

  // ONE state token (cohesive-2 signal path): the rail, the glyph and the
  // exact-words line all read this — color is never the only signal.
  //   heard    amber — a held mic, or hands-free listening (you are heard)
  //   speaking green breathes — the reply, out loud
  //   working  one green signal glides — the box is on it
  //   idle     dim, still — you are not heard
  //   drop     red — release now deletes the hold
  // The words are STATE only, never teaching (UX-CALM 10-27, the user: "all
  // those help texts — I want all of them gone"; how to hold / say "over" /
  // tap the bars lives in the first-turn walk-through). Said once: where the
  // pill or the deck already says it in words, the line stays empty.
  // hf-strip law (owner 11-04): the free strip carries NO visible word — dots
  // only under the animation; the word survives as aria-label ONLY.
  type VoiceTone = 'idle' | 'heard' | 'working' | 'speaking' | 'drop';
  const [tone, words]: [VoiceTone, string] = holding
    ? voiceState !== 'ready'
      ? ['idle', ''] // the pill says connecting…
      : pttCancelArm
        ? ['drop', wordDelete]
        : !micLive
          ? ['idle', wordOpeningMic]
          : ['heard', wordHeard] // the onset cue (214af11): talk from here
    : speech.phase !== 'idle'
      ? ['speaking', ''] // the deck says synthesizing / speaking
      : mode === 'free'
        ? voiceState !== 'ready'
          ? ['idle', ''] // the strip pill says connecting — as dots+aria now
          : freeCycle === 'processing'
            ? ['working', '']
            : ['idle', ''] // round3 (owner 11-11): no visible word/◉ glyph under the mic; aria-label on the strip carries it
        : busy
          ? ['working', '']
          : ['idle', ''];
  // the strip's word lives for screen readers only (owner 11-04): dots or
  // bars render; "hands-free" / "connecting" / "working" never appear as text
  const stripWord =
    mode === 'free'
      ? voiceState !== 'ready'
        ? wordConnecting
        : freeCycle === 'processing'
          ? 'working'
          : wordHandsFree
      : '';
  // duplex 12-17: the one activity the assistant is in while the strip stays the same
  const freeBadge =
    mode !== 'free'
      ? ''
      : speech.phase === 'playing'
        ? 'speaking'
        : speech.phase === 'paused'
          ? 'paused'
          : speech.held
            ? speech.ready
              ? 'want'
              : 'synth'
            : speech.phase === 'loading'
              ? 'synth'
              : busy || brainBusy
                ? 'working'
                : '';
  const seekPos =
    (seekFrac ?? Math.min(1, speech.positionSec / Math.max(speech.totalEstSec, 0.5))) * 100;
  // the not-yet-synthesized tail of the reply, striped on the seek track
  const readyPos = Math.min(100, (speech.receivedSec / Math.max(speech.totalEstSec, 0.5)) * 100);
  // one key of the header row, by its id in the default layout (lib/skin/header-default.ts)

  // slice H: the keys this page can draw, by id — what each does is what it always did; where each sits is the header layout's (lib/skin/header-layout.ts).
  // A key missing here does not apply on this page (`sessions` off MAIN, `artifacts` with no files link) and is skipped, never deleted from storage.
  const act = (where: 'head' | 'bar', close: () => void, fn: () => void) => () => {
    if (where === 'bar') close();
    fn();
  };
  // the root this page is of: not known until its card says (another root's session is not home's)
  const pageRoot = onMain ? homeRoot : (keyRoot ?? (me ? homeRoot : ''));
  const pageRootLabel = !onMain && keyRoot ? rootLabel(keyRoot, rootRows) : homeRoot;
  const headKeyDraws: Partial<Record<KeyId, KeyDraw>> = {
    // the bar stays open under it: the key itself shows what the root answered
    ...(pageRoot
      ? { incognito: () => <IncognitoKey root={pageRoot} label={pageRootLabel} /> }
      : {}),
    roots: () => <RootsKey />,
    ...(artifactsHref
      ? { artifacts: () => <ArtifactsKey href={artifactsHref} unseen={unseenArts} /> }
      : {}),
    ...(hk.sessions
      ? {
          sessions: () => (
            <SessionsKey needs={asksN} where="header" href={listHref} fromMain={isMainPage} />
          ),
        }
      : {}),
    requests: () => (
      <Link href="/requests" aria-label="requests" className="oz-k sm" data-testid="requests-key">
        <LineIcon name="log" size={15} />
      </Link>
    ),
    refresh: (where, close) => (
      <button
        type="button"
        aria-label="refresh the conversation"
        data-testid="refresh-key"
        className="oz-k sm"
        onClick={act(where, close, () => void loadMsgs())}
      >
        <LineIcon name="refresh" size={15} />
      </button>
    ),
    log: (where, close) => (
      <button
        type="button"
        aria-label={headOpen ? 'hide details' : 'show details'}
        aria-expanded={headOpen}
        data-testid="head-toggle"
        className={`oz-k sm ${headOpen ? 'on' : ''}`}
        onClick={act(where, close, () => setHeadOpen((o) => !o))}
      >
        <LineIcon name="log" size={15} />
      </button>
    ),
    context: (where, close) => (
      <button
        type="button"
        aria-label="what this session knows"
        data-testid="ctx-key"
        className="oz-k sm"
        onClick={act(where, close, () => setCtxOpen(true))}
      >
        <LineIcon name="context" size={15} />
      </button>
    ),
    search: (where, close) => (
      <SearchKey open={searchOpen} onToggle={act(where, close, () => setSearchOpen((o) => !o))} />
    ),
  };

  const convChip = (
    <button
      type="button"
      role="switch"
      aria-checked={conv === 'new'}
      aria-label="conversation rules: classic or new"
      data-testid="conv-chip"
      data-conv={conv}
      onClick={() => {
        if (Date.now() < freeGhostGuardRef.current) return; // gesture ghost — see freeGhostGuardRef
        flipConv();
      }}
      className="oz-conv"
    >
      <span data-on={conv === 'classic'}>classic</span>
      <span className="bar" aria-hidden>
        |
      </span>
      <span data-on={conv === 'new'}>new</span>
    </button>
  );
  // the figure has the place of the messages; an open search or the full log brings them back until it is closed
  const figPage = figOn && !searchOpen && !logOn;
  const cards = !figPage || cardUp;
  const lineMsg = figPage ? (shownMsgs.findLast((m) => m.time > freeFrom && !!m.text.trim()) ?? null) : null;

  // each card at its own place among the messages; with no offer the rows are today's, untouched
  const withOffers = (rows: ReactNode[]): ReactNode[] => {
    if (!offers.length) return rows;
    const out = [...rows];
    offers
      .map((o) => ({ o, at: offerSlot(msgs, o.at) }))
      .sort((a, b) => b.at - a.at || b.o.at - a.o.at)
      .forEach(({ o, at }) =>
        out.splice(at, 0, <OfferCard key={`offer-${o.oid}`} offer={o} label={(r) => rootLabel(r, rootRows)} onDone={reloadOffers} />)
      );
    return out;
  };
  return (
    <main
      className={[
        'relative mx-auto flex h-dvh max-w-md flex-col overflow-hidden px-3',
        worn && skinMain && 'isolate',
      ]
        .filter(Boolean)
        .join(' ')}
      data-skin-main={mainOn ? '1' : undefined}
    >
      {/* cold entry: MAIN walks back to the roots, a session to its list (ADDENDUM-16 c) */}
      <ColdSeed
        parent={isMainSlug(slug) || skinMain ? ROOTS_PATH : listHref}
        ready={skinMain || (!!me?.card?.root && !!homeRoot)}
      />
      {/* skins (spec §5 `main`): in hands-free the full page behind the UI, else her face in the text */}
      {worn && skinMain && (
        <SkinMainLayer worn={worn} free={mode === 'free'} covered={ctxOpen} scroller={scrollRef} />
      )}
      {/* header — the slug is the way into session settings (name / model /
          think / agent); the working dot is green and breathes */}
      {newHead ? (
        /* addendum 22 C1 (owner 12-25): [roots] title … [artifacts] [search] [sessions] [⋮] on MAIN and every session page — no back key
           anywhere (rev 2.8, owner 12-23: back is the phone's); log and context live behind ⋮. Slice H: that is the default
           (HEADER_DEFAULT); a long press lets the owner arrange the keys (components/app/head-edit.tsx) */
        <HeadRows
          kind="session"
          keys={headKeyDraws}
          extra={figOn ? convChip : null}
          // the apps of the root this session is on; not known until its card says (another root's session is not home's)
          appsRoot={pageRoot}
          appsLabel={pageRootLabel}
          headerClass="oz-head oz-head2"
          headerProps={{ 'data-testid': 'session-head' }}
          rightClass="oz-hk"
          barLabel="session keys"
          title={
            <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="session-title">
              {pageRoot && <IncognitoMark root={pageRoot} label={pageRootLabel} />}
              {/* rev 3.0 (owner 12-24): the name is the way into this session's settings, as it always was; on a MAIN page it is its root's name */}
              <Link
                href={nameHref}
                aria-label="session settings"
                data-testid="session-name-link"
                className={`hover:opacity-80 ${rootName ? 'uppercase' : ''}`}
              >
                {headName}
              </Link>
              {(busy || brainBusy) && (
                <span className="oz-breathe ml-2 text-[var(--oz-success)]" aria-label="working">
                  ●
                </span>
              )}
            </h1>
          }
          mid={
            <>
              {worn && skinMain && <HeadFace worn={worn} snap={skinSnap} free={mode === 'free'} />}
              {voiceTest && (
                <button
                  type="button"
                  data-testid="voice-test-chip"
                  aria-label="voice tests on — tap to go back to MAIN"
                  onClick={() => {
                    void setVoiceTest(false).then(() => router.replace('/session/main'));
                  }}
                  className="oz-k sm on"
                >
                  test room ✕
                </button>
              )}
            </>
          }
        />
      ) : (
        <header className="oz-head">
          <Link
            href={nameHref}
            aria-label="session settings"
            className="min-w-0 flex-1 truncate text-[13px] hover:opacity-80"
          >
            {headName}
            {(busy || brainBusy) && (
              <span className="oz-breathe ml-2 text-[var(--oz-success)]" aria-label="working">
                ●
              </span>
            )}
          </Link>
          {worn && skinMain && <HeadFace worn={worn} snap={skinSnap} free={mode === 'free'} />}
          {voiceTest && (
            <button
              type="button"
              data-testid="voice-test-chip"
              aria-label="voice tests on — tap to go back to MAIN"
              onClick={() => {
                void setVoiceTest(false).then(() => router.replace('/session/main'));
              }}
              className="oz-k sm on"
            >
              test room ✕
            </button>
          )}
          {/* MAIN's header carries the artifacts key as home's does: same look, badge, target — and
              a session on another root carries that root's (its files, served from there). Always in
              the header row, never behind the list button (owner 12-03: "the button to access
              artifacts on MAIN is gone from the header") */}
          {skinMain && (
            <SessionsKey needs={skinSnap?.counts.needs ?? 0} where="header" href={listHref} />
          )}
          {artifactsHref && <ArtifactsKey href={artifactsHref} unseen={unseenArts} />}
          {/* the list button reveals / hides what sits under the header: the full log and the
              session card (owner 12-02: a calm header, closed by default) */}
          <button
            aria-label={headOpen ? 'hide details' : 'show details'}
            aria-pressed={headOpen}
            aria-expanded={headOpen}
            data-testid="head-toggle"
            onClick={() => setHeadOpen((o) => !o)}
            className={`oz-k sm ${headOpen ? 'on' : ''}`}
          >
            <LineIcon name="log" size={14} />
          </button>
          {/* what this session's model was actually sent (G1): captured body,
              MAIN's view of it, the memory, the harness — on every session,
              MAIN included */}
          <button
            aria-label="what this session knows"
            aria-pressed={ctxOpen}
            data-testid="ctx-key"
            onClick={() => setCtxOpen(true)}
            className="oz-k sm"
          >
            <LineIcon name="context" size={14} />
          </button>
          {/* search is not a mode — hands-free lives on the composer mic: tap
              to toggle, hold to talk (req 09-30) */}
          <button
            aria-label={searchOpen ? 'close search' : 'search transcript'}
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((o) => !o)}
            className={`oz-k sm ${searchOpen ? 'on' : ''}`}
          >
            <LineIcon name="search" size={14} />
          </button>
        </header>
      )}
      {/* the rail — the tree's signal, flattened to one trace */}
      <div className="oz-rail -mx-3" data-s={tone} aria-hidden="true" />

      {/* a managed session's card: who works it, on what, how it stands —
          its question for you, then the summary (tap: the whole of it) */}
      {headOpen && (
        <div data-testid="head-more" className="flex items-center gap-2 pt-2">
          {/* the full log — internal turns + tool calls, muted; tap again for
              the clean conversation */}
          <button
            aria-label={logOn ? 'hide the full log' : 'show the full log'}
            aria-pressed={logOn}
            onClick={() => {
              logRef.current = !logOn;
              setLogOn(!logOn);
              if (logOn) setLogMsgs(null);
              else void loadMsgs();
            }}
            className={`oz-k sm ${logOn ? 'on' : ''}`}
          >
            full log
          </button>
        </div>
      )}
      {headOpen && me && card && (() => {
        // what effectively runs it (12-01: never a proxy's stand-in stamp, never the home model
        // beside the engine that served) — and "held" while a quota reset holds its turn
        const line = cardLine(me);
        const engText = engineWord(line.engine);
        const heldAt = line.held
          ? new Date(line.held).toLocaleString([], {
              weekday: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '';
        return (
          <button
            type="button"
            data-testid="session-card"
            aria-expanded={cardOpen}
            onClick={() => setCardOpen((o) => !o)}
            className="oz-card"
          >
            <span data-testid="card-runs">
              {[line.role, line.model].filter(Boolean).join(' · ')}
              {(line.role || line.model) && ' · '}
              <b style={{ color: CARD_ST[line.status]?.c }}>{line.status}</b>
              {line.held && (
                <span data-testid="card-held">
                  {' until '}
                  {heldAt}
                  {' (quota)'}
                </span>
              )}
              {engText && (
                <span data-testid="card-engine" className="opacity-70">
                  {' · '}
                  {engText}
                </span>
              )}
            </span>
            <ModelTag row={me} />
            {card.needs?.trim() && (
              <span>
                <i className="oz-asks">asks:</i> {card.needs.trim()}
              </span>
            )}
            {(card.summary || card.headline) && (
              <span className="s">{card.summary || card.headline}</span>
            )}
          </button>
        );
      })()}

      {searchOpen && (
        <div className="oz-box mt-2 flex items-center gap-2 px-2 py-1.5">
          <LineIcon name="search" size={14} className="text-[var(--oz-dim)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setMatchIdx(0); // new query → start from the first hit again
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchOpen(false);
                e.currentTarget.blur();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                setMatchIdx(safeIdx + (e.shiftKey ? -1 : 1));
              }
            }}
            placeholder={wordSearch}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--oz-dim)]"
            style={{ caretColor: 'var(--oz-active)' }}
          />
          {query.trim() && (
            <span className="text-[10px] text-[var(--oz-info)] tabular-nums">
              {matches.length ? `${safeIdx + 1}/${matches.length}` : 'no hits'}
            </span>
          )}
          <button
            aria-label="previous match"
            disabled={!matches.length}
            onClick={() => setMatchIdx(safeIdx - 1)}
            className="px-1 text-[var(--oz-dim)] disabled:opacity-40"
          >
            ↑
          </button>
          <button
            aria-label="next match"
            disabled={!matches.length}
            onClick={() => setMatchIdx(safeIdx + 1)}
            className="px-1 text-[var(--oz-dim)] disabled:opacity-40"
          >
            ↓
          </button>
          <button
            aria-label="close search"
            onClick={() => setSearchOpen(false)}
            className="text-[var(--oz-dim)] hover:text-[var(--oz-text)]"
          >
            <LineIcon name="close" size={12} />
          </button>
        </div>
      )}

      {peerOfflineMs !== null && (
        <div className="mt-2 text-xs text-[var(--oz-dim)]" data-testid="peer-offline" role="status">
          root offline — showing last known{peerOfflineMs >= 60_000 ? ` (${offlineAgo(peerOfflineMs)} ago)` : ''}
        </div>
      )}

      {error && (
        <div className="mt-2">
          <ErrorBox error={error} onDismiss={() => { setError(''); setErrorDetail(null); }} slug={slug} detail={errorDetail} parentId={pinRef.current} />
        </div>
      )}

      {/* who wrote it: one writer's messages and the replies to them (only when there are several;
          not on MAIN — there the filter has nothing to separate, owner 11-20; hidden with the rest of the
          header block until the list button opens it, owner 12-02) */}
      {headOpen && writers.names.length > 1 && !isMainSlug(slug) && !(logOn && logMsgs) && (
        <div className="oz-chips pt-2" data-testid="who-filter">
          {[['all', 'all'] as [string, string], ...writers.names].map(([k, n]) => (
            <button key={k} aria-pressed={whoOn === k} data-who={k} onClick={() => setWho(k)}>
              {n}
            </button>
          ))}
        </div>
      )}

      {/* skins (spec §5): what the stages are told — the header's figure, in hands-free the dock or the full page. No
          skin chosen for this root (or ?skin=off): none of this mounts and the page is as it was. */}
      {worn && skinMain && (
        <SkinFeed
          worn={worn}
          page={{
            busy: busy || brainBusy,
            error: !!errorDetail || error.startsWith('no reply'),
            errorKey: String(errKeyNow.n),
            failedRun,
            reply: lastAssistant?.id
              ? { id: lastAssistant.id, raw: lastAssistant.text, done: !!lastAssistant.done }
              : null,
            shown: msgs.length > 0,
            filesIn: attachments.length,
            title: 'MAIN',
            voice: {
              link: voiceState,
              mode,
              turnOpen: turnOpen && !micMuted, // mic off = not listening
              holding,
              tone,
              badge: freeBadge,
              speech: speech.phase,
            },
          }}
        />
      )}

      {/* transcript. In hands-free with a figure it keeps its place and its scroll, unseen: the figure stands there */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        inert={figPage || undefined}
        onScroll={(e) => {
          const el = e.currentTarget;
          const f = follow({ stuck: stickRef.current, top: topRef.current }, el);
          stickRef.current = f.stuck;
          topRef.current = f.top;
          if (stickRef.current && newBelow) setNewBelow(false);
          if (el.scrollTop <= 2) void loadOlder();
        }}
        className={[
          figPage && 'invisible',
          'min-h-0 flex-1 space-y-3.5 overflow-x-hidden overflow-y-auto overscroll-contain pt-3.5 pb-2',
          // outside hands-free a block, not a flex box: the text runs round the figure (TextFigure sets the room above it)
          mainUp && (mode === 'free' ? 'oz-skin-bottom flex flex-col [&>*]:shrink-0' : 'oz-skin-bottom'),
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {/* anchored to the bottom in both of the stage's places: hands-free on / off moves no message */}
        {worn && skinMain && (
          <TextFigure
            worn={worn}
            snap={skinSnap}
            free={mode === 'free'}
            scroller={scrollRef}
            stick={stickRef}
            pad={padRef}
          />
        )}
        {mainUp && (
          <div ref={padRef} className={mode === 'free' ? 'mt-auto' : undefined} aria-hidden="true" />
        )}
        {loadingOlder && (
          <div className="pt-1 text-center text-[10px] text-[var(--oz-dim)]">{wordOlder}</div>
        )}
        {msgs.length === 0 && (
          <div className="pt-10 text-center text-xs text-[var(--oz-dim)]">
            {isOnboardingSlug(slug)
              ? 'setup — your box speaks first, then you answer by voice'
              : 'empty session'}
          </div>
        )}
        {logOn &&
          logMsgs?.map((m, i) => <SessionMessage key={`log${i}`} m={m} routes={routes} sessions={sessions} raw />)}
        {!(logOn && logMsgs) && withOffers(msgs.map((m, i) => (whoOn !== 'all' && writers.keys[i] !== whoOn) || (hideActivity && isSessionActivity(m)) ? null : (
          <SessionMessage
            key={msgKey(m, i)}
            m={m}
            mi={i}
            hit={searchOpen && !!query.trim() && hitSet.has(i)}
            q={searchOpen ? query : ''}
            routes={routes}
            sessions={sessions}
            // still the newest message while the run is going = sitting in
            // the agent's queue — badge it until a reply lands after it
            queued={busy && !!m.queued}
            // swipe → steps into the past (opens the message BEFORE this
            // one); swipe ← back toward the present. Out-of-bounds swipes
            // are "already there" no-ops (newest ← = still no message)
            onOpenHistory={(mi, dir) => {
              const at = shownMsgs.indexOf(msgs[mi]);
              const next = dir === 'older' ? at - 1 : at + 1;
              if (at < 0 || next < 0 || next >= shownMsgs.length) return;
              setHistIdx(next);
            }}
            onCopyLocator={showLocator}
            rest={
              rest && speech.phase === 'idle' && (m.id || String(m.time)) === rest.key
                ? {
                    onPlay: () => {
                      const text = rest.text;
                      setRest(null);
                      diagEvent('voice', convLine(convRef.current, 'rest of the old reply played on a tap'));
                      startSpeech(text, slug);
                    },
                  }
                : null
            }
            sessionHref={locatorHref}
          />
        )))}
        {/* the cancel only when NO deck is up (req 09-30 live pass): while
            speech plays, the deck's red corner ■ already stops work + audio —
            one stop, not two */}
        {(busy || brainBusy) && speech.phase === 'idle' && (
          <div className="oz-work oz-fade" data-testid="working-row">
            <span className="oz-breathe">
              ● {wordWorking} <span className="tabular-nums">{busy ? busySecs : brainSecs}s</span>
            </span>
            <button onClick={abortGeneration} className="oz-k sm">
              <StopSquare size={8} /> {wordCancel}
            </button>
          </div>
        )}

        {/* listen chip — anchored to the last message, in the text flow.
            Only when that message IS the agent's (the chip plays it);
            hidden while the deck is active (the deck owns the controls).
            Busy law (UX-CALM 10-27, the user: "as long as you're working, I
            shouldn't be able to tap the listen button"): no chip while the
            run is in flight — the working row holds this spot with its
            cancel, the chip takes it over once the reply is whole. Hands-free
            waiting on its reply (processing) speaks it by itself: no chip. */}
        {speech.phase === 'idle' &&
          !busy &&
          !brainBusy &&
          !(mode === 'free' && freeCycle === 'processing') &&
          lastAssistant &&
          msgs.length > 0 &&
          msgs[msgs.length - 1] === lastAssistant && (
            <button
              onClick={() => {
                if (voiceOff() || voiceNa) {
                  voiceNaTap('listen');
                  return;
                }
                // not known yet (a fresh page whose voice connect has not answered): the reply
                // starts at once; a computer without voice says so, with its way out, the moment
                // that is known — the speech's own failure note leaves after a few seconds
                void voiceProbe().then((ok) => {
                  if (!ok && !unmountedRef.current) voiceNaTap('listen');
                });
                // a deliberately played reply counts as heard (req 09-30):
                // a later arrival must not auto-play it again
                if (lastAssistant.time) markHeard(slug, lastAssistant.time);
                startSpeech(lastAssistant.text, slug);
              }}
              className="oz-chip"
              data-testid="listen-chip"
            >
              <LineIcon name="volume" size={13} /> {wordListen}
            </button>
          )}
        {/* scrolled up and something arrived: a quiet pill at the bottom edge, tap = the newest
            (sticky in a zero-height row: it adds nothing to the transcript's own height) */}
        {newBelow && (
          <div className="pointer-events-none sticky bottom-2 z-10 mt-0! flex h-0 justify-center">
            <button
              onClick={jumpToNewest}
              data-testid="new-below"
              className="oz-chip pointer-events-auto -translate-y-full bg-[var(--oz-bg)] text-[var(--oz-text)]"
            >
              new messages ↓
            </button>
          </div>
        )}
      </div>

      {worn && freeFig === 'dock' && <SkinDock worn={worn} covered={!figPage} />}
      {figPage && !cardUp && !(speech.held && speech.ready) && (
        <FreeLine
          phase={speech.phase}
          msg={lineMsg}
          working={busy ? busySecs : brainBusy ? brainSecs : null}
          words={{ working: wordWorking, cancel: wordCancel, synth: wordSynth }}
          onCard={() => setCardUp(true)}
          onCancel={abortGeneration}
        />
      )}
      </div>

      {/* swipe-history browser — fixed overlay, one message at a time */}
      {histIdx !== null && shownMsgs.length > 0 && (
        <MessageHistory
          sessions={sessions}
          msgs={shownMsgs}
          index={histIdx}
          onIndex={setHistIdx}
          onClose={() => setHistIdx(null)}
        />
      )}

      {linked && (
        <MessageHistory
          sessions={sessions}
          msgs={linked.msgs}
          index={linked.at}
          onIndex={(at) => setLinked((l) => l && { ...l, at })}
          onClose={() => setLinked(null)}
        />
      )}
      {linkedNote && (
        <div data-testid="linked-note" role="status" className="oz-locator oz-fade">
          <div className="row">{linkedNote}</div>
        </div>
      )}

      {/* the one line of feedback for a tapped message: what the clipboard now
          holds — the session URL and that message's id (wireframe 12-13).
          Floating: the words on screen never move for it. */}
      {locatorCopy && (
        <div data-testid="locator-toast" role="status" className="oz-locator oz-fade">
          <div className="lbl">
            <LineIcon name="check" size={11} /> copied
          </div>
          <div className="row">
            session <span className="v">{locatorCopy.sid}</span>
          </div>
          <div className="row">
            message <span className="v hot">{locatorCopy.mid}</span>
          </div>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1 pb-1">
          {attachments.map((a) => (
            <span
              key={a.key}
              data-testid="attachment"
              data-state={a.ref ? 'ready' : a.failed ? 'failed' : 'sending'}
              className="oz-box relative flex items-center gap-1.5 overflow-hidden px-2 py-1 text-xs"
              style={a.failed ? { borderColor: 'var(--oz-danger)' } : undefined}
            >
              {a.preview && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.preview} alt="" className="h-6 w-6 object-cover" />
              )}
              <span className="max-w-28 truncate text-[var(--oz-dim)]">{a.name}</span>
              {a.ref ? (
                <span
                  data-testid="upload-done"
                  className="flex items-center gap-1 whitespace-nowrap text-[var(--oz-success)]"
                >
                  <LineIcon name="check" size={10} /> {fmtSize(a.ref.size)}
                </span>
              ) : (
                !a.failed &&
                a.blob && (
                  <span
                    role="progressbar"
                    aria-label={`uploading ${a.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={uploadPercent(a.have || 0, a.blob.size)}
                    className="whitespace-nowrap tabular-nums"
                  >
                    {fmtProgress(a.have || 0, a.blob.size)}
                    <i
                      className="oz-breathe absolute bottom-0 left-0 h-0.5 bg-[var(--oz-active)] transition-[width] duration-300"
                      style={{ width: `${uploadPercent(a.have || 0, a.blob.size)}%` }}
                    />
                  </span>
                )
              )}
              {a.failed && (
                <button
                  aria-label={`retry ${a.name}`}
                  onClick={() => retryAttachment(a.key)}
                  className="text-[var(--oz-danger)] hover:text-[var(--oz-text)]"
                >
                  <LineIcon name="refresh" size={10} />
                </button>
              )}
              <button
                aria-label={`remove ${a.name}`}
                onClick={() => dropAttachment(a.key)}
                className="text-[var(--oz-dim)] hover:text-[var(--oz-text)]"
              >
                <LineIcon name="close" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      {voiceNaNote && first === 'off' && (
        <VoiceOffNote
          key={voiceNaTick}
          lang={firstLang}
          testId="voice-unavailable"
          onDismiss={() => setVoiceNaNote(false)}
          className="oz-box oz-fade mb-2 space-y-1.5 bg-[var(--oz-surface)] px-3 py-2 text-xs text-[var(--oz-dim)]"
        />
      )}

      {speech.failed &&
        !(voiceNa && voiceNaNote) &&
        (voiceNa ? (
          <VoiceOffNote
            lang={firstLang}
            testId="tts-failed"
            className="oz-box oz-fade mb-2 space-y-1.5 bg-[var(--oz-surface)] px-3 py-2 text-xs text-[var(--oz-dim)]"
          />
        ) : (
          <p className="mt-2 text-xs text-[var(--oz-dim)]" data-testid="tts-failed" role="status">
            {TTS_FAILED_NOTE[firstLang]}
          </p>
        ))}

      {speech.phase === 'loading' && speech.held && speech.ready && (
        /* duplex 12-17 — "wants to speak": the reply is made and waits for the owner's "over".
           The card pulses, a bubble bounces; ▶ plays it now (their choice), ■ drops it */
        <div className="oz-deck oz-tick oz-fade want" data-st="want" data-testid="wants-to-speak">
          <button onClick={stopSpeechAndWork} aria-label="stop" className="oz-k sm red x">
            <StopSquare size={10} />
          </button>
          <div className="oz-dk1">
            <span className="oz-hand" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <div className="min-w-0 flex-1" role="status" aria-label="wants to speak">
              <div className="l1">has something to say · {wantSecs}s</div>
              <div className="l2">waits for your “over”</div>
            </div>
          </div>
          <div className="oz-dk3">
            <button onClick={playHeldNow} className="oz-k sm ok" aria-label="play now" data-testid="want-play">
              <LineIcon name="play" size={13} />
            </button>
            <span className="flex-1" />
          </div>
        </div>
      )}
      {cards && speech.phase === 'loading' && !(speech.held && speech.ready) && (
        <div className="oz-deck oz-tick oz-fade" data-st="synth" data-testid="synthesizing">
          {/* a stalled synthesis must be user-stoppable (the Mac once never
              delivered audio, req 09-30) — same one-stop corner button */}
          <button onClick={stopSpeechAndWork} aria-label="stop" className="oz-k sm red x">
            <StopSquare size={10} />
          </button>
          {/* the bare "synthesizing…" label is gone (owner req 11-03, ux-calm:
              each state said once) — the ticking dots + the deck's presence
              carry the state; the word stays for screen readers only */}
          <div className="oz-synth" role="status" aria-label={wordSynth}>
            <div className="oz-tdots">
              <i />
              <i />
              <i />
            </div>
            {/* duplex 12-17: the word, only while it runs behind the owner's open turn */}
            {speech.held && <span className="oz-sl">{wordSynthHeld}</span>}
          </div>
        </div>
      )}

      {cards && (speech.phase === 'playing' || speech.phase === 'paused') && (
        <div
          className={`oz-deck oz-tick ${speech.phase === 'paused' ? 'paused' : ''}`}
          data-emo={speech.emo ?? undefined}
          data-mood={speech.mood ?? undefined}
          data-stance={speech.emo ? speech.stance ?? 'sincere' : undefined}
        >
          {/* the ONE stop (req 09-30 live pass): red ■ in the corner — stops
              the speech and a working run behind it in one tap; the mic
              comes back and the user can talk or leave hands-free */}
          <button onClick={stopSpeechAndWork} aria-label="stop speaking" className="oz-k sm red x">
            <StopSquare size={10} />
          </button>
          <div className="oz-dk1">
            <span
              role="status"
              aria-label={speech.phase === 'paused' ? wordPaused : wordSpeaking}
              className={`oz-eq ${speech.phase === 'paused' ? 'oz-eq-paused' : ''}`}
            >
              <i />
              <i />
              <i />
              <i />
            </span>
            <div className="min-w-0 flex-1">
              <div className="l1">
                {speech.phase === 'paused'
                  ? `${wordPaused} · ${Math.round(speech.positionSec)}s / ${Math.round(speech.receivedSec)}s`
                  : (
                    // the feeling word and the times always show; "last reply" gives way first on a
                    // narrow phone ("frustrated", "determined" are long words)
                    <>
                      <span>{speech.stance && speech.stance !== 'sincere' ? speech.stance : (speech.emo ?? wordSpeaking)}</span>
                      <span className="lr"> · last reply</span>
                      <span>{` · ${Math.round(speech.positionSec)}s / ~${Math.round(speech.totalEstSec)}s`}</span>
                    </>
                  )}
              </div>
              <div className="l2">{Math.round(speech.receivedSec)}s synthesized</div>
            </div>
          </div>
          {/* the sentence being said, its word lit (voice cursor): its own subscription, per word */}
          <SpeechCaption />
          {/* seek bar — drag anywhere: back/within-cache is instant, forward
              into un-synthesized text synthesizes first (stripes = not ready) */}
          <div
            ref={seekRef}
            className="oz-seek"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setSeekFrac(seekFracFromEvent(e));
            }}
            onPointerMove={(e) => {
              if (seekFrac !== null) setSeekFrac(seekFracFromEvent(e));
            }}
            onPointerUp={(e) => {
              seekSpeech(seekFracFromEvent(e));
              setSeekFrac(null);
            }}
            onPointerCancel={() => setSeekFrac(null)}
          >
            <div className="oz-seek-track">
              <div className="oz-seek-fill" style={{ width: `${seekPos}%` }} />
              <div className="oz-seek-stripes" style={{ left: `${readyPos}%` }} />
            </div>
            <div className="oz-seek-thumb" style={{ left: `${seekPos}%` }} />
          </div>
          <div className="oz-dk3">
            {mainOn && <SessionsKey needs={skinSnap?.counts.needs ?? 0} where="deck" href={listHref} />}
            <button
              onClick={() => (speech.phase === 'paused' ? resumeSpeech() : pauseSpeech())}
              className="oz-k sm ok"
              aria-label={speech.phase === 'paused' ? 'resume speech' : 'pause speech'}
            >
              <LineIcon name={speech.phase === 'paused' ? 'play' : 'pause'} size={13} />
            </button>
            <span className="flex-1" />
            <div className="oz-rate">
              {[1, 1.5, 2].map((r) => (
                <button key={r} aria-pressed={speech.rate === r} onClick={() => rateSpeech(r)}>
                  {r}x
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* the door's last step: the walk-through — each way done once, then
          "you are in". One instruction at a time, pointing at the control
          below it; the three ways above it say where the walk is */}
      {first !== 'off' && (
        <section
          className="oz-ft"
          data-testid="first-turn"
          data-state={first}
          data-way={first === 'in' ? undefined : way}
          data-voice={lineVoice}
          aria-live="polite"
        >
          {/* the card's edge carries its own lines' voice: loading glides, speaking breathes */}
          <div
            className="oz-rail ftv"
            data-s={lineVoice === 'loading' ? 'working' : lineVoice === 'speaking' ? 'speaking' : 'idle'}
            aria-hidden="true"
          />
          {first !== 'in' && (
            <button
              type="button"
              className="x"
              data-testid="first-close"
              aria-label={FT[firstLang].close}
              onClick={closeWalk}
            >
              <LineIcon name="close" size={11} />
            </button>
          )}
          {isMainSlug(slug) && first !== 'in' && WAYS.every((k) => ways[k] === 'todo') && (
            <p className="t">{FT[firstLang].planted}</p>
          )}
          {first !== 'in' && (
            <ol className="ways3" data-testid="first-ways">
              {WAYS.map((k) => (
                <li key={k} data-way={k} data-s={k === way ? 'now' : ways[k]}>
                  {FT[firstLang].ways[k]}
                </li>
              ))}
            </ol>
          )}
          {/* voice cannot ride this connection (the trunk): said once, here — its ways are struck */}
          {voiceNa && <VoiceOffNote lang={firstLang} />}
          {first === 'practice' && way === 'type' && (
            <>
              <button type="button" className="ty" data-testid="first-type" onClick={firstType}>
                {FT[firstLang].type}
                <small>{FT[firstLang].typeSub}</small>
              </button>
              {firstHint && <p className="hint">{firstHint}</p>}
            </>
          )}
          {first === 'practice' && way === 'hold' && (
            <>
              <p className="t">{FT[firstLang].hold}</p>
              <p className="sub">{FT[firstLang].holdSub}</p>
              {firstHint && <p className="hint">{firstHint}</p>}
            </>
          )}
          {first === 'practice' && way === 'free' && (
            <>
              <p className="t">{mode === 'free' ? FT[firstLang].freeOn : FT[firstLang].free}</p>
              {/* owner 11-04: words ride aria-labels, never rendered text */}
              <p className="sub">
                <span className="sr-only">
                  {mode === 'free' ? FT[firstLang].freeOnSub : FT[firstLang].freeSub}
                </span>
              </p>
              {firstHint && <p className="hint">{firstHint}</p>}
            </>
          )}
          {first === 'mic' && (
            <>
              <p>{FT[firstLang].mic}</p>
              <button
                type="button"
                className="go"
                data-testid="first-allow-mic"
                onClick={() => void allowMic()}
              >
                {FT[firstLang].allow}
              </button>
            </>
          )}
          {first === 'denied' && <p className="t">{line('mic_denied', firstLang)}</p>}
          {first === 'sent' && (
            <p>{firstRef.current.typed ? FT[firstLang].sentTyped : FT[firstLang].sent}</p>
          )}
          {first === 'heard' && (
            <>
              <p className="t">
                {firstRef.current.typed ? FT[firstLang].got : FT[firstLang].heard}
              </p>
              <blockquote data-testid="first-heard">“{firstRef.current.heard}”</blockquote>
              <p className="sub">{FT[firstLang].answering}</p>
            </>
          )}
          {(first === 'practice' || first === 'mic' || first === 'denied') && (
            <button type="button" className="sk" data-testid="first-skip" onClick={skipWay}>
              {FT[firstLang].skip}
            </button>
          )}
          {first === 'in' && (
            <>
              <p className="t" data-testid="first-in">
                {line('in', firstLang)}
              </p>
              <button
                type="button"
                className="go"
                data-testid="first-ok"
                onClick={() => {
                  walkSlugRef.current = '';
                  setFirst('off');
                }}
              >
                {FT[firstLang].ok}
              </button>
            </>
          )}
        </section>
      )}

      {mode === 'free' ? (
        /* hands-free: the composer (attach / text input / push-to-talk) makes
           no sense while the mic is always hot — show the live equalizer +
           session timer instead. The equalizer is TAP-TO-SEND (req 09-30):
           tapping it commits the buffered turn, same as saying "over" —
           keyword and tap both stay. Amber bars: you are heard. */
        <div className="oz-dock -mx-3 px-3">
          {/* the exit — always. The deck's red ■ still ends speech+work. "over and out" exits too. */}
          <button
            data-testid="free-exit"
            aria-label="leave hands-free"
            onClick={() => {
              if (Date.now() < freeGhostGuardRef.current) return; // gesture ghost — see freeGhostGuardRef
              toggleHandsFree();
            }}
            className="oz-k red"
          >
            <StopSquare size={12} />
          </button>
          <button
            data-testid="free-strip"
            aria-label={barsLabel(conv, micView, turnOpen)}
            onPointerDown={() => (barsDownRef.current = { seen: micViewRef.current })}
            onPointerCancel={() => (barsDownRef.current = null)}
            onClick={() => {
              const down = barsDownRef.current;
              barsDownRef.current = null;
              if (Date.now() < freeGhostGuardRef.current) return; // gesture ghost — see freeGhostGuardRef
              void tapBars(down ? down.seen : micViewRef.current);
            }}
            data-turn={turnOpen ? 'open' : 'closed'}
            data-badge={freeBadge}
            data-mic={micView ? 'off' : micOpening ? 'opening' : 'on'}
            className={`oz-pill strip ${voiceState === 'ready' && !micOpening ? '' : 'wait'} ${micView ? 'muted' : ''}`}
          >
            {voiceState !== 'ready' ? (
              <span className="oz-breathe" aria-label={stripWord}>
                ○ ○ ○
              </span>
            ) : micView || micOpening ? (
              <span className="oz-micoff">
                <span className="oz-bars flat" aria-hidden>
                  {Array.from({ length: PTT_BARS }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
                {micView && <span>mic off</span>}
              </span>
            ) : (
              /* the mic is on until the red ■, their tap, or on "classic" a sent turn — the bars are live in every
                 state the mic is on (listening, working, synthesizing, speaking); the activity is the
                 working row and the deck card, the strip stays wordless */
              <MicBars active={mode === 'free' && voiceState === 'ready'} roomRef={roomRef} />
            )}
          </button>
          {/* the A/B switch: one tap flips it, even mid-conversation; the next turn uses it. With a figure it stands behind ⋮. */}
          {!(figOn && newHead) && convChip}
          <span aria-label="hands-free duration" className="oz-htime sr-only">
            {Math.floor(freeSecs / 60)}:{String(freeSecs % 60).padStart(2, '0')}
          </span>
          {/* the mute key, "new" only (lib/hf-mute.ts): on "classic" a tap on the bars turns the mic off and on */}
          {conv === 'new' && (
            <button
              type="button"
              data-testid="free-mute"
              aria-pressed={micMuted}
              aria-label={micMuted ? 'unmute microphone' : 'mute microphone'}
              onClick={() => {
                if (Date.now() < freeGhostGuardRef.current) return; // gesture ghost — see freeGhostGuardRef
                toggleMute();
              }}
              className="oz-k mute"
            >
              <LineIcon name={micMuted ? 'mic-off' : 'mic'} size={16} />
            </button>
          )}
        </div>
      ) : (
        /* text input — always available */
        <>
          {/* composer history indicator — in flow (a floating chip overlapped
              the listen button at the transcript's bottom edge) */}
          {histChip && (
            <div
              data-testid="hist-chip"
              className="pb-0.5 text-[10px] text-[var(--oz-dim)] tabular-nums"
            >
              {histChip}
            </div>
          )}
          <div
            className="oz-dock -mx-3 px-3"
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer?.types || []).includes('Files')) e.preventDefault();
            }}
            onDrop={(e) => {
              const dropped = filesOf(e.dataTransfer);
              if (!dropped.length) return;
              e.preventDefault();
              pasteFiles(inputRef.current, dropped);
            }}
          >
            {/* single paper-clip key — opens the phone's picker: any file, a photo,
                the camera (package 2: files are files) */}
            <button
              aria-label="attach"
              onClick={() => {
                if (Date.now() < freeGhostGuardRef.current) return; // the tap that left hands-free — see freeGhostGuardRef
                photoInputRef.current?.click();
              }}
              className="oz-k"
            >
              <LineIcon name="attach" size={16} />
            </button>
            <input
              ref={photoInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                pasteFiles(inputRef.current, Array.from(e.target.files || []));
                e.currentTarget.value = '';
              }}
            />
            {holding ? (
              <div
                aria-label={voiceState !== 'ready' ? wordConnecting : micLive ? 'listening' : wordOpeningMic.replace(/…$/, '')}
                role="status"
                data-live={micLive ? '' : undefined}
                className={`oz-pill ${
                  pttCancelArm ? 'drop' : voiceState === 'ready' && micLive ? '' : 'wait'
                }`}
              >
                {voiceState !== 'ready' ? (
                  // room still dialing in (first press pays the connect cost)
                  // — breathe until the equalizer can take over
                  <span className="oz-breathe oz-bars" role="img" aria-label={wordConnecting}>
                    {Array.from({ length: 9 }, (_, i) => (
                      <i key={i} style={{ height: '3px' }} />
                    ))}
                  </span>
                ) : (
                  <>
                    {/* the drop zone is said by the line ("delete") and the red */}
                    <span role="timer" aria-label={`hold ${pttSecs}s`} />
                    <MicBars active={holding} roomRef={roomRef} />
                  </>
                )}
              </div>
            ) : (
              <textarea
                ref={(el) => {
                  inputRef.current = el;
                  taSwipeRef(el);
                }}
                value={input}
                rows={1}
                onChange={(e) => {
                  // manual edit ends history browsing — this is the draft now
                  liveEdit(e.target.value);
                  try {
                    if (slug) localStorage.setItem('oz-draft:' + slug, e.target.value);
                  } catch {
                    /* private mode */
                  }
                  autogrow(e.target);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    sendText();
                  } else if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    // shell-style recall: caret on the first line → step back
                    // through the user's own sent messages
                    const el = e.currentTarget;
                    const onFirstLine = !el.value.slice(0, el.selectionStart ?? 0).includes('\n');
                    if (onFirstLine && sentHistory.length > 0) {
                      e.preventDefault();
                      recall('older');
                    }
                  } else if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    // forward again; past the newest restores the parked draft
                    const el = e.currentTarget;
                    const onLastLine = !el.value.slice(el.selectionEnd ?? el.value.length).includes('\n');
                    if (onLastLine && histPosRef.current !== null) {
                      e.preventDefault();
                      recall('newer');
                    }
                  }
                }}
                onPaste={(e) => {
                  // a pasted picture (or file) goes the picked files' way
                  const pasted = filesOf(e.clipboardData);
                  if (!pasted.length) return;
                  e.preventDefault();
                  pasteFiles(e.currentTarget, pasted);
                }}
                placeholder={wordPlaceholder}
                aria-label="message"
                className="oz-ta"
                style={{ maxHeight: 96 }}
              />
            )}
            {/* discord-style rightmost key: mic (hold to talk) when empty,
                send as soon as there's something to send */}
            {input.trim() || attachments.length > 0 ? (
              <button
                onClick={sendText}
                aria-label="send"
                disabled={attachments.some((a) => !a.ref)}
                className={`oz-k ok ${attachments.some((a) => !a.ref) ? 'opacity-50' : ''}`}
              >
                <LineIcon name="send" size={16} />
              </button>
            ) : (
              <button
                {...micHoldHandlers}
                data-testid="composer-mic"
                aria-label="push to talk"
                data-voice={voiceNa ? 'unavailable' : undefined}
                className={`oz-k mic ${holding && micLive ? `heard ${pttCancelArm ? 'drop' : ''}` : ''} ${
                  voiceState === 'connecting' || voiceNa ? 'opacity-50' : ''
                }`}
              >
                {/* a quick TAP is the hands-free toggle (req 09-30), a hold
                    talks — the held mic glows amber: you are heard */}
                <LineIcon name="mic" size={16} />
              </button>
            )}
          </div>
        </>
      )}

      {/* what this session knows (G1) — read-only; the two actions land their
          texts in the composer (this session, or MAIN's) */}
      {ctxOpen && (
        <ContextSheet
          slug={slug}
          onClose={() => setCtxOpen(false)}
          onTellSession={() => {
            setCtxOpen(false);
            try {
              localStorage.setItem('oz-draft:' + slug, '[missing context] ');
            } catch {
              /* private mode */
            }
            setInput('[missing context] ');
            if (inputRef.current) inputRef.current.focus();
          }}
          onAskMain={() => {
            setCtxOpen(false);
            const to = MAIN_SLUG;
            void (async () => {
              const note = `[missing context] In "${slug}": I opened its context sheet and could not find what it needs — ask it for the missing piece.`;
              try {
                localStorage.setItem('oz-draft:' + to, note);
              } catch {
                /* private mode */
              }
              router.push(`/session/${to}`);
            })();
          }}
        />
      )}

      {/* the exact-words line — glyph + sentence for every voice state. The
          hands-free cycle is exposed for tests/diag as free-phase */}
      <p
        role="status"
        className="oz-phase"
        data-s={switchNote ? (switchNote.glyph === '×' ? 'drop' : 'heard') : tone}
        aria-label={switchNote ? `${switchNote.glyph} ${switchNote.text}` : words || undefined}
        {...(mode === 'free' ? { 'data-testid': 'free-phase', 'data-cycle': freeCycle } : {})}
      >
        {/* a voice switch (spec S1c/S5): what was heard and where it leads, for a few seconds */}
        {switchNote ? (
          <>
            <span className="g" aria-hidden>
              {switchNote.glyph}
            </span>
            <span data-testid="switch-note">{switchNote.text}</span>
          </>
        ) : mode === 'free' && offer ? (
          <>
            <span className="g" aria-hidden>
              ?
            </span>
            <span data-testid="send-offer">
              send? {offer.words} word{offer.words === 1 ? '' : 's'} · say yes, over, or tap
            </span>
          </>
        ) : null}
      </p>
    </main>
  );
}
