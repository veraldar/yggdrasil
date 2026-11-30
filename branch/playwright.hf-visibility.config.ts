import { defineConfig } from '@playwright/test';

/** HANDS-FREE VISIBILITY 11-30: the page in hands-free on a PRIVATE LiveKit (never the live one) —
 *  run through sim/acceptance/visibility-e2e.sh, which starts that LiveKit and sets SV_LK_*:
 *    SV_APP=<app dir> SV_LK_URL=ws://127.0.0.1:17880 SV_LK_KEY=… SV_LK_SECRET=… \
 *      npx playwright test -c playwright.hf-visibility.config.ts */
export default defineConfig({
  testDir: './e2e',
  testMatch: 'hf-visibility.spec.ts',
  reporter: 'list',
  timeout: 120_000,
  use: { browserName: 'chromium' },
});
