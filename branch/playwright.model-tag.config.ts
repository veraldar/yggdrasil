import { defineConfig } from '@playwright/test';
import base from './playwright.settings-v2.config';

/** The model tag at 390 px: the settings-v2 rig (fake brain, this worktree's `next start`), the
 *  session list and tree answered by the spec. Shots: PW_SHOTS=<dir>. */
export default defineConfig({ ...base, testMatch: /model-tag\.spec\.ts/ });
