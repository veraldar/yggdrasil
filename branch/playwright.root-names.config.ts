import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** A root's NAME in the URL (e2e/root-names.spec.ts) against a FAKE hub brain
 *  (e2e/root-names-brain.mjs) and this worktree's `next start` (run `npx next build` first). Nothing
 *  live is touched: ports 18611 (app) and 18612 (brain). The trunk's directory is
 *  e2e/root-names-trunk-state.json. */
const APP = Number(process.env.RN_APP_PORT || 18611);
const BRAIN = Number(process.env.RN_BRAIN_PORT || 18612);
const BASE = `http://127.0.0.1:${APP}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /root-names\.spec\.ts/,
  timeout: 90_000,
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
      command: `node e2e/root-names-brain.mjs ${BRAIN}`,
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
        BIFROST_DEVICES_FILE: '/tmp/rn-devices.json',
        BIFROST_TRUNK_STATE: `${process.cwd()}/e2e/root-names-trunk-state.json`,
        BIFROST_ROOTS_FILE: '/tmp/rn-roots.json',
        PORT: String(APP),
      },
    },
  ],
});
