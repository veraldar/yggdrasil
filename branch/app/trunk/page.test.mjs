// The ap /trunk page is the TRUNK-ADMIN FACE (owner ruling 12-13, verbatim: "B that is the all
// point they both should be the same code separeatd instance of ygdrqsil"): the SAME shared
// devices.html markup + shell.js as ljoolq's /trunk, driven by THIS ap's registry through
// /api/t/* adapters (ap-config.js maps the endpoints). The walk left this page — it lives on /
// (app/page.tsx:792 renders Door while tf !== 'done', unchanged).
// Run: node --test app/trunk/page.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const routeFile = readFileSync(join(here, 'page.tsx'), 'utf8');

test('/trunk renders the shared devices face (same DOM as the trunk embed)', () => {
  // the markup comes from THE shared source file, not a copy
  assert.match(routeFile, /frontend['", /]+trunk['", /]+devices\.html/);
  assert.match(routeFile, /data-page="devices"/); // shell.js dispatches on it
  // the face's markers shell.js drives (subset of devices.html's ids)
  for (const id of ['d-title', 'd-list', 'd-count', 'd-pair', 'd-danger']) {
    assert.ok(readFileSync(join(here, '..', '..', '..', 'frontend', 'trunk', 'devices.html'), 'utf8').includes(`id="${id}"`), `devices.html carries #${id}`);
  }
});

test('/trunk links the console look and the shell script, plus the ap endpoint override', () => {
  assert.match(routeFile, /href="\/t\/s\/tokens\.css"/);
  assert.match(routeFile, /href="\/t\/s\/brand\.css"/);
  assert.match(routeFile, /href="\/t\/s\/shell\.css"/); // NOW linked: the console look
  assert.match(routeFile, /src="\/t\/s\/ap-config\.js"/); // ap's API-path override, external (CSP spirit)
  assert.match(routeFile, /src="\/t\/s\/shell\.js"/); // NOW linked: the shared shell
});

test('/trunk is no longer the walk (the Door moved back to /)', () => {
  assert.doesNotMatch(routeFile, /tree-door/); // no Door import
  assert.doesNotMatch(routeFile, /oz-door-own/); // the wrapper belonged to the Door page
  // the walk's own hide-rule override stays in the shared brand.css (unused here, harmless there)
  const brandCss = readFileSync(join(here, '..', '..', 'styles', 'brand.css'), 'utf8');
  assert.match(brandCss, /html\[data-door='done'\] \.oz-door-own > \.oz-first:not\(\.open\) \{ display: block; \}/);
});

test('shell.js reads its endpoints through the API map (ljoolq default byte-identical paths)', () => {
  const shell = readFileSync(join(here, '..', '..', '..', 'frontend', 'trunk', 'shell.js'), 'utf8');
  assert.match(shell, /window\.ozApiPaths/); // the seam the ap override plugs into
  assert.match(shell, /me: '\/t\/me'/); // trunk defaults
  assert.match(shell, /refresh: '\/t\/auth\/refresh'/);
  // the devices face no longer hard-codes trunk paths
  assert.doesNotMatch(shell, /authed\('(GET|POST|PATCH|DELETE)', '\/t\/(devices|roots|account|me|kill|unclaim|auth\/step-up)/);
});

test('ap-config.js overrides every endpoint the devices face calls, refresh to the existing route', () => {
  const cfg = readFileSync(join(here, '..', '..', 'public', 't', 's', 'ap-config.js'), 'utf8');
  for (const key of ['me', 'devices', 'account', 'roots', 'device', 'kill', 'unclaim', 'stepUp', 'refresh']) {
    assert.match(cfg, new RegExp(`${key}:`), `ap-config overrides ${key}`);
  }
  assert.match(cfg, /refresh: '\/api\/pair\/refresh'/); // bifrost_refresh cookie lives at /api/pair
  assert.doesNotMatch(cfg, /ljoolq/); // no cross-install anything
});
