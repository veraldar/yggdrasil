import { defineConfig } from '@playwright/test';

/** The trunk page's device + computer cards at 320–800 px against an own trunk build:
 *  PW_TRUNK_BIN=../trunk/target/release/trunk npx playwright test -c playwright.trunk-card.config.ts */
export default defineConfig({
  testDir: './e2e',
  testMatch: /trunk-device-card\.spec\.ts/,
  timeout: 180_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/trunk-card',
});
