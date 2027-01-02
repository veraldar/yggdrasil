import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** Settings v2 at 390 px against a FAKE hub brain (e2e/settings-v2-brain.mjs) and this worktree's
 *  `next start` (run `npx next build` first). Nothing live is touched: ports 18601 (app) and 18602
 *  (brain). Shots: PW_SHOTS=<dir>. */
const APP = Number(process.env.SV2_APP_PORT || 18601);
const BRAIN = Number(process.env.SV2_BRAIN_PORT || 18602);
const BASE = `http://127.0.0.1:${APP}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /settings-v2\.spec\.ts/,
  timeout: 120_000,
  use: {
    ...base.use,
    baseURL: BASE,
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
    isMobile: false,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: BASE,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
            { name: 'theme', value: 'utopia' },
          ],
        },
      ],
    },
  },
  projects: [{ name: 'phone-390', use: { viewport: { width: 390, height: 844 } } }],
  webServer: [
    {
      command: `node e2e/settings-v2-brain.mjs ${BRAIN}`,
      url: `http://127.0.0.1:${BRAIN}/__log`,
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: `npx next start -p ${APP}`,
      url: `${BASE}/api/ping`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        OPENCODE_URL: `http://127.0.0.1:${BRAIN}`,
        BIFROST_AUTH: 'tailnet',
        BIFROST_DEVICES_FILE: '/tmp/sv2-devices.json',
        PORT: String(APP),
        // the fake brain answers as the speech server too; the rest is what a home's app env says of its voices
        SPEACHES_URL: `http://127.0.0.1:${BRAIN}/v1`,
        TTS_VOICE_FR: 'elise',
        TTS_MODEL_FR: 'mlx-community/Qwen3-TTS-12Hz-1.7B-Elise',
        STT_MODEL: 'mlx-community/Qwen3-ASR-1.7B-8bit',
        STT_MODEL_ROOMS: 'main-hub=cohere-2-nano',
      },
    },
  ],
});
