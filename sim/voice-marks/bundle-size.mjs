// First-load JS per app route, two `next build` outputs side by side (gzip, as `next build` prints it).
//   node bundle-size.mjs <base>/.next <new>/.next [route-filter]
// A route's first load = its page's chunks + the root layout's, each counted once (app-build-manifest).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [baseDir, newDir, only = ''] = process.argv.slice(2);
if (!baseDir || !newDir) {
  console.error('usage: node bundle-size.mjs <base .next> <new .next> [filter]');
  process.exit(2);
}

function sizes(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'app-build-manifest.json'), 'utf8')).pages;
  const gz = new Map();
  const size = (f) => {
    if (!gz.has(f)) {
      const p = path.join(dir, f);
      gz.set(f, fs.existsSync(p) ? zlib.gzipSync(fs.readFileSync(p)).length : 0);
    }
    return gz.get(f);
  };
  const layout = m['/layout'] || [];
  const out = {};
  for (const [route, files] of Object.entries(m)) {
    if (!route.endsWith('/page')) continue;
    const all = new Set([...layout, ...files].filter((f) => f.endsWith('.js')));
    const own = files.filter((f) => f.endsWith('.js') && !layout.includes(f));
    out[route] = { first: [...all].reduce((a, f) => a + size(f), 0), own: own.reduce((a, f) => a + size(f), 0) };
  }
  return out;
}

const a = sizes(baseDir);
const b = sizes(newDir);
const routes = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((r) => r.includes(only)).sort();
const kb = (n) => (n / 1024).toFixed(2).padStart(8);
console.log(`${'route'.padEnd(44)} ${'base kB'.padStart(8)} ${'new kB'.padStart(8)} ${'Δ bytes'.padStart(9)}`);
let changed = 0;
for (const r of routes) {
  const x = a[r]?.first ?? 0;
  const y = b[r]?.first ?? 0;
  if (x !== y) changed++;
  console.log(`${r.padEnd(44)} ${kb(x)} ${kb(y)} ${String(y - x).padStart(9)}`);
}
console.log(`\n${changed} of ${routes.length} routes changed`);
