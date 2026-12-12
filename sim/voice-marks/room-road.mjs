// The room road carries the piece marks (voice cursor, 12-07): the REAL lib/voice-tts.ts + livekit-client in
// headless Chromium asks the REAL voice agent (branch/voice/agent.py, a worker on a PRIVATE LiveKit) for a
// reply's speech; the agent fetches the app's /api/tts/stream (a twin app whose door is door.mjs) and relays
// the bytes. The same body over https must give the same bytes. Started by room-road.sh.
//   node room-road.mjs <rig-port> <app-url> <livekit-ws> <key> <secret> [expect: framed|raw]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const here = path.dirname(new URL(import.meta.url).pathname);
const branch = path.resolve(here, '../../branch');
const require = createRequire(path.join(branch, 'package.json'));
const { chromium } = require('playwright-core');
const { AccessToken, AgentDispatchClient } = require('livekit-server-sdk');
const { FrameDecoder } = await import(path.join(branch, 'lib/tts-frames.ts'));

const [rigPort, app, lkWs, key, secret, expect = 'framed'] = process.argv.slice(2);
const ROOM = `vcroom${Date.now().toString(36)}`;
const TEXT =
  'I went through the voice path tonight and the marks now travel with the audio. Each sentence carries its own start, so the caption knows where it is. The café test with an emoji 😀 passes too.';
const BODY = { text: TEXT, lang: 'en', frames: true }; // what the deck sends: the words and the ask for marks
const fails = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) fails.push(name);
};

const at = new AccessToken(key, secret, { identity: `user_${ROOM}`, ttl: '10m' });
at.addGrant({ room: ROOM, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
const token = await at.toJwt();
const httpUrl = lkWs.replace(/^ws/, 'http');
await new AgentDispatchClient(httpUrl, key, secret).createDispatch(ROOM, process.env.AGENT_NAME || 'bifrost');

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror', String(e)));
await page.goto(`http://127.0.0.1:${rigPort}/room`);
await page.waitForFunction(() => window.__ready === true);
const room = await page.evaluate(
  async ({ lkWs, token, BODY }) => {
    const { Room } = window.__lk;
    const r = new Room();
    await r.connect(lkWs, token);
    window.__vt.voiceRoom(r);
    const t0 = Date.now();
    while (![...r.remoteParticipants.values()].some((p) => p.isAgent || p.identity.startsWith('agent-'))) {
      if (Date.now() - t0 > 30_000) return { error: 'no agent joined the room in 30 s' };
      await new Promise((x) => setTimeout(x, 100));
    }
    const res = await window.__vt.ttsStream(BODY, new AbortController().signal);
    const buf = new Uint8Array(await res.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    await r.disconnect();
    return {
      road: res.headers.get('X-Bifrost-Tts'),
      framing: res.headers.get('X-Tts-Framing'),
      rate: res.headers.get('X-Sample-Rate'),
      b64: btoa(bin),
    };
  },
  { lkWs, token, BODY }
);
await browser.close();
if (room.error) {
  check('the agent joined', false, room.error);
  process.exit(1);
}
const roomBytes = Buffer.from(room.b64, 'base64');

// the https road: the same body to the same app route (and, for an old agent, the request it makes)
const httpsBody = expect === 'framed' ? BODY : { text: TEXT, lang: 'en' };
const h = await fetch(`${app}/api/tts/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(httpsBody) });
const httpsBytes = Buffer.from(await h.arrayBuffer());

check('the reply came over the ROOM (X-Bifrost-Tts: room)', room.road === 'room', room.road);
if (expect === 'framed') {
  check('the room answer says framing v1', room.framing === 'v1', room.framing);
  check('the https answer says framing v1', h.headers.get('X-Tts-Framing') === 'v1');
} else {
  check('an old agent: no framing over the room (the phone reads raw PCM)', room.framing === null, room.framing);
}
check(`bytes equal to the https road (${roomBytes.length} vs ${httpsBytes.length})`, roomBytes.length > 1000 && roomBytes.equals(httpsBytes));
if (expect === 'framed') {
  const pieces = [];
  let pcm = 0;
  const d = new FrameDecoder();
  for (const f of d.push(new Uint8Array(roomBytes))) {
    if (f.type === 'piece') pieces.push(f.piece);
    else pcm += f.data.length;
  }
  const second = TEXT.indexOf('Each');
  check(`pieces decoded (${pieces.length}), the door's natural cut at "Each"`, pieces.length >= 2 && pieces.some((p) => p.charStart === second), JSON.stringify(pieces));
  const emoji = TEXT.indexOf('😀');
  check('UTF-16 offsets survive the room (the last piece ends at the text end)', pieces[pieces.length - 1].charEnd === TEXT.length && emoji > 0, JSON.stringify(pieces.at(-1)));
  check('PCM payload is whole samples', pcm > 0 && pcm % 2 === 0, String(pcm));
}
const out = path.join(here, 'results', `room-road-${expect}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ room: { ...room, b64: undefined, bytes: roomBytes.length }, https: httpsBytes.length, fails }, null, 1));
console.log(`\n${fails.length ? 'RED' : 'GREEN'}: room road (${expect}) ${fails.length} failure(s)`);
process.exit(fails.length ? 1 : 0);
