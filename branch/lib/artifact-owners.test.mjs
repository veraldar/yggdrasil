// Home's artifact list without the copies of other roots' pages, and every root's files in one answer (R1227-33).
// Run: node --test lib/artifact-owners.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) {
      return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    }
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'artifact-owners-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';
process.env.BIFROST_AUTH = 'off';
for (const n of ['plan.html', 'tendon-arm.html', 'toString.html']) writeFileSync(path.join(dir, n), n);

let up = true;
const lab = { name: 'tendon-arm.html', mtime: 5, size: 15 };
const copies = { 'tendon-arm.html': 'lab' };
const brain = createServer((req, res) => {
  if (!up) {
    res.statusCode = 503;
    return res.end('{}');
  }
  if (req.url === '/artifacts/copies')
    return res.end(JSON.stringify({ root: 'omarchy', label: 'Omarchy', copies }));
  if (req.url === '/artifacts')
    return res.end(
      JSON.stringify({
        root: 'omarchy',
        copies,
        roots: [
          { root: 'omarchy', label: 'Omarchy', reachable: true, artifacts: [] },
          { root: 'lab', label: 'Lab', reachable: false, artifacts: [lab] },
        ],
      })
    );
  res.statusCode = 404;
  res.end('{}');
});
await new Promise((ok) => brain.listen(0, '127.0.0.1', ok));
process.env.OPENCODE_URL = `http://127.0.0.1:${brain.address().port}`;
after(() => {
  brain.close();
  rmSync(dir, { recursive: true, force: true });
});

const list = await import('../app/api/artifact/route.ts');
const file = await import('../app/api/artifact/[name]/route.ts');
const { ownRows } = await import('./artifact-owners.ts');
const own = async () =>
  (await (await list.GET(new Request('https://hub.test/api/artifact'))).json()).filter(
    (a) => a.source !== 'builtin'
  );

test("home's list has its own files, each with its root's name", async () => {
  const rows = await own();
  assert.deepEqual(rows.map((r) => r.name).sort(), ['plan.html', 'toString.html']);
  assert.ok(rows.every((r) => r.root === 'omarchy' && r.label === 'Omarchy'));
});

test('the copy still opens from here: a link in an old message keeps working', async () => {
  const r = await file.GET(new Request('https://hub.test/api/artifact/tendon-arm.html'), {
    params: Promise.resolve({ name: 'tendon-arm.html' }),
  });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'tendon-arm.html');
});

test('a brain that does not answer: its last word stands', async () => {
  up = false;
  await new Promise((ok) => setTimeout(ok, 4100)); // past the few seconds an answer is kept
  assert.deepEqual((await own()).map((r) => r.name).sort(), ['plan.html', 'toString.html']);
  up = true;
});

test("without any word from the brain the folder is shown as it is; the app's own film is never a copy", () => {
  const rows = [
    { name: 'a.html', mtime: 1, size: 1, type: 't', source: 'local' },
    { name: 'door-tree.html', mtime: 1, size: 1, type: 't', source: 'builtin' },
  ];
  assert.deepEqual(ownRows(rows, null), rows);
  const h = { root: 'o', label: 'O', copies: { 'a.html': 'lab', 'door-tree.html': 'lab' } };
  assert.deepEqual(ownRows(rows, h).map((r) => r.name), ['door-tree.html']);
});
