import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** e2e/tts-asked-twice.spec.ts: the BUILT app of this worktree (or SV_APP=<another built app dir, a
 *  COPY>, the A/B), its real service worker and pinned carrier over e2e/fixtures/pinned-box.ts. */
export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /tts-asked-twice\.spec\.ts/,
  timeout: 90_000,
  workers: 1,
  outputDir: 'test-results/tts-twice',
  use: {
    ...base.use,
    storageState: undefined,
    ignoreHTTPSErrors: true,
    launchOptions: {
      args: [
        '--ignore-certificate-errors', // a service worker registers only on a cert Chromium takes
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 780 } } }],
});
