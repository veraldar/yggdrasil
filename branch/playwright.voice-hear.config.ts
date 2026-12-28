import { defineConfig } from '@playwright/test';
import base from './playwright.settings-v2.config';

/** "hear it" on the settings page waits visibly (e2e/voice-hear.spec.ts): the settings-v2 rig (fake hub brain, this worktree's
 *  `next start`), the voices and the speech answered by the test itself. No live service, no speech server. */
export default defineConfig({
  ...base,
  testMatch: /voice-hear\.spec\.ts/,
  use: { ...base.use, launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } },
});
