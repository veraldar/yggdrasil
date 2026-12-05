import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** middleware-body-race.spec.ts: a POST whose body is still coming in when the middleware is done
 *  (the trunk's pinned channel relays it in pieces) must reach its route whole. The spec starts its
 *  own `node server.mjs` (the entry the hub units run) of this worktree's build — no brain, no
 *  browser — and reads that server's log:
 *    (cd branch && npx next build) && npx playwright test -c playwright.body-race.config.ts
 *  E2E_BODYRACE_APP_DIR runs it against another app folder (A/B: a reflink copy of a release's
 *  app/, e.g. one before this fix). The suite default never sees this spec. */
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /middleware-body-race\.spec\.ts/,
  webServer: undefined,
});
