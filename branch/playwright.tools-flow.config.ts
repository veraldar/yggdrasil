import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** tools-survive-model-change 360 px mobile touch repro on the acc-tools-r1 twin rig
 *  (twin brain :4250 + this worktree's next start :8250 — never a live brain). */
const BASE = process.env.PW_BASE_URL || 'http://127.0.0.1:8250';

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /tools-survive-model-change\.spec\.ts/,
  use: {
    ...base.use,
    baseURL: BASE,
    serviceWorkers: 'block',
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(BASE).origin,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
            { name: 'theme', value: 'utopia' },
          ],
        },
      ],
    },
  },
  projects: [
    {
      name: 'android-360',
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
