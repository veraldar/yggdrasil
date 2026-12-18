import { defineConfig } from '@playwright/test';

/** DUPLEX 12-17: hands-free where nothing shuts the owner's mic — a private LiveKit (never the live
 *  one), run through sim/acceptance/duplex-e2e.sh (which starts it and sets SV_LK_*). */
export default defineConfig({
  testDir: './e2e',
  testMatch: 'duplex.spec.ts',
  reporter: 'list',
  timeout: 120_000,
  use: { browserName: 'chromium' },
});
