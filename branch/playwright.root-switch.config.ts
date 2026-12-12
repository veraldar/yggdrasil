import { defineConfig } from '@playwright/test';

/** SWITCH ROOTS BY VOICE (build B3): the phone's flow on a PRIVATE LiveKit (never the live one) —
 *  run through sim/acceptance/root-switch-app-e2e.sh, which starts that LiveKit and sets SV_LK_*:
 *    SV_APP=<app dir> SV_LK_URL=ws://127.0.0.1:17980 SV_LK_KEY=… SV_LK_SECRET=… \
 *      npx playwright test -c playwright.root-switch.config.ts
 *  One worker: the stand-in agents hold fixed identities in fixed rooms. */
export default defineConfig({
  testDir: './e2e',
  testMatch: 'root-switch.spec.ts',
  reporter: 'list',
  timeout: 120_000,
  workers: 1,
  use: { browserName: 'chromium' },
});
