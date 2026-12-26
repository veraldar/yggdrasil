// one reply of root `lab` asked over the voice room (room.sh): node room.mjs <page port> <door> <livekit> <key> <secret> <agent> <voice expected, '' = home's>
import './guard.cjs';
import path from 'node:path';
import { createRequire } from 'node:module';

const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../branch/package.json'));
const { chromium } = require('playwright-core');
const { AccessToken, AgentDispatchClient } = require('livekit-server-sdk');
const [port, door, lk, key, secret, agent, want] = process.argv.slice(2);
const room = `vpr${Date.now().toString(36)}`;
const at = new AccessToken(key, secret, { identity: `user_${room}`, ttl: '10m' });
at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
const token = await at.toJwt();
await new AgentDispatchClient(lk.replace(/^ws/, 'http'), key, secret).createDispatch(room, agent);
const reqs = async () => (await fetch(`${door}/reqs`)).json();
const n = (await reqs()).length;
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
let https = 0;
page.on('request', (r) => r.url().includes('/api/tts/stream') && https++);
await page.goto(`http://127.0.0.1:${port}/room`);
await page.waitForFunction(() => window.__ready === true);
const got = await page.evaluate(
  async ([lk, token]) => {
    const r = new window.__lk.Room();
    await r.connect(lk, token);
    window.__vt.voiceRoom(r);
    // ready = it says it serves the room; before that its calls are not there yet and the phone rightly takes https
    for (const t0 = Date.now(); ![...r.remoteParticipants.values()].some((p) => p.attributes?.['bifrost.serving'] === '1'); await new Promise((x) => setTimeout(x, 100)))
      if (Date.now() - t0 > 30_000) return { error: 'no agent serves the room after 30 s' };
    const res = await window.__vt.ttsStream({ text: 'The build on this computer is green.', lang: 'en', frames: true, root: 'lab' }, new AbortController().signal);
    const bytes = (await res.arrayBuffer()).byteLength;
    await r.disconnect();
    return { road: res.headers.get('X-Bifrost-Tts'), voice: res.headers.get('X-Tts-Voice') || '', bytes };
  },
  [lk, token]
);
await browser.close();
const asked = (await reqs()).slice(n).map((r) => r.voice);
const ok = got.road === 'room' && got.bytes > 1000 && https === 0 && got.voice === want && asked.length === 1 && asked[0] === (want || 'af_heart');
console.log(`${ok ? 'PASS' : 'FAIL'} ${agent}, page :${port}: over the room in ${want || "home's voice"}  — ${JSON.stringify({ ...got, https, asked })}`);
process.exit(ok ? 0 : 1);
