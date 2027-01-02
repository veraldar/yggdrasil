// make-packs.mjs <apps dir> <out dir> — the packs sim/mods/e2e.cjs offers to the rig's brain (never in the repo):
// the apps copied as built (<apps dir>/ygg-mod-<id>/{pack,PACK.sha256}), and test apps written here:
//   probe   a page that only waits; the test drives it from inside (G7)
//   mute    never says it is ready (D9)
//   throws  breaks at its first line (D9)
//   busy    says ready, then never yields again (D9: "goes quiet")
//   kanban2 kanban 0.2.0 that also wants usage (D1: an update that reads more)
//   kanban3 kanban 0.3.0 that asks for what 0.2.0 asked (it goes on by itself)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [apps, out] = process.argv.slice(2);
if (!apps || !out) throw new Error('make-packs.mjs <apps dir> <out dir>');
const sha = (b) => createHash('sha256').update(b).digest('hex');

function seal(dir) {
  const pack = join(dir, 'pack');
  const files = readdirSync(pack, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(pack.length + 1))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const sums = files.map((p) => `${sha(readFileSync(join(pack, p)))}  ${p}\n`).join('');
  writeFileSync(join(dir, 'PACK.sha256'), sums);
  return sha(sums);
}

// e2e.cjs reads this app's words, so each tree tests the version it was written for, whatever the apps dir stands on.
const PIN = { releases: 'b1ab217625d3d1d44fdf29dbde2c961f0294a38b' }; // 0.3.1

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const index = {};

for (const id of ['weather', 'leads', 'usage', 'kanban', 'releases']) {
  const from = join(apps, `ygg-mod-${id}`);
  if (!existsSync(join(from, 'pack'))) continue;
  const dir = join(out, id);
  if (PIN[id]) {
    const git = (...a) => execFileSync('git', ['-C', from, ...a], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      git('cat-file', '-e', `${PIN[id]}^{commit}`);
    } catch {
      git('fetch', '-q', 'origin'); // brings the commit in, the working copy stays
    }
    mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-x', '-C', dir], { input: git('archive', PIN[id], 'pack', 'PACK.sha256') });
  } else {
    cpSync(join(from, 'pack'), join(dir, 'pack'), { recursive: true });
    cpSync(join(from, 'PACK.sha256'), join(dir, 'PACK.sha256'));
  }
  index[id] = { id, dir, sha: sha(readFileSync(join(dir, 'PACK.sha256'))) };
}

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#000" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/></svg>';
const say = "parent.postMessage({ygg:'mod/1',kind:'ready'},'*')";
const page = (script, body = '') => `<!doctype html>\n<html><head><meta charset="utf-8"><title>test app</title></head><body>${body}<script>${script}</script></body></html>\n`;
const own = {
  probe: page(say, '<p id="t">probe</p>'),
  mute: page('/* never ready */', '<p>mute</p>'),
  throws: page("throw new Error('rig: this page breaks')", '<p>throws</p>'),
  busy: page(`${say};setTimeout(function(){for(;;){}},1500)`, '<p>busy</p>'),
};
for (const [id, html] of Object.entries(own)) {
  const dir = join(out, id);
  mkdirSync(join(dir, 'pack'), { recursive: true });
  writeFileSync(join(dir, 'pack', 'mod.json'), JSON.stringify({ mod: 'ygg-mod/1', id, name: id, icon: 'icon.svg', version: '0.1.0', page: 'page.html', wants: [], scope: 'all' }, null, 1));
  writeFileSync(join(dir, 'pack', 'icon.svg'), ICON);
  writeFileSync(join(dir, 'pack', 'page.html'), html);
  index[id] = { id, dir, sha: seal(dir) };
}

if (index.kanban) for (const [key, version] of [['kanban2', '0.2.0'], ['kanban3', '0.3.0']]) {
  const dir = join(out, key);
  cpSync(join(index.kanban.dir, 'pack'), join(dir, 'pack'), { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, 'pack', 'mod.json'), 'utf8'));
  writeFileSync(join(dir, 'pack', 'mod.json'), JSON.stringify({ ...m, version, wants: ['sessions.read', 'usage.read'] }, null, 1));
  index[key] = { id: 'kanban', dir, sha: seal(dir) };
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1));
console.log(Object.keys(index).join(' '));
