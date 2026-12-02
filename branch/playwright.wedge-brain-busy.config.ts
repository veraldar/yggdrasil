import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** wedge-brain-busy.spec.ts: the app's brain is a FAKE inside the spec (it serves the 12-02 19:59
 *  transcript shapes and records every abort), so the app under test is its own `node server.mjs`
 *  of this worktree's build, OPENCODE_URL at that fake — never a real brain:
 *    (cd branch && npx next build) && npx playwright test -c playwright.wedge-brain-busy.config.ts
 *  E2E_WEDGE_APP_DIR runs the same spec against another app folder (A/B: a reflink COPY of a
 *  release's app/ — the app writes .oc-live.json/.oc-queue.json into its own folder).
 *  The suite default never sees this spec. */
const PORT = Number(process.env.E2E_WEDGE_PORT || 8276);
const FAKE_BRAIN_PORT = Number(process.env.E2E_FAKE_BRAIN_PORT || 4276);
const APP_DIR = path.resolve(process.env.E2E_WEDGE_APP_DIR || __dirname);
const baseURL = `http://127.0.0.1:${PORT}`;
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /wedge-brain-busy\.spec\.ts/,
  timeout: 90_000,
  workers: 1,
  outputDir: 'test-results/wedge-brain-busy',
  use: { ...base.use, baseURL, serviceWorkers: 'block' },
  webServer: {
    command: `node server.mjs`,
    cwd: APP_DIR,
    url: `${baseURL}/api/build`,
    reuseExistingServer: false, // a server from an older build must never answer for this one
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${FAKE_BRAIN_PORT}`,
      BIFROST_AUTH: 'tailnet',
    },
  },
});
