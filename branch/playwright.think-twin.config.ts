import { defineConfig } from '@playwright/test';

/** MAIN's thinking level on a twin (e2e/think-twin.spec.ts); sim/think-level/twin.sh starts the twin and runs it. */
export default defineConfig({
  testDir: './e2e',
  testMatch: /think-twin\.spec\.ts/,
  timeout: 900_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/think-twin',
  use: { baseURL: 'http://127.0.0.1:8250', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' },
});
