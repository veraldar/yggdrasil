'use client';

import { useState } from 'react';
import { LineIcon } from '@/components/line-icon';
import { VOICE_FIX_NOTE, VOICE_OFF_NOTE, voiceOff } from '@/lib/voice-token';

/** "voice isn't set up" — said once, with the one way out: when voice is simply not installed on the
 *  computer, the command that installs it (with a copy button). Never a dead mic with no word. */
export function VoiceOffNote({
  lang,
  className = '',
  testId = 'voice-off-note',
  onDismiss,
}: {
  lang: 'en' | 'fr';
  className?: string;
  testId?: string;
  onDismiss?: () => void;
}) {
  const fix = voiceOff()?.fix || '';
  const [copied, setCopied] = useState(false);
  return (
    <div className={className} data-testid={testId} role="status">
      <div className="flex items-start justify-between gap-2">
        <p className="sub text-[var(--oz-text)]" data-testid="first-voice-na">
          {VOICE_OFF_NOTE[lang]}
        </p>
        {onDismiss && (
          <button
            type="button"
            aria-label="dismiss"
            onClick={onDismiss}
            className="shrink-0 p-0.5 text-[var(--oz-dim)] hover:text-[var(--oz-text)]"
          >
            <LineIcon name="close" size={11} />
          </button>
        )}
      </div>
      {fix && (
        <>
          <p className="sub" data-testid="voice-fix-lead">
            {VOICE_FIX_NOTE[lang]}
          </p>
          <div className="flex items-center gap-1.5">
            <code
              data-testid="voice-fix-cmd"
              className="min-w-0 flex-1 overflow-x-auto border border-[var(--oz-border)] bg-[var(--oz-bg)] px-2 py-1 text-[11px] whitespace-nowrap text-[var(--oz-text)]"
            >
              {fix}
            </code>
            <button
              type="button"
              data-testid="voice-fix-copy"
              className="oz-k sm shrink-0"
              onClick={() => {
                void navigator.clipboard?.writeText(fix).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2_000);
                });
              }}
            >
              {copied ? 'copied' : 'copy'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
