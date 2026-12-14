import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** The owner's 12-09 report: on a root whose voice is not installed, a mic tap or hold must show
 *  "voice isn't set up" with the install command and a copy button AT ONCE — not only after
 *  asking the agent. Fully hermetic: the built app on its own port, every /api call the page
 *  makes answered by the spec's own routes (nothing live is touched). */
const APP_PORT = Number(process.env.MIC_BANNER_APP_PORT || 8291);

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /mic-banner\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 5_000 },
  outputDir: 'test-results/mic-banner',
  use: {
    ...base.use,
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    storageState: undefined,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${APP_PORT}/api/ping`,
    env: { OPENCODE_URL: 'http://127.0.0.1:1', BIFROST_AUTH: 'tailnet' },
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
