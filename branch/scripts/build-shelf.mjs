// Builds the vetted library shelf (public/shelf/*.js) and prints the fingerprints that go into
// lib/artifact-shelf.ts. A sealed *.live.html page loads these by integrity hash, from the app's
// own origin (see lib/live-artifact.ts). Run only when a library version is bumped, reviewed:
//   NODE_PATH_DIR=<dir with node_modules/three@0.186.0 + @pixiv/three-vrm@3.6.1> ESBUILD=<esbuild bin> \
//     node scripts/build-shelf.mjs
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'public', 'shelf');
const nm = path.join(process.env.NODE_PATH_DIR || path.join(here, '..'), 'node_modules');
const esbuild = process.env.ESBUILD || 'esbuild';
const want = { three: '0.186.0', '@pixiv/three-vrm': '3.6.1' };
for (const [p, v] of Object.entries(want)) {
  const got = JSON.parse(readFileSync(path.join(nm, p, 'package.json'), 'utf8')).version;
  if (got !== v) throw new Error(`${p} is ${got}, the shelf pins ${v}`);
}
const tmp = mkdtempSync(path.join(tmpdir(), 'shelf-'));
mkdirSync(out, { recursive: true });
const threeEntry = path.join(tmp, 'three-entry.mjs');
writeFileSync(
  threeEntry,
  `export * from 'three';
export { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
export { OrbitControls } from 'three/addons/controls/OrbitControls.js';
export { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
`
);
const vrmEntry = path.join(tmp, 'vrm-entry.mjs');
writeFileSync(vrmEntry, `export * from '@pixiv/three-vrm';\n`);
// three-vrm takes THREE from the page's global (the shelf's three file), so there is one three
const plugin = path.join(tmp, 'plugin.mjs');
writeFileSync(
  plugin,
  `export default { name: 'three-global', setup(b) {
  b.onResolve({ filter: /^three$/ }, () => ({ path: 'three', namespace: 'g' }));
  b.onLoad({ filter: /.*/, namespace: 'g' }, () => ({ contents: 'module.exports = globalThis.THREE', loader: 'js' }));
} };`
);
const run = (entry, file, globalName, extra = []) =>
  execFileSync(
    esbuild,
    [entry, '--bundle', '--minify', '--format=iife', `--global-name=${globalName}`, '--legal-comments=none',
     '--target=es2020', `--outfile=${path.join(out, file)}`, ...extra],
    { env: { ...process.env, NODE_PATH: nm }, stdio: 'inherit' }
  );
run(threeEntry, 'three-0.186.0.js', 'THREE', [`--alias:three=${path.join(nm, 'three')}`, `--alias:three/addons=${path.join(nm, 'three/examples/jsm')}`]);
// the vrm bundle: esbuild plugins need the JS API, so use a tiny driver
const driver = path.join(tmp, 'drv.mjs');
writeFileSync(
  driver,
  `import { createRequire } from 'node:module';
const { build } = createRequire(import.meta.url)(${JSON.stringify(path.join(path.dirname(realpathSync(esbuild)), '..', 'lib', 'main.js'))});
import plugin from ${JSON.stringify(plugin)};
await build({ entryPoints: [${JSON.stringify(vrmEntry)}], bundle: true, minify: true, format: 'iife',
  globalName: 'THREE_VRM', legalComments: 'none', target: 'es2020', nodePaths: [${JSON.stringify(nm)}],
  plugins: [plugin], outfile: ${JSON.stringify(path.join(out, 'three-vrm-3.6.1.js'))} });
`
);
execFileSync('node', [driver], { stdio: 'inherit' });
for (const f of ['three-0.186.0.js', 'three-vrm-3.6.1.js']) {
  const b = readFileSync(path.join(out, f));
  console.log(f, b.length, 'sha384-' + createHash('sha384').update(b).digest('base64'));
}
