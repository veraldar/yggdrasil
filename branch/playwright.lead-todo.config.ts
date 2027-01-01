// A lead's to-do list in the app (e2e/lead-todo.spec.ts). Run by sim/lead-todo-rig.py test, which brings up the
// scratch brain and the app and says where they are (LT_STATE).
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: /lead-todo\.spec\.ts/,
  timeout: 150_000,
  expect: { timeout: 30_000 },
  workers: 1, // one brain, its lists change
  retries: 0,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
