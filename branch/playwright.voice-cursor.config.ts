import { defineConfig, devices } from '@playwright/test';

// The voice cursor at phone width (e2e/voice-cursor.spec.ts) on a TWIN whose app speaks through a fake
// framed door (sim/voice-marks/door.mjs) — never the live brain, never the Mac's :8001:
//   node sim/voice-marks/door.mjs 27741 &
//   TWIN_SPEACHES_URL=http://127.0.0.1:27741 TWIN_HARNESS=0 SIM_UPSTREAM_BASE_URL=<mock> sim/acceptance/twin-up.sh vc
//   PW_BASE_URL=http://127.0.0.1:8250 VC_DOOR=http://127.0.0.1:27741 npx playwright test -c playwright.voice-cursor.config.ts
const base = process.env.PW_BASE_URL || 'http://127.0.0.1:8250';

export default defineConfig({
  testDir: './e2e',
  testMatch: /voice-cursor\.spec\.ts/,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: base,
    serviceWorkers: 'block', // the app's /api calls stay visible to the spec
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(base).origin,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
            { name: 'bifrost-voice-test', value: '1' }, // the deck's e2e seam (lib/voice-test.ts)
            { name: 'oz-tts-rate', value: '1' },
          ],
        },
      ],
    },
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  // the phone: 360 px CSS wide, touch (devices['Desktop Chrome'] would win over a bare viewport)
  projects: [
    {
      name: 'phone',
      use: { ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    },
  ],
});
