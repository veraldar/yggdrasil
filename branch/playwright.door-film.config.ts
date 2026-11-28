import { mkdirSync } from 'fs';
import os from 'os';
import path from 'path';
import { defineConfig } from '@playwright/test';

/** door-film-repro.spec: a devices-mode box on a LAN address (loopback = the console), a throwaway
 *  devices file — the built-ins (door-tree.html) served from this checkout's artifacts-builtin.
 *  Never the live services. */
const PORT = Number(process.env.AL_PORT || 18411);
const lanIp = () => {
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || [])
      if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('172.')) return i.address;
  return '';
};
const LAN = process.env.AL_LAN || lanIp();
const dir = process.env.AL_STATE || path.join(os.tmpdir(), `door-film-${process.pid}`);
mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
process.env.AL_LAN_URL = `http://${LAN}:${PORT}`;
process.env.AL_PORT = String(PORT);

export default defineConfig({
  testDir: './e2e',
  testMatch: /door-film-repro\.spec\.ts/,
  timeout: 120_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { viewport: { width: 360, height: 780 } },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'node server.mjs',
    url: `http://127.0.0.1:${PORT}/pair`,
    reuseExistingServer: false,
    timeout: 90_000,
    env: {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      NODE_ENV: 'production',
      BIFROST_AUTH: 'devices',
      BIFROST_DEVICES_FILE: path.join(dir, 'devices.json'),
      BIFROST_OBS: 'off',
      BIFROST_ADMIN_TOKEN: 'admin-door-film-test',
      BIFROST_PUBLIC_URL: `http://${LAN}:${PORT}`,
      OPENCODE_URL: 'http://127.0.0.1:9', // no brain: the artifact route needs none
      BIFROST_BRIDGE_URL: 'http://127.0.0.1:9',
      ARTIFACTS_DIR: path.join(dir, 'artifacts'),
      ARTIFACTS_MAIN_DIR: '',
      BIFROST_ACCESS_TTL_S: '30',
      BIFROST_RATE_BURST: '500',
      PORT: String(PORT),
      HOST: '0.0.0.0',
    },
  },
});
