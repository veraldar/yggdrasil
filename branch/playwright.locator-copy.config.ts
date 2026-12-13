import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** Tap a message → its locator on the clipboard (wireframe 12-13). Fully
 *  hermetic: the app talks to nothing but this test's mocks (own Next app,
 *  OPENCODE_URL dead). Own port, own config. LOCATOR_REUSE=1 drives an app
 *  already up on the port. */
const APP_PORT = Number(process.env.LOCATOR_APP_PORT || 8292);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /locator-copy\.spec\.ts/,
  timeout: 90_000,
  outputDir: 'test-results/locator-copy',
  use: {
    ...base.use,
    baseURL: ORIGIN,
    // the page's /api calls must reach page.route: a service worker in control hides them
    serviceWorkers: 'block',
    storageState: {
      cookies: [],
      origins: [
        {
          origin: ORIGIN,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
          ],
        },
      ],
    },
  },
  webServer: {
    command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
    url: `${ORIGIN}/api/ping`,
    env: {
      OPENCODE_URL: 'http://127.0.0.1:1',
      BIFROST_AUTH: 'tailnet',
      ARTIFACTS_DIR: '/tmp/locator-copy-artifacts',
      ARTIFACTS_MAIN_DIR: '',
    },
    timeout: 90_000,
    reuseExistingServer: !!process.env.LOCATOR_REUSE,
  },
});
