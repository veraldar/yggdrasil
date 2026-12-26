'use client';

/** Hands-free with a figure (owner 12-26 18:30, "build hand free B"): the figure stands in place of the messages, and one line under it
 *  says what was heard or what is said. While a reply is made or spoken the line opens the speech card (pause, seek, speed, stop):
 *  the page shows it only on that tap. While MAIN works, its cancel stands at the line's end, as in the transcript. */
import { StopSquare } from '@/components/line-icon';
import { SpeechCaption } from '@/components/speech-caption';
import { oneLine } from '@/lib/one-line';

export type LineMsg = { role: string; text: string };

export function FreeLine({
  phase,
  msg,
  working,
  words,
  onCard,
  onCancel,
}: {
  /** the speech deck's phase */
  phase: string;
  /** the newest message of this hands-free stretch */
  msg: LineMsg | null;
  /** seconds MAIN has been at it; null = it is not working */
  working: number | null;
  /** the skin's own words; not its "heard": that one speaks to somebody who holds the mic ("go on", "i hear you") */
  words: { working: string; cancel: string; synth: string };
  onCard: () => void;
  onCancel: () => void;
}) {
  if (phase !== 'idle')
    return (
      <button
        type="button"
        className="oz-freeline card"
        data-testid="free-line"
        data-say={phase === 'loading' ? 'synth' : 'reply'}
        aria-label="show the speech controls"
        onClick={onCard}
      >
        {phase === 'loading' ? (
          <span className="oz-tdots" role="status" aria-label={words.synth}>
            <i />
            <i />
            <i />
          </span>
        ) : (
          <SpeechCaption />
        )}
      </button>
    );
  const text = msg ? oneLine(msg.text) : '';
  if (working === null && !text) return null;
  return (
    <div
      className="oz-freeline"
      data-testid="free-line"
      data-say={working !== null ? 'work' : msg?.role}
    >
      <span className="w" role="status">
        <b className={working !== null ? 'oz-breathe on' : undefined} aria-hidden="true">
          ●
        </b>{' '}
        {text ? (
          <>
            {msg?.role === 'user' ? 'heard' : 'said'}: “{text}”
          </>
        ) : (
          words.working
        )}
      </span>
      {working !== null && (
        <>
          <span className="s">{working}s</span>
          <button type="button" className="oz-k sm" aria-label={words.cancel} onClick={onCancel}>
            <StopSquare size={8} />
          </button>
        </>
      )}
    </div>
  );
}
