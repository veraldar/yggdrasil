import { defineConfig } from '@playwright/test';

/** SESSION-VISIBILITY 11-30: "working…" for runs the page did not send + a run-events stream that
 *  survives a refused reconnect — the built app against an in-spec stand-in brain, nothing live:
 *    npx playwright test -c playwright.session-visibility.config.ts
 *  A/B against a release: SV_APP=<release>/app (a COPY — never run inside a live release dir). */
export default defineConfig({
  testDir: './e2e',
  testMatch: 'session-visibility.spec.ts',
  reporter: 'list',
  timeout: 90_000,
  use: { browserName: 'chromium' },
});
