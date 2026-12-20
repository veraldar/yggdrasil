#!/usr/bin/env node
// Builds the e2e packs OUTSIDE the repo (pack bytes never go into tree-next): node make-packs.mjs <outdir>
//   env: YGG_SKIN=<ygg-skin checkout>  (default ~/Work/skins/ygg-skin: template, kit, live-ok fixture)
//        VANTA=<a live stage file>      (default the phase-0 Vanta stage, 13 MB; skipped when absent)
// Every pack lands in <outdir>/<pack hash>/… — the hash from the interface repo's OWN implementation
// (kit/lib/pack.mjs), so the host's hash is checked against an independent one. <outdir>/index.json lists them.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const out = process.argv[2];
if (!out) throw new Error('usage: make-packs.mjs <outdir>');
const SK = process.env.YGG_SKIN || path.join(homedir(), 'Work/skins/ygg-skin');
const VANTA = process.env.VANTA || path.join(homedir(), 'Work/skin-phase0/branch/skins/vanta.live.html');
const { packHashDir } = await import(path.join(SK, 'kit/lib/pack.mjs'));
const tmp = path.join(out, '.build');
rmSync(out, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const index = [];
const w = (dir, p, text) => {
  mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  writeFileSync(path.join(dir, p), text);
};
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

function seal(name, dir, { registry = false, named } = {}) {
  const { sha256 } = packHashDir(dir);
  const m = readJson(path.join(dir, 'skin.json'));
  const at = path.join(out, named || sha256);
  cpSync(dir, at, { recursive: true });
  index.push({ name, sha: named || sha256, id: m.id, kind: m.kind, registry });
  console.log(`${name.padEnd(11)} ${named || sha256}  ${m.kind}  ${m.looks.map((l) => l.id).join(',')}`);
}
const copy = (from, name) => {
  const d = path.join(tmp, name);
  cpSync(from, d, { recursive: true });
  return d;
};

// 1. the template, as it is in the interface repo (drawn, one look)
seal('template', copy(path.join(SK, 'template'), 'template'));

// 2. duo: the template's stage with a second look, themes, words, a voice per look, and the text channel
const duo = copy(path.join(SK, 'template'), 'duo');
const m = readJson(path.join(duo, 'skin.json'));
Object.assign(m, {
  id: 'duo', name: 'Duo',
  looks: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }],
  themes: { alpha: 'themes/alpha.json', beta: 'themes/beta.json' },
  voice: { alpha: { voice: 'af_heart', speed: 1.05 }, beta: { voice: 'am_onyx', speed: 0.95 } },
  channels: [...new Set([...(m.channels || []), 'text'])],
});
rmSync(path.join(duo, 'themes/plain.json'));
w(duo, 'skin.json', JSON.stringify(m, null, 2));
w(duo, 'themes/alpha.json', JSON.stringify({ '--oz-bg': '#101018', '--oz-accent': '#6aa3ff', '--oz-radius': '18px' }));
w(duo, 'themes/beta.json', JSON.stringify({ '--oz-bg': '#1b0f1f', '--oz-accent': '#ff66aa', '--oz-radius': '4px' }));
w(duo, 'words.json', JSON.stringify({ working: 'thinking…', cancel: 'stop it', message_placeholder: 'tell me…', not_a_key: 'ignored' }));
let stage = readFileSync(path.join(duo, 'stage/presence.html'), 'utf8');
stage = stage.replace('</style>', '[data-look="beta"]{--eye:#fff} [data-look="beta"] .body{fill:#444}\n.t{position:absolute;left:8px;right:8px;font:600 10px/1.2 ui-monospace,monospace;color:#fff;white-space:pre-line;overflow:hidden}\n</style>')
  .replace('</body>', '<div class="t" style="top:4px" data-ygg-text="title"></div><div class="t" style="top:18px" data-ygg-text="asks"></div><div class="t" style="bottom:4px" data-ygg-text="caption"></div></body>');
