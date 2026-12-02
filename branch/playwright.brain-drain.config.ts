import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/** brain-drain-send.spec.ts: the app's brain is a FAKE inside the spec (it drains, goes down,
 *  comes back on cue), so the app under test is its own `node server.mjs` (the entry the hub units
 *  run — its SIGTERM is under test too) of this worktree's build, OPENCODE_URL at that fake — never
 *  a real brain:
 *    (cd branch && npx next build) && npx playwright test -c playwright.brain-drain.config.ts
 *  E2E_DRAIN_APP_DIR runs the same spec against another app folder (A/B: a reflink copy of a
 *  release's app/, e.g. the one before this fix).
 *  OC_DRAIN_WAIT_MS=8000: the "drain that never ends" case gives up in seconds, not 3 min.
 *  The suite default never sees this spec. */
const PORT = Number(process.env.E2E_DRAIN_PORT || 8274);
export const FAKE_BRAIN_PORT = Number(process.env.E2E_FAKE_BRAIN_PORT || 4274);
export const APP_DIR = path.resolve(process.env.E2E_DRAIN_APP_DIR || __dirname);
const baseURL = `http://127.0.0.1:${PORT}`;
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: /brain-drain-send\.spec\.ts/,
  use: { ...base.use, baseURL },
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
      OC_DRAIN_WAIT_MS: '8000',
    },
  },
});
