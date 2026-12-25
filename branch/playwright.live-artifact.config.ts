import { existsSync } from 'fs';
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** Sealed live artifacts (feat/live-artifacts): hermetic — its own app (next start on APP_PORT), its own
 *  fake brain, its own artifacts dir, and a logging proxy in front (PROXY_PORT: the phone's address)
 *  that records every request the server is asked. Chromium and Firefox. Nothing live is touched. */
const APP_PORT = Number(process.env.LIVE_APP_PORT || 8281);
const PROXY_PORT = Number(process.env.LIVE_PROXY_PORT || 8282);
const FAKE_PORT = Number(process.env.LIVE_BRAIN_PORT || 4281);
const BRAIN = `http://127.0.0.1:${FAKE_PORT}`;
const TMP = process.env.E2E_LIVE_TMP || '/tmp/live-artifact-e2e';
process.env.E2E_ARTIFACTS_DIR ||= `${TMP}/artifacts`;
process.env.E2E_PROXY_LOG ||= `${TMP}/proxy.jsonl`;
process.env.E2E_LIVE_SHOTS ||= `${TMP}/shots`;
const baseURL = `http://127.0.0.1:${PROXY_PORT}`;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /artifact-live(-webrtc)?\.spec\.ts/,
  timeout: 120_000,
  outputDir: `${TMP}/results`,
  use: { ...base.use, baseURL, storageState: undefined, viewport: { width: 412, height: 780 } },
  // the WebRTC lock-out gate (artifact-live-webrtc.spec.ts) also runs on every extra Chromium build that is
  // installed (Playwright's bundle is 153; CHROMIUM_BINS = ':'-separated paths of others, default the system one)
  projects: [
    { name: 'chromium', testIgnore: /artifact-live-webrtc\.spec\.ts$/, use: { ...devices['Desktop Chrome'], viewport: { width: 412, height: 780 } } },
    { name: 'firefox', testIgnore: /artifact-live-webrtc\.spec\.ts$/, use: { ...devices['Desktop Firefox'], viewport: { width: 412, height: 780 } } },
    { name: 'webrtc-chromium-bundled', testMatch: /artifact-live-webrtc\.spec\.ts$/, use: { ...devices['Desktop Chrome'], viewport: { width: 412, height: 780 } } },
    { name: 'webrtc-firefox', testMatch: /artifact-live-webrtc\.spec\.ts$/, use: { ...devices['Desktop Firefox'], viewport: { width: 412, height: 780 } } },
    ...(process.env.CHROMIUM_BINS || '/usr/bin/chromium')
      .split(':')
      .filter((b) => b && existsSync(b))
      .map((b, i) => ({
        name: `webrtc-chromium-extra${i}`,
        testMatch: /artifact-live-webrtc\.spec\.ts$/,
        use: { ...devices['Desktop Chrome'], viewport: { width: 412, height: 780 }, launchOptions: { executablePath: b } },
      })),
  ],
  webServer: [
    {
      command: 'node e2e/fixtures/files-brain.mjs',
      url: `${BRAIN}/root`,
      env: { PORT: String(FAKE_PORT) },
      reuseExistingServer: false,
    },
    {
      command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${APP_PORT}/api/ping`,
      env: {
        OPENCODE_URL: BRAIN,
        ARTIFACTS_DIR: process.env.E2E_ARTIFACTS_DIR!,
        ARTIFACTS_MAIN_DIR: '',
        BIFROST_AUTH: 'tailnet',
      },
      timeout: 90_000,
      reuseExistingServer: false,
    },
    {
      command: 'node e2e/fixtures/log-proxy.mjs',
      url: `${baseURL}/api/ping`,
      env: {
        PORT: String(PROXY_PORT),
        TARGET: `http://127.0.0.1:${APP_PORT}`,
        LOG: process.env.E2E_PROXY_LOG!,
      },
      reuseExistingServer: false,
    },
  ],
});
