#!/usr/bin/env node
/** For e2e/artifact-comments.spec.ts: a session that made pages, written into a twin's data dir BEFORE its brain
 *  starts (what a session said cannot be set through the API).   node e2e/artifact-comment-seed.mjs <YGG_DATA_DIR>
 *  Never point it at a real brain's data dir. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: artifact-comment-seed.mjs <YGG_DATA_DIR>');
const id = 'ses_acpagemaker';
const at = Date.now() - 3_600_000;
const msg = (n, role, text) => ({
  info: {
    id: `msg_acmaker${n}`,
    role,
    sessionID: id,
    time: { created: at + n, ...(role === 'assistant' && { completed: at + n }) },
  },
  parts: [
    { id: `prt_acmaker${n}`, messageID: `msg_acmaker${n}`, sessionID: id, type: 'text', text },
  ],
});
mkdirSync(path.join(dir, 'session'), { recursive: true });
writeFileSync(
  path.join(dir, 'session', `${id}.json`),
  JSON.stringify({
    info: {
      id,
      title: 'Page maker',
      agent: 'build',
      model: { id: 'mock', providerID: 'yggdrasil', variant: 'off' },
      time: { created: at, updated: at },
      archived: true,
    },
    messages: [
      msg(1, 'user', 'make the pages'),
      msg(
        2,
        'assistant',
        'Here: /api/artifact/ac-made.html, /api/artifact/ac-made.live.html and /api/artifact/ac-made.md.'
      ),
    ],
  })
);
console.log(`artifact-comment-seed: ${id} → ${dir}`);
