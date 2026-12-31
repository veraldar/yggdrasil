import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** e2e/no-channel.spec.ts: the built app (npm run build first) behind a trunk's door whose pinned channel never opens.
 *  HUBOPEN_APP_URL=<url> runs the same checks against an app that is already up (the build before the fix). */
const APP_PORT = Number(process.env.HUBOPEN_APP_PORT || 18740);
const BRAIN_PORT = Number(process.env.HUBOPEN_BRAIN_PORT || 18741);
const APP = process.env.HUBOPEN_APP_URL || `http://127.0.0.1:${APP_PORT}`;
process.env.HUBOPEN_APP = APP;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /no-channel\.spec\.ts/,
  timeout: 90_000,
  outputDir: 'test-results/no-channel',
  webServer: process.env.HUBOPEN_APP_URL
    ? []
    : [
        {
          command: 'node e2e/fixtures/files-brain.mjs',
          url: `http://127.0.0.1:${BRAIN_PORT}/session`,
          env: { PORT: String(BRAIN_PORT) },
          reuseExistingServer: false,
        },
        {
          command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
          url: `${APP}/api/ping`,
          env: {
            OPENCODE_URL: `http://127.0.0.1:${BRAIN_PORT}`,
            ARTIFACTS_DIR: 'test-results/no-channel-artifacts',
            ARTIFACTS_MAIN_DIR: '',
            BIFROST_AUTH: 'tailnet',
          },
          timeout: 90_000,
          reuseExistingServer: false,
        },
      ],
  use: { ...base.use, baseURL: APP, storageState: undefined },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
