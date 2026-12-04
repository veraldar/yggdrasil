// harness/build.mjs — transpile the skin modules (lib/skin/*.ts + lib/mood-tags.ts) to plain ES modules in dist/.
// No esbuild here: TypeScript's own transpileModule (no type-check, no bundling; imports are rewritten).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const lib = path.resolve(here, '../branch/lib');
const ts = createRequire(path.join(lib, '../package.json'))('typescript');
const files = { 'mood-queue': 'skin/mood-queue.ts', 'mood-sources': 'skin/mood-sources.ts', 'mood-tags': 'mood-tags.ts' };
fs.mkdirSync(path.join(here, 'dist'), { recursive: true });
for (const [name, rel] of Object.entries(files)) {
  let js = ts.transpileModule(fs.readFileSync(path.join(lib, rel), 'utf8'), { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText;
  js = js.replace(/(['"])\.\.?\/(mood-\w+)\1/g, '$1./$2.js$1');
  fs.writeFileSync(path.join(here, 'dist', name + '.js'), js);
}
console.log('built', Object.keys(files).join(', '));
