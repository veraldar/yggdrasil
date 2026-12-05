import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** The five storyboard scenes of live artifacts (artifact-live-storyboard.html), phone shape, in the
 *  real app: own app (next start), fake brain with a second root ("lab") whose artifacts are on disk. */
const APP = Number(process.env.SC_APP_PORT || 8291);
const FAKE = Number(process.env.SC_BRAIN_PORT || 4291);
const BRAIN = `http://127.0.0.1:${FAKE}`;
const TMP = process.env.E2E_SCENES_TMP || '/tmp/live-scenes-e2e';
process.env.E2E_ARTIFACTS_DIR ||= `${TMP}/artifacts`;
process.env.E2E_LAB_ARTIFACTS ||= `${TMP}/lab`;
process.env.E2E_OC_URL ||= BRAIN;
process.env.E2E_LIVE_SHOTS ||= `${TMP}/shots`;
const baseURL = `http://127.0.0.1:${APP}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /artifact-live-scenes\.spec\.ts/,
  timeout: 120_000,
  outputDir: `${TMP}/results`,
  use: {
    ...base.use,
    baseURL,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: baseURL,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
          ],
        },
      ],
    },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Pixel 7'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 412, height: 780 } } },
  ],
  webServer: [
    {
      command: 'node e2e/fixtures/files-brain.mjs',
      url: `${BRAIN}/root`,
      env: { PORT: String(FAKE), FAKE_LAB_NAME: 'lab', FAKE_LAB_ARTIFACTS: process.env.E2E_LAB_ARTIFACTS! },
      reuseExistingServer: false,
    },
    {
      command: `npx next start -p ${APP} -H 127.0.0.1`,
      url: `${baseURL}/api/ping`,
      env: {
        OPENCODE_URL: BRAIN,
        ARTIFACTS_DIR: process.env.E2E_ARTIFACTS_DIR!,
        ARTIFACTS_MAIN_DIR: '',
        BIFROST_AUTH: 'tailnet',
      },
      timeout: 90_000,
      reuseExistingServer: false,
    },
  ],
});
