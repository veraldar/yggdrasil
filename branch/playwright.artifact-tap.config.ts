import { defineConfig, devices } from '@playwright/test';

/** A chat artifact link tapped through the trunk's edge — run by sim/artifact-tap-e2e.sh, which brings
 *  up the rig (the trunk ap as the public door, the bridge's edge gate, the app as hub-app runs it) in a
 *  private network namespace and hands the spec AT_DOOR / AT_BASE / AT_STATE / E2E_OC_URL. */
export default defineConfig({
  testDir: './e2e',
  testMatch: /artifact-tap\.spec\.ts/,
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/artifact-tap',
  use: { ignoreHTTPSErrors: true },
  projects: [{ name: 'pixel', use: { ...devices['Pixel 7'], ignoreHTTPSErrors: true } }],
});
