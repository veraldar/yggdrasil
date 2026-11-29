import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** The 11-29 amendments against the REAL brain: a twin brain (sim/acceptance/twin-up.sh on the
 *  mock model, TWIN_BRAIN, default :4250), this tree's build on its own port in front of it (the
 *  sweep knobs set short), the flap proxy in front of that. Start the twin yourself. */
const APP_PORT = Number(process.env.TWIN_FIX_APP_PORT || 8293);
const PROXY_PORT = Number(process.env.TWIN_FIX_PROXY_PORT || 8292);
const BRAIN = process.env.TWIN_BRAIN || 'http://127.0.0.1:4250';
const APP = `http://127.0.0.1:${APP_PORT}`;
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;
process.env.SWFIX_PROXY = ORIGIN;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /twin-fixit\.spec\.ts/,
  timeout: 180_000,
  workers: 1,
  outputDir: 'test-results/twin-fixit',
  webServer: [
    {
      command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
      url: `${APP}/api/ping`,
      env: {
        OPENCODE_URL: BRAIN,
        ARTIFACTS_DIR: `${process.env.HOME}/.cache/fix-picture-replay/twin-artifacts`,
        ARTIFACTS_MAIN_DIR: '',
        BIFROST_AUTH: 'tailnet',
        YGG_FIX_SWEEP_MS: '0',
        YGG_FIX_ORPHAN_MS: '2000',
      },
      timeout: 90_000,
      reuseExistingServer: false,
    },
    {
      command: `node e2e/fixtures/flap-proxy.mjs`,
      url: `${ORIGIN}/__flap/log`,
      env: { PORT: String(PROXY_PORT), TARGET: APP },
      reuseExistingServer: false,
    },
  ],
  use: {
    ...base.use,
    baseURL: ORIGIN,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: ORIGIN,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
          ],
        },
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
