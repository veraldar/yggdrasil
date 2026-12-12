'use client';

import { useEffect, useState } from 'react';
import {
  canAutoReload,
  formatBoundaryError,
  isChunkError,
  reportCrash,
} from '@/lib/chunk-recover';

export default function GlobalError({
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
    reportCrash('global-boundary', `${summary}${stack}`);
    if (isChunkError(error) && navigator.onLine !== false && canAutoReload(sessionStorage)) {
      setReloading(true);
      location.reload();
    }
  }, [error, summary]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          background: '#07080e',
          color: '#e5e9f0',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
        }}
      >
        <main
          data-testid="global-error-boundary"
          style={{
            width: '100%',
            maxWidth: '420px',
            border: '1px solid rgba(255,255,255,0.16)',
            background: '#0d1019',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <p style={{ margin: 0, fontSize: '13px', fontWeight: 600 }}>
            {reloading ? 'updating to the latest build…' : 'this page hit an error while loading'}
          </p>
          <p style={{ margin: 0, fontSize: '12px', color: '#9aa4b5', lineHeight: 1.5 }}>
            {reloading
              ? 'reloading once so your browser picks up the current version.'
              : 'if the app just updated while this tab was open, a reload picks up the current build.'}
          </p>
          <p
            style={{
              margin: 0,
              fontSize: '11px',
              color: '#7a8496',
              overflowWrap: 'anywhere',
            }}
          >
            {summary}
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '4px' }}>
            <button
              type="button"
              onClick={() => location.reload()}
              data-testid="error-reload"
              style={{
                padding: '8px 14px',
                border: '1px solid rgba(110,231,183,0.6)',
                background: 'rgba(110,231,183,0.12)',
                color: '#6ee7b7',
                fontFamily: 'inherit',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              reload
            </button>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: '8px 14px',
                border: '1px solid rgba(255,255,255,0.18)',
                background: 'transparent',
                color: '#cbd5e1',
                fontFamily: 'inherit',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              try again
            </button>
            <a
              href="/"
              style={{
                padding: '8px 14px',
                border: '1px solid rgba(255,255,255,0.18)',
                color: '#cbd5e1',
                textDecoration: 'none',
                fontSize: '12px',
              }}
            >
              home
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
