'use client';

import { useEffect, useState } from 'react';
import {
  canAutoReload,
  formatBoundaryError,
  isChunkError,
  reportCrash,
} from '@/lib/chunk-recover';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [reloading, setReloading] = useState(false);
  const summary = formatBoundaryError(error);

  useEffect(() => {
    const stack = error?.stack ? ` | ${error.stack.split('\n').slice(0, 3).join(' ')}` : '';
    reportCrash('boundary', `${summary}${stack}`);
    if (isChunkError(error) && navigator.onLine !== false && canAutoReload(sessionStorage)) {
      setReloading(true);
      location.reload();
    }
  }, [error, summary]);

  return (
    <main
      data-testid="error-boundary"
      className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-4 py-8"
    >
      <div className="oz-box flex flex-col gap-3 p-4">
        <p className="text-[13px] font-semibold text-[var(--oz-text)]">
          {reloading ? 'updating to the latest build…' : 'this page hit an error while loading'}
        </p>
        <p className="text-[12px] text-[var(--oz-dim)]">
          {reloading
            ? 'reloading once so your browser picks up the current version.'
            : 'if the app just updated while this tab was open, a reload picks up the current build.'}
        </p>
        <p className="break-words text-[11px] text-[var(--oz-dim)] opacity-80">{summary}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => location.reload()}
            className="oz-k ok"
            data-testid="error-reload"
          >
            reload
          </button>
          <button type="button" onClick={() => reset()} className="oz-k">
            try again
          </button>
          <a href="/" className="oz-k">
            home
          </a>
        </div>
      </div>
    </main>
  );
}
