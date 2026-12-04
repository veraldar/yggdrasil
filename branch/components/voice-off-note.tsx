'use client';

import { useState } from 'react';
import { VOICE_FIX_NOTE, VOICE_OFF_NOTE, voiceOff } from '@/lib/voice-token';

/** "voice isn't set up" — said once, with the one way out: when voice is simply not installed on the
 *  computer, the command that installs it (with a copy button). Never a dead mic with no word. */
export function VoiceOffNote({
  lang,
  className = '',
  testId = 'voice-off-note',
}: {
  lang: 'en' | 'fr';
  className?: string;
  testId?: string;
}) {
  const fix = voiceOff()?.fix || '';
  const [copied, setCopied] = useState(false);
  return (
    <div className={className} data-testid={testId} role="status">
      <p className="sub" data-testid="first-voice-na">
        {VOICE_OFF_NOTE[lang]}
      </p>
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
