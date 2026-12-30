import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** permissions.spec.ts: permissions between roots + incognito in the app. The spec starts its own
 *  `node server.mjs` (tailnet mode) of this worktree's build on a fake brain that follows the
 *  contract (e2e/perms-brain.mjs) — never a real brain or a live port:
 *    (cd branch && npx next build) && npx playwright test -c playwright.permissions.config.ts
 *  E2E_PERMS_APP_DIR runs it against another app folder (A/B: a build without the feature, or with
 *  one rule taken out, must be red). PERMS_SHOTS=<dir> also writes the screenshots. */
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /permissions\.spec\.ts/,
  webServer: undefined,
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  use: {
    ...base.use,
    serviceWorkers: 'block',
    storageState: undefined,
    viewport: { width: 390, height: 844 },
  },
  projects: [{ name: 'chromium', use: {} }],
});
