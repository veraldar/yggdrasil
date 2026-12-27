import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** cross-site-write.spec.ts: a website open in a browser must not write to the app (R1227-1). The spec
 *  starts its own `node server.mjs` (tailnet mode, as :8447 runs) of this worktree's build, on a brain
 *  that is a fake inside the spec, and a second "website" of its own — never a real brain:
 *    (cd branch && npx next build) && npx playwright test -c playwright.cross-site.config.ts
 *  E2E_XSITE_APP_DIR runs it against another app folder (A/B: a reflink copy of a release's app/, e.g.
 *  one before this fix: the "website" tests are red there). The suite default never sees this spec. */
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /cross-site-write\.spec\.ts/,
  webServer: undefined,
  timeout: 30_000,
  use: {
    ...base.use,
    serviceWorkers: 'block',
    storageState: undefined,
    launchOptions: {
      // names for loopback: a page at a plain-http NAME gets no Sec-Fetch-* (not a secure context), so
      // app.test runs the Origin rule and 127.0.0.1 the Sec-Fetch-Site rule
      args: ['--host-resolver-rules=MAP *.test 127.0.0.1'],
    },
  },
});
