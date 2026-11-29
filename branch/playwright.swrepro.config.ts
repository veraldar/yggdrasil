import { existsSync } from 'fs';
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** The 11-29 10:01 live repro, honest: the app's REAL service worker on a real browser, a
 *  pinned-carrier page that cannot carry (the flap), and a door in front of the app that kills
 *  connections, loses answers and answers "503 pin-reconnecting" on demand
 *  (e2e/fixtures/flap-proxy.mjs). The brain is the package-2 stand-in (fresh per run; the 1 MB
 *  cap arms the refused-upload case).
 *
 *  A/B against another build (the pre-fix release must FAIL here — that is the point):
 *    SWFIX_APP_URL=http://127.0.0.1:8282 SWFIX_BRAIN_URL=http://127.0.0.1:4262 \
 *      npx playwright test --config=playwright.swrepro.config.ts
 *  (that app must already run against that brain). */
const APP_PORT = Number(process.env.SWFIX_APP_PORT || 8280);
const PROXY_PORT = Number(process.env.SWFIX_PROXY_PORT || 8281);
const BRAIN_PORT = Number(process.env.SWFIX_BRAIN_PORT || 4263);
const APP = process.env.SWFIX_APP_URL || `http://127.0.0.1:${APP_PORT}`;
const BRAIN = process.env.SWFIX_BRAIN_URL || `http://127.0.0.1:${BRAIN_PORT}`;
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;
// yesterday's build for the update spec (d): a reflink COPY of a release's app folder — never the
// release folder itself (the app writes .diag/ and .oc-*.json into its working directory)
const CACHE = `${process.env.HOME}/.cache/fix-picture-replay`;
const OLD_APP_DIR = process.env.SWFIX_OLD_APP_DIR || `${CACHE}/old-app-2311`;
const OLD_PORT = Number(process.env.SWFIX_OLD_APP_PORT || 8284);
const HAS_OLD = !process.env.SWFIX_APP_URL && existsSync(`${OLD_APP_DIR}/server.mjs`);
process.env.E2E_OC_URL = BRAIN;
process.env.SWFIX_PROXY = ORIGIN;
process.env.SWFIX_APP = APP;
if (HAS_OLD) process.env.SWFIX_OLD_APP = `http://127.0.0.1:${OLD_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /sw-repro\.spec\.ts/,
  timeout: 180_000,
  workers: 1,
  outputDir: 'test-results/swrepro',
  webServer: [
    ...(process.env.SWFIX_BRAIN_URL
      ? []
      : [
          {
            command: `node e2e/fixtures/files-brain.mjs`,
            url: `${BRAIN}/session`,
            env: { PORT: String(BRAIN_PORT), YGG_FILE_MAX_MB: '1' },
            reuseExistingServer: false,
          },
        ]),
    ...(process.env.SWFIX_APP_URL
      ? []
      : [
          {
            command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
            url: `${APP}/api/ping`,
            env: {
              OPENCODE_URL: BRAIN,
              ARTIFACTS_DIR: `${CACHE}/home-artifacts`,
              ARTIFACTS_MAIN_DIR: '',
              BIFROST_AUTH: 'tailnet',
              YGG_FIX_SWEEP_MS: '0',
            },
            timeout: 90_000,
            reuseExistingServer: false,
          },
        ]),
    ...(HAS_OLD
      ? [
          {
            command: `node server.mjs`,
            cwd: OLD_APP_DIR,
            url: `http://127.0.0.1:${OLD_PORT}/api/ping`,
            env: {
              PORT: String(OLD_PORT),
              HOST: '127.0.0.1',
              OPENCODE_URL: BRAIN,
              ARTIFACTS_DIR: `${CACHE}/home-artifacts`,
              ARTIFACTS_MAIN_DIR: '',
              BIFROST_AUTH: 'tailnet',
            },
            timeout: 90_000,
            reuseExistingServer: false,
          },
        ]
      : []),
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
