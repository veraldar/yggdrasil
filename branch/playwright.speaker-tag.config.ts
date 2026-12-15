import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** The speaker tags wear the theme (R10, D15). Fully hermetic: the built app on its own port,
 *  every /api call the pages make answered by the spec's own routes. TAG_REUSE=1 drives an app
 *  already up on the port. */
const APP_PORT = Number(process.env.TAG_APP_PORT || 8294);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /speaker-tag\.spec\.ts/,
  timeout: 90_000,
  outputDir: 'test-results/speaker-tag',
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
      ARTIFACTS_DIR: '/tmp/speaker-tag-artifacts',
      ARTIFACTS_MAIN_DIR: '',
    },
    timeout: 90_000,
    reuseExistingServer: !!process.env.TAG_REUSE,
  },
});
