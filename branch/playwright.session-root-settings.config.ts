import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** The settings of a session on another root (12-08 loki) on its own rig: sim/session-root-settings-e2e.sh
 *  starts two brains on the mock upstream (home on glm with every harness, loki on qwen with none), an
 *  app in devices mode against home, and seeds a device — never a live brain. A phone at 360 px. */
const BASE = process.env.PW_BASE_URL || 'http://127.0.0.1:18790';

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /session-root-settings\.spec\.ts/,
  use: {
    ...base.use,
    baseURL: BASE,
    serviceWorkers: 'block' as const,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(BASE).origin,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
          ],
        },
      ],
    },
  },
  projects: [
    { name: 'phone-360', use: { ...devices['Pixel 7'], viewport: { width: 360, height: 780 } } },
  ],
});
