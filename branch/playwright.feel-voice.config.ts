import { defineConfig, devices } from '@playwright/test';

// The feeling plan through a REAL voice turn on the root engine (e2e/feel-voice.spec.ts), at 360 px.
// Started by sim/feel-voice-e2e.sh: its own brain (YGG_VOICE=1), mock upstream, fake framed door, app.
const base = process.env.PW_BASE_URL || 'http://127.0.0.1:27763';

export default defineConfig({
  testDir: './e2e',
  // FV_MODE=face: what the app posts into a skin's stage, and the skin block's head row (e2e/skin-face.spec.ts)
  testMatch: process.env.FV_MODE === 'face' ? /skin-face\.spec\.ts/ : /feel-voice\.spec\.ts/,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: base,
    serviceWorkers: 'block',
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(base).origin,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
            { name: 'oz-tts-rate', value: '1' },
          ],
        },
      ],
    },
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  projects: [
    {
      name: 'phone',
      use: { ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    },
  ],
});
