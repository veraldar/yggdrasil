import { defineConfig } from '@playwright/test';
import base from './playwright.permissions.config';

/** permissions-real.spec.ts: the app half on real brains built with permissions (two of them and
 *  trunk-like doors, all started by the spec, never a live unit):
 *    (cd root && cargo build) && (cd branch && npx next build) &&
 *    E2E_PERMS_BRAIN_BIN=$PWD/../root/target/debug/yggdrasil \
 *      ../scripts/heavy.sh -n perms-real npx playwright test -c playwright.permissions-real.config.ts
 *  E2E_PERMS_OLD_BIN=<an older brain> also runs the "needs an update" test. */
export default defineConfig({ ...base, testMatch: /permissions-real\.spec\.ts/, timeout: 120_000 });
