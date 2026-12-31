import { defineConfig } from '@playwright/test';
import base from './playwright.paste-marker.config';

/** A session's id in a reply is a link to that session. The paste-marker rig (the app on its own port, every
 *  /api call answered by the spec): PM_APP_PORT, PM_START, PM_REUSE as there. SHOTS=<dir> keeps pictures. */
export default defineConfig({
  ...base,
  testMatch: /session-id-links\.spec\.ts/,
  outputDir: 'test-results/session-id-links',
});
