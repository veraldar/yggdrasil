/** The microphone of hands-free: on, or off with the reason. Off = the phone's mic is really off while
 *  hands-free stays on. The reason outlives a refresh, a reconnect and a jump to another session:
 *    'hand'  the owner turned it off (a tap on the bars with nothing said; the mute key on "new"):
 *            only their tap opens it again; leaving hands-free clears it
 *    'sent'  "classic" only: a turn was really sent ("over", or a tap on the bars with words). It opens
 *            by itself once nothing is left to wait for (the reply heard to its end, or none coming)
 *  Every change is decided here (`micStep`); the page only carries it out. Kept beside `oz-mode`, in
 *  the same browser storage. No imports: `node --test`. */
export type MicOff = null | 'hand' | 'sent';
export type MicConv = 'classic' | 'new';

export type MicEvent =
  /** a tap on the bars. `words` = words wait to be sent */
  | { kind: 'tap'; words: boolean }
  /** a turn is really on its way to the agent */
  | { kind: 'sent' }
  /** nothing is left to wait for: the reply ended or was stopped, none is coming, or the send came to nothing */
  | { kind: 'nothing-left' }
  /** the "classic | new" chip was flipped to `conv` */
  | { kind: 'conv' }
  /** hands-free begun or ended */
  | { kind: 'hands-free' };

/** what the page does besides keeping `off` */
export type MicAct = 'none' | 'send' | 'open' | 'shut';

export function micStep(conv: MicConv, off: MicOff, ev: MicEvent): { off: MicOff; act: MicAct } {
  const same = { off, act: 'none' as const };
  switch (ev.kind) {
    case 'tap':
      if (conv === 'new') return { off, act: 'send' }; // the bars send; the key mutes
      if (off) return { off: null, act: 'open' };
      if (ev.words) return { off: null, act: 'send' }; // it goes off once the send is on its way ('sent')
      return { off: 'hand', act: 'shut' };
    case 'sent':
      if (conv === 'new' || off) return same; // by hand stays by hand
      return { off: 'sent', act: 'shut' };
    case 'nothing-left':
      return off === 'sent' ? { off: null, act: 'open' } : same;
    case 'conv':
      // "new" never turns the mic off by itself: a sent one would have nothing to open it
      return conv === 'new' && off === 'sent' ? { off: null, act: 'open' } : same;
    case 'hands-free':
      return { off: null, act: 'none' };
  }
}

/** what the bars say a tap will do now */
export function barsLabel(conv: MicConv, off: MicOff, words: boolean): string {
  if (conv === 'classic') {
    if (off) return 'turn the mic on';
    if (!words) return 'turn the mic off';
  }
  return 'send what you said';
}

/** nothing of theirs is awaited: a short breath, so the next waiting reply starts first and the speaker's tail dies */
export const OPEN_AFTER_MS = 700;
/** a turn is out, yet nothing runs and nothing plays: no speech is coming */
export const DEAD_AFTER_MS = 15_000;

/** A mic turned off by a send: how long must it stay this quiet before it opens? null = not quiet. Only the
 *  sent turn's own reply holds it: once that wait is over, a run that is not theirs (a report, another session's)
 *  does not, however long it takes. */
export function openAfter(f: {
  /** the voice room is up and the transcript has been read */
  up: boolean;
  /** a reply is loading, playing, held or paused, or more of it is to come */
  speaking: boolean;
  /** a send is on its way: the agent has not answered it yet */
  committing: boolean;
  /** the sent turn's reply has not been said or given up on yet */
  owed: boolean;
  /** the strip shows the work (the cycle reads "processing") */
  processing: boolean;
  /** a run of this session is going */
  running: boolean;
}): number | null {
  if (!f.up || f.speaking || f.committing) return null;
  // (a run counts without the label too: after a refresh the label lags behind the run)
  if (!f.owed || !(f.processing || f.running)) return OPEN_AFTER_MS;
  return f.running ? null : DEAD_AFTER_MS;
}

/** The reply just said is not the answer to the turn they sent, so that one is still owed: the brain's own report
 *  (theirs may be queued behind it), or a reply that was already there when their turn went out (`sentAfter`, the
 *  newest reply's time then) and is only now heard to its end. */
export function notTheirReply(said: { time: number; autoReply?: boolean } | undefined, sentAfter: number): boolean {
  return !!said && (!!said.autoReply || said.time <= sentAfter);
}

export const MUTE_KEY = 'oz-mic-muted';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const local = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // private mode: the mute lives as long as the page
  }
};

export function savedMicOff(conv: MicConv, store: Store | null = local()): MicOff {
  try {
    const v = store?.getItem(MUTE_KEY);
    if (v === '1') return 'hand'; // what the mute key has always written
    return v === 'sent' && conv === 'classic' ? 'sent' : null;
  } catch {
    return null;
  }
}

export function saveMicOff(off: MicOff, store: Store | null = local()): void {
  try {
    if (off) store?.setItem(MUTE_KEY, off === 'hand' ? '1' : 'sent');
    else store?.removeItem(MUTE_KEY);
  } catch {
    /* private mode */
  }
}
