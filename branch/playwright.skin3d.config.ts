import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** The 3D skin (e2e/skin3d.spec.ts): this tree's real brain (e2e/fixtures/skin3d-brain.sh, BIN = its
 *  release build) and app (next start on :8271, after `npm run build`), WebGL2 on SwiftShader.
 *  SKIN3D_PACK = a skin pack description (pack.src.json) from the PRIVATE skin repo (the owner's art
 *  never enters this repo; for a stand-in, three-vrm's sample model); without it the pack tests skip.
 *    BIN=…/root/target/release/yggdrasil SKIN3D_PACK=…/pack.src.json npx playwright test -c playwright.skin3d.config.ts */
const APP_PORT = Number(process.env.SKIN3D_APP_PORT || 8271);
const BRAIN_PORT = Number(process.env.SKIN3D_BRAIN_PORT || 4271);
export const SKIN3D_BRAIN = `http://127.0.0.1:${BRAIN_PORT}`;
const baseURL = `http://127.0.0.1:${APP_PORT}`;
process.env.SKIN3D_BRAIN_URL = SKIN3D_BRAIN;

export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: /skin3d\.spec\.ts/,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: 'test-results/skin3d',
  webServer: [
    {
      command: 'bash e2e/fixtures/skin3d-brain.sh',
      url: `${SKIN3D_BRAIN}/root`,
      env: { PORT: String(BRAIN_PORT), BIN: process.env.BIN || '' },
      reuseExistingServer: false,
      stdout: 'pipe' as const,
      timeout: 60_000,
    },
    {
      command: `npx next start -p ${APP_PORT} -H 127.0.0.1`,
      url: `${baseURL}/api/ping`,
      env: { OPENCODE_URL: SKIN3D_BRAIN, BIFROST_AUTH: 'tailnet', ARTIFACTS_MAIN_DIR: '' },
      timeout: 90_000,
      reuseExistingServer: false,
    },
  ],
  use: {
    ...base.use,
    baseURL,
    launchOptions: {
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL).origin,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
          ],
        },
      ],
    },
  },
  projects: [{ name: 'pixel7', use: { ...devices['Pixel 7'] } }],
});
