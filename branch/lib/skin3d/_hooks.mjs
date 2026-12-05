// Test helper: lets node --test import this folder's .ts files with extensionless relative imports.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[mc]?[jt]sx?$/.test(spec)) {
      try {
        return next(`${spec}.ts`, ctx);
      } catch {
        /* not a .ts sibling: resolve as written */
      }
    }
    return next(spec, ctx);
  },
});
