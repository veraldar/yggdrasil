import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** Role-page pickers (12-11): the model picker and the add-fallback picker are the
 *  session-settings picker idiom — verified at 360 px against the dev server :3620
 *  with every /api/* route-mocked (no brain). */
const BASE = process.env.PW_BASE_URL || 'http://127.0.0.1:3620';

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /role-pickers\.spec\.ts/,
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
