import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** MAIN's transcript hides session activity by default (owner 12-02, the 19:04 "(← ljoolq
 *  friction forensics)" leak). Fully hermetic: the app talks to nothing but this test's mocks.
 *  Own port, own config. NOISE_REUSE=1 drives an app already up on the port. */
const APP_PORT = Number(process.env.NOISE_APP_PORT || 8291);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /session-noise\.spec\.ts/,
  timeout: 90_000,
  outputDir: 'test-results/session-noise',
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
    env: { OPENCODE_URL: 'http://127.0.0.1:1', BIFROST_AUTH: 'tailnet', ARTIFACTS_DIR: '/tmp/session-noise-artifacts', ARTIFACTS_MAIN_DIR: '' },
    timeout: 90_000,
    reuseExistingServer: !!process.env.NOISE_REUSE,
  },
});
