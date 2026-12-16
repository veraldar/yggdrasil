import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** Pasted pictures leave `[image N]` in the draft and show inline in the sent bubble. Hermetic:
 *  the app on its own port, every /api call answered by the spec. PM_REUSE=1 drives an app
 *  already up on the port; PM_START="next start" serves a build instead of next dev. */
const APP_PORT = Number(process.env.PM_APP_PORT || 8296);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /paste-marker\.spec\.ts/,
  timeout: 120_000,
  outputDir: 'test-results/paste-marker',
  use: {
    ...base.use,
    baseURL: ORIGIN,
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
    command: `npx ${process.env.PM_START || 'next dev'} -p ${APP_PORT} -H 127.0.0.1`,
    url: `${ORIGIN}/api/ping`,
    env: {
      OPENCODE_URL: 'http://127.0.0.1:1',
      BIFROST_AUTH: 'tailnet',
      ARTIFACTS_DIR: '/tmp/paste-marker-artifacts',
      ARTIFACTS_MAIN_DIR: '',
    },
    timeout: 180_000,
    reuseExistingServer: !!process.env.PM_REUSE,
  },
});