w(duo, 'stage/presence.html', stage);
seal('duo', duo);

// 3. a small live stage (the kit's fixture): ready at once, draws a state colour
const tl = copy(path.join(SK, 'kit/fixtures/live-ok'), 'tinylive');
w(tl, 'skin.json', JSON.stringify({ ...readJson(path.join(tl, 'skin.json')), id: 'tinylive', name: 'Tiny live' }, null, 2));
seal('tinylive', tl, { registry: true });

// 4. the phase-0 Vanta stage wrapped as a pack (13 MB, live)
if (existsSync(VANTA)) {
  const v = path.join(tmp, 'vanta');
  mkdirSync(path.join(v, 'stage'), { recursive: true });
  cpSync(VANTA, path.join(v, 'stage/presence.html'));
  cpSync(path.join(SK, 'template/preview.webp'), path.join(v, 'preview.webp'));
  w(v, 'skin.json', JSON.stringify({
    id: 'vanta', name: 'Vanta', version: '0.0.1', interface: '>=1.0 <2', kind: 'live',
    slots: { presence: 'stage/presence.html' }, looks: [{ id: 'run4', name: 'Run 4' }], preview: 'preview.webp',
    channels: ['state', 'voice', 'levels', 'mood', 'counts'], poses: ['idle', 'working', 'delegating', 'done', 'error', 'needs', 'in', 'out', 'speaking', 'listening'],
  }, null, 2));
  seal('vanta', v);
}

// 5. a stage that loads and never says ready (live), and a drawn stage that does not mark itself drawn
const mini = (dir, id, kind, html) => {
  w(dir, 'skin.json', JSON.stringify({
    id, name: id, version: '1.0.0', interface: '>=1.0 <2', kind, slots: { presence: 'stage/presence.html' },
    looks: [{ id: 'one', name: 'One' }], preview: 'preview.webp', channels: ['state'], poses: ['working'],
  }));
  w(dir, 'stage/presence.html', html);
  cpSync(path.join(SK, 'template/preview.webp'), path.join(dir, 'preview.webp'));
  return dir;
};
seal('neverready', mini(path.join(tmp, 'neverready'), 'neverready', 'live', '<!doctype html><html><body><canvas></canvas><script>/* draws nothing, says nothing */</script></body></html>'));
seal('nokind', mini(path.join(tmp, 'nokind'), 'nokind', 'drawn', '<!doctype html><html><body style="background:red">no data-kind</body></html>'));

// 5b. a live stage that says ready and then echoes every message it is sent back to the page (the test's own
// listener reads them: the host ignores any message but 'ready') — the proof of what a live frame is told
seal('echolive', mini(path.join(tmp, 'echolive'), 'echolive', 'live',
  '<!doctype html><html><body style="margin:0;background:#223"><canvas></canvas><script>' +
  'addEventListener("message",function(e){var d=e.data;if(d&&d.ygg==="skin/1"){parent.postMessage({ygg:"skin/1",kind:"echo",got:d},"*");if(d.kind==="hello")parent.postMessage({ygg:"skin/1",kind:"ready"},"*")}});' +
  'parent.postMessage({ygg:"skin/1",kind:"ready"},"*")</script></body></html>'));

// 6. one to install through the look page (a registry line)
const extra = mini(path.join(tmp, 'extra'), 'extra', 'drawn', readFileSync(path.join(SK, 'template/stage/presence.html'), 'utf8'));
seal('extra', extra, { registry: true });

// 7. bytes that do not hash to their name: the template's files under a hash that is not theirs
const bh = copy(path.join(SK, 'template'), 'badhash');
w(bh, 'skin.json', JSON.stringify({ ...readJson(path.join(bh, 'skin.json')), id: 'badhash', name: 'Badhash' }, null, 2));
seal('badhash', bh, { named: 'ab'.repeat(32) });

rmSync(tmp, { recursive: true, force: true });
writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1));
