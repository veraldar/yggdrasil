// The app's real stall watchdog (branch/lib/oc-watchdog.ts) against a rig's brain, for cut-reply-e2e.py.
// Only its 30 s scan is made a 1 s one. Run in a folder of its own (the app keeps .diag in its cwd).
// env: OPENCODE_URL, OC_STALL_MS, YGG_DOOR_TOKEN. Prints each abort as it is sent.
import { registerHooks } from 'node:module';

const LIB = new URL('../branch/lib/', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'next/server') return next('next/server.js', ctx);
    if (spec.startsWith('@/lib/')) return next(`${LIB}${spec.slice(6)}.ts`, ctx);
    if (/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec) && ctx.parentURL?.startsWith(LIB)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
  load: (url, ctx, next) => next(url, url.endsWith('.json') ? { ...ctx, importAttributes: { type: 'json' } } : ctx),
});
const every = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...a) => every(fn, ms === 30_000 ? 1000 : ms, ...a);
const { ensureWatchdog } = await import(`${LIB}oc-watchdog.ts`);
ensureWatchdog();
every(() => {}, 1000); // its own timers do not keep the process up
