import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** The "fix this" button: a send/upload fails, the button must hand the fresh
 *  fix session the failing turn's text and its file(s) (the owner's 11-28
 *  report — the button once produced an EMPTY session). Fully hermetic: the
 *  app talks to nothing but this test's mocks. Own port, own config. */
const APP_PORT = Number(process.env.FIXIT_APP_PORT || 8278);

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /fix-it-session\.spec\.ts/,
  timeout: 120_000,
  outputDir: 'test-results/fixit',
  use: {
    ...base.use,
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://127.0.0.1:${APP_PORT}`,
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
    url: `http://127.0.0.1:${APP_PORT}/api/ping`,
    env: { OPENCODE_URL: 'http://127.0.0.1:1', BIFROST_AUTH: 'tailnet', ARTIFACTS_DIR: '/tmp/fixit-artifacts', ARTIFACTS_MAIN_DIR: '' },
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
