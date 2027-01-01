import { defineConfig, devices } from '@playwright/test';

/** Comments on an artifact page (e2e/artifact-comments.spec.ts, e2e/artifact-comment-links.spec.ts), on a twin:
 *    TWIN_ARTIFACTS_DIR=<dir> sim/acceptance/twin-up.sh <run>
 *    AC_ARTIFACTS=<dir> npx playwright test -c playwright.artifact-comments.config.ts */
export default defineConfig({
  testDir: './e2e',
  testMatch: /artifact-comment(s|-links)\.spec\.ts/,
  timeout: 90_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/artifact-comments',
  use: { baseURL: process.env.PW_BASE_URL || 'http://127.0.0.1:8250' },
  // the phone's size without isMobile: that gives a sandboxed frame a 980 px layout of its own
  projects: [
    {
      name: 'phone',
      use: {
        ...devices['Pixel 7'],
        isMobile: false,
        hasTouch: true,
        viewport: { width: 360, height: 780 },
      },
    },
  ],
});
