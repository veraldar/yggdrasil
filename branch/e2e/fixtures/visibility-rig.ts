/**
 * The session-visibility rig (11-30): the BUILT app (`node server.mjs`, any release-layout dir)
 * against an in-process stand-in brain the test drives — a long MAIN transcript (more than the
 * page's 60-message window, like the real one), the brain's run map (GET /session/status) and its
 * event stream. Nothing live is touched: loopback ports, a throwaway HOME and artifacts dir.
 * Hands-free adds a PRIVATE LiveKit (sim/acceptance/visibility-e2e.sh starts it, SV_LK_* env) and a
 * stand-in agent participant, so the page's real voice paths run (mic track, level meter, free mode).
 */
import { type ChildProcess, spawn } from 'child_process';
import { mkdtempSync } from 'fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import type { Browser, Page } from '@playwright/test';

export const SID = 'ses_sv0000000000000000000000000001';

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = net.createServer();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => done(port));
    });
  });
}

export type BrainMsg = {
  info: {
    id: string;
    role: string;
    sessionID: string;
    parentID?: string;
    meta?: Record<string, unknown>;
    modality?: string;
    time: { created: number; completed?: number };
  };
  parts: Array<{ type: string; text: string }>;
};

export function message(
  n: number,
  role: 'user' | 'assistant',
  text: string,
  created: number,
  done = true,
  extra: { parentID?: string; meta?: Record<string, unknown>; modality?: string } = {}
): BrainMsg {
  return {
    info: {
      id: `msg_sv${String(n).padStart(6, '0')}`,
      role,
      sessionID: SID,
      ...extra,
      time: role === 'assistant' && done ? { created, completed: created + 2_000 } : { created },
    },
    parts: [{ type: 'text', text }],
  };
}

/** the marks the brain stores on a turn the owner sent (lib/owner-turn.ts): the send key the app
 *  and the voice agent put on every post (meta.key), and `modality: voice` on a spoken one. A user
 *  turn without them is a script's, never the owner's (12-08) — the stand-in stores what they send */
let keys = 0;
const sendKey = () => `svkey${String(++keys).padStart(8, '0')}${Date.now().toString(16)}`;
const typed = () => ({ meta: { key: sendKey() } });
const spoken = () => ({ meta: { key: sendKey() }, modality: 'voice' });

/** MAIN-sized turns (11-30: owner voice turns 240–650 chars, replies 300–1 800 chars of markdown):
 *  the per-frame cost of re-rendering the page depends on them — tiny rows hid the empty-bubble bug */
function richText(i: number, role: 'user' | 'assistant'): string {
  const words =
    'the lab leads moved to debian-box and the handoff doc is ready for its main to read while the ship lead gates the release'.split(' ');
  const say = (n: number, k: number) => Array.from({ length: n }, (_, j) => words[(i * 7 + j + k) % words.length]).join(' ');
  if (role === 'user') return `question number ${i}: ${say(60, 1)}.`;
  return [
    `reply number ${i} — **${say(6, 2)}**, ${say(40, 3)}.`,
    '',
    `- ${say(18, 4)} \`ses_${i}\``,
    `- ${say(22, 5)} [doc-${i}.md](/api/artifact/doc-${i}.md)`,
    `- ${say(16, 6)}`,
    '',
    `${say(55, 7)}.`,
  ].join('\n');
}

/** the stand-in brain: `count` finished exchanges (default 90 messages: past the 60 window) */
export async function standInBrain(count = 90) {
  const t0 = Date.now() - 3_600_000;
  const state = {
    busy: false,
    /** GET /root, when a spec needs one (which voice each root speaks in) */
    root: null as unknown,
    msgs: Array.from({ length: count }, (_, i) => {
      const role = i % 2 ? 'assistant' : 'user';
      return message(i, role, richText(i, role), t0 + i * 30_000, true, role === 'user' ? spoken() : {});
    }),
  };
  const streams = new Set<http.ServerResponse>();
  const emit = (o: unknown) => {
    for (const r of streams) r.write(`data: ${JSON.stringify(o)}\n\n`);
  };
  const port = await freePort();
  const srv = http.createServer((req, res) => {
    const p = (req.url || '').split('?')[0];
    const json = (code: number, o: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.method === 'GET' && p === '/root' && state.root) return json(200, state.root);
    if (req.method === 'GET' && p === '/session') return json(200, [{ id: SID, title: '[MAIN]', time: { updated: Date.now() } }]);
    if (req.method === 'GET' && p === `/session/${SID}`) return json(200, { id: SID, title: '[MAIN]' });
    if (req.method === 'GET' && p === `/session/${SID}/message`) return json(200, state.msgs);
    if (req.method === 'GET' && p === '/session/status') return json(200, state.busy ? { [SID]: { type: 'busy' } } : {});
    if (req.method === 'GET' && p === '/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('data: {"type":"server.connected"}\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'POST' && p === `/session/${SID}/abort`) {
      state.busy = false;
      return json(200, true);
    }
    return json(404, { error: 'not in the stand-in' });
  });
  await new Promise<void>((done) => srv.listen(port, '127.0.0.1', done));
  // like the brain: every message its own creation time (two replies in one millisecond would be one
  // moment to the page's heard watermark — the real ones were seconds apart)
  const stamp = () => Math.max(Date.now(), (state.msgs[state.msgs.length - 1]?.info.time.created || 0) + 1);
  const push = (m: BrainMsg) => {
    state.msgs.push(m);
    emit({ type: 'message.updated', properties: { sessionID: SID, info: m.info } });
    return m.info.id;
  };
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    /** the brain starts a turn nobody on this page sent (an inbox report woke it) */
    startTurn(text: string, parentID?: string) {
      state.busy = true;
      return push(message(state.msgs.length, 'assistant', text, stamp(), false, parentID ? { parentID } : {}));
    },
    /** the run ends; `finalText` (early-start speech): the reply as the brain stores it when it is whole */
    endTurn(id: string, finalText?: string) {
      const m = state.msgs.find((x) => x.info.id === id);
      if (m && finalText !== undefined) m.parts = [{ type: 'text', text: finalText }];
      if (m) m.info.time.completed = Date.now();
      state.busy = false;
      emit({ type: 'message.updated', properties: { sessionID: SID, info: m?.info } });
      emit({ type: 'session.idle', properties: { sessionID: SID } });
    },
    /** the brain reports itself idle while a reply's completion is not in the transcript yet */
    idle() {
      state.busy = false;
      emit({ type: 'session.idle', properties: { sessionID: SID } });
    },
    /** the owner's turn reaches the brain (typed or said: its own message with a send key) — the run starts right after */
    ask(text: string) {
      return push(message(state.msgs.length, 'user', text, stamp(), true, typed()));
    },
    /** the run failed: what the brain says of it (a run.line), no reply, no idle */
    fail(why: string) {
      state.busy = false;
      emit({ type: 'run.line', properties: { sid: SID, line: `error|${why}` } });
    },
    /** one finished exchange: a turn (the owner's — typed on the phone, with its send key — or,
     *  with `meta`, the brain's own wake) and its one reply */
    exchange(ask: string, reply: string, meta?: Record<string, unknown>) {
      const now = stamp();
      const q = message(state.msgs.length, 'user', ask, now, true, meta ? { meta } : typed());
      state.msgs.push(q);
      state.msgs.push(message(state.msgs.length, 'assistant', reply, now + 500, true, { parentID: q.info.id }));
    },
    /** what the voice agent does on a hands-free "over": the owner's words straight into the
     *  brain (never through the app), the brain not running yet */
    voiceTurn(text: string) {
      return push(message(state.msgs.length, 'user', text, stamp(), true, spoken()));
    },
    /** a finished reply lands (several at once = several replies between two polls) */
    reply(text: string, meta?: Record<string, unknown>) {
      const id = push(message(state.msgs.length, 'assistant', text, stamp(), true, meta ? { meta } : {}));
      emit({ type: 'session.idle', properties: { sessionID: SID } });
      return id;
    },
    close() {
      for (const r of streams) r.end();
      srv.close();
    },
  };
}

export type Brain = Awaited<ReturnType<typeof standInBrain>>;

/** the app under test: SV_APP (a release-layout dir, a COPY — never a live release folder) or this
 *  worktree's own build; its own env only (nothing from this shell leaks in) */
export async function serveApp(brainUrl: string, extra: Record<string, string> = {}) {
  const dir = process.env.SV_APP || resolve(__dirname, '..', '..');
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, ['server.mjs'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH || '',
      HOME: mkdtempSync(join(tmpdir(), 'sv-home-')),
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      BIFROST_AUTH: 'tailnet',
      OPENCODE_URL: brainUrl,
      ARTIFACTS_DIR: mkdtempSync(join(tmpdir(), 'sv-art-')),
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // the pipes are never read: a 64 KB pipe full of the app's request log stalls the server — a long spec file
  // (15 scenarios of polling) hung its LAST scenario with every call to the brain timing out
  child.stdout?.resume();
  child.stderr?.resume();
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`${base}/api/build`).then((r) => r.ok).catch(() => false);
    if (ok) return { base, dir, child, close: () => child.kill('SIGTERM') };
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error(`the app in ${dir} did not come up`);
}

/** the private LiveKit (sim/acceptance/visibility-e2e.sh): null = no hands-free scenarios */
export function privateLiveKit() {
  const url = process.env.SV_LK_URL;
  const key = process.env.SV_LK_KEY;
  const secret = process.env.SV_LK_SECRET;
  if (!url || !key || !secret) return null;
  if (/:7880\b/.test(url)) throw new Error('SV_LK_URL points at the live LiveKit port — use the private one');
  return {
    url,
    key,
    secret,
    appEnv: {
      LIVEKIT_URL: url,
      LIVEKIT_API_URL: url.replace(/^ws/, 'http'),
      LIVEKIT_API_KEY: key,
      LIVEKIT_API_SECRET: secret,
      AGENT_NAME: 'sv-standin', // no real agent registers this name on the private server
    },
  };
}

/** a stand-in agent in the room: any participant counts as the page's agent (lib/voice-room.ts),
 *  so the page's room watchdog stays quiet. It says nothing and answers no RPC. */
export async function standInAgent(browser: Browser, lk: NonNullable<ReturnType<typeof privateLiveKit>>, room: string) {
  const { AccessToken } = await import('livekit-server-sdk');
  const at = new AccessToken(lk.key, lk.secret, { identity: `agent-sv-${Date.now().toString(36)}`, ttl: 3600 });
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canUpdateOwnMetadata: true });
  const token = await at.toJwt();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent('<html><body>stand-in agent</body></html>');
  // about:blank is no secure context: livekit-client's RPC ids need crypto.randomUUID
  await page.evaluate(() => {
    const c = crypto as Crypto & { randomUUID?: () => string };
    if (!c.randomUUID)
      c.randomUUID = () =>
        'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
          const r = (Math.random() * 16) | 0;
          return (ch === 'x' ? r : (r & 3) | 8).toString(16);
        }) as `${string}-${string}-${string}-${string}-${string}`;
  });
  await page.addScriptTag({ path: resolve(__dirname, '..', '..', 'node_modules/livekit-client/dist/livekit-client.umd.js') });
  await page.evaluate(
    async ({ url, token }) => {
      const LK = (window as unknown as { LivekitClient: typeof import('livekit-client') }).LivekitClient;
      const r = new LK.Room();
      // what the phone says of itself (hands-free or not, muted): it tells an agent the moment it joins
      const wq = window as unknown as { __modes: { mode: string; muted?: boolean }[] };
      wq.__modes = [];
      r.localParticipant.registerRpcMethod('phone_mode', async (data) => {
        wq.__modes.push(JSON.parse(data.payload));
        return 'ok';
      });
      await r.connect(url, token);
      // the real agent's turn_open RPC (12-09): is the owner's turn open? the test flips __turnOpen
      const w = window as unknown as { __room: unknown; __turnOpen: boolean; __turnAsks: number };
      w.__turnOpen = false;
      w.__turnAsks = 0;
      r.localParticipant.registerRpcMethod('turn_open', async () => {
        w.__turnAsks++;
        if ((window as unknown as { __turnFail?: boolean }).__turnFail) throw new Error('agent has no turn_open');
        return JSON.stringify({ open: w.__turnOpen });
      });
      w.__room = r;
      // duplex 12-17: what the ROOM sees of the owner's mic — a mute anywhere in the scenario is a
      // cut mid-sentence. The remote view works on any build of the page (A/B against a release).
      const ww = window as unknown as { __micEvents: { muted: boolean; at: number }[]; __micMuted: () => boolean | null; __commits: number };
      ww.__micEvents = [];
      ww.__commits = 0;
      r.on(LK.RoomEvent.TrackMuted, (pub: { source: string }) => {
        if (pub.source === 'microphone') ww.__micEvents.push({ muted: true, at: Date.now() });
      });
      r.on(LK.RoomEvent.TrackUnmuted, (pub: { source: string }) => {
        if (pub.source === 'microphone') ww.__micEvents.push({ muted: false, at: Date.now() });
      });
      ww.__micMuted = () => {
        for (const p of r.remoteParticipants.values())
          for (const pub of p.trackPublications.values()) if (pub.source === 'microphone') return pub.isMuted;
        return null;
      };
      // the mute key: every time the owner's mic appears in / leaves the room, and what the phone says of it (phone_mode)
      const wm = window as unknown as { __micPubs: { on: boolean; at: number }[] };
      wm.__micPubs = [];
      r.on(LK.RoomEvent.TrackPublished, (pub: { source: string }) => {
        if (pub.source === 'microphone') wm.__micPubs.push({ on: true, at: Date.now() });
      });
      r.on(LK.RoomEvent.TrackUnpublished, (pub: { source: string }) => {
        if (pub.source === 'microphone') wm.__micPubs.push({ on: false, at: Date.now() });
      });
      // what the phone tells the agent its deck is saying (echo stripping): every deck_state, in order
      (window as unknown as { __deck: { speaking: boolean; text?: string }[] }).__deck = [];
      r.localParticipant.registerRpcMethod('deck_state', async (data) => {
        try {
          (window as unknown as { __deck: unknown[] }).__deck.push(JSON.parse(data.payload));
        } catch {
          /* not json */
        }
        return 'ok';
      });
      // F1: a phone that was cut off and is back says so (line_back). An agent from before the fixes has no such method.
      const wc = window as unknown as { __lineBacks: { cut_ms: number; why: string }[] };
      wc.__lineBacks = [];
      r.localParticipant.registerRpcMethod('line_back', async (data) => {
        wc.__lineBacks.push(JSON.parse(data.payload));
        return 'ok';
      });
      // E2: the phone played its line-back notes — told so the agent never hears their echo as speech (cue_played)
      const wp = window as unknown as { __cuePlayed: { kind: string; ago_ms: number }[] };
      wp.__cuePlayed = [];
      r.localParticipant.registerRpcMethod('cue_played', async (data) => {
        wp.__cuePlayed.push(JSON.parse(data.payload));
        return 'ok';
      });
      // the A/B switch (brief5b): the phone's chip tells the agent its rules (conv_mode). An agent from before the
      // switch has no such method (convSupport(false) takes it away: UNSUPPORTED_METHOD).
      const wk = window as unknown as { __convs: string[]; __setConv: (on: boolean) => void };
      wk.__convs = [];
      wk.__setConv = (on: boolean) => {
        r.localParticipant.unregisterRpcMethod('conv_mode');
        if (!on) return;
        r.localParticipant.registerRpcMethod('conv_mode', async (data) => {
          wk.__convs.push(JSON.parse(data.payload).mode);
          return 'ok';
        });
      };
      wk.__setConv(true);
      // the tap on the bars asks the agent to commit the turn; `__commit` makes it slow (the real one waits for
      // the words' recognition) or dead
      const wt = window as unknown as { __commitAt: number[]; __commit: { delayMs?: number; answer?: string } };
      wt.__commitAt = [];
      wt.__commit = {};
      r.localParticipant.registerRpcMethod('commit_turn', async () => {
        ww.__commits++;
        wt.__commitAt.push(Date.now());
        const { delayMs, answer } = wt.__commit;
        if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
        return answer || 'ok';
      });
    },
    { url: lk.url, token }
  );
  return {
    close: () => ctx.close(),
    /** leaves the room first: close() alone leaves it listed (and, once it served, still told) for a while */
    leave: async () => {
      await page.evaluate(() => (window as unknown as { __room: import('livekit-client').Room }).__room.disconnect());
      await ctx.close();
    },
    /** the other agents the room still lists (one that was closed stays listed for a while) */
    otherAgents: () => page.evaluate(() => Array.from((window as unknown as { __room: import('livekit-client').Room }).__room.remoteParticipants.keys()).filter((id) => id.startsWith('agent-'))),
    /** the owner's turn is open (said words, no "over" yet) or closed — what the agent answers */
    setTurnOpen: (open: boolean) => page.evaluate((o) => ((window as unknown as { __turnOpen: boolean }).__turnOpen = o), open),
    /** the agent errors on turn_open (an older agent / a lost RPC): the page must not hold a reply */
    setTurnFail: (f: boolean) => page.evaluate((o) => ((window as unknown as { __turnFail: boolean }).__turnFail = o), f),
    turnAsks: () => page.evaluate(() => (window as unknown as { __turnAsks: number }).__turnAsks),
    /** duplex 12-17: the agent pushes the owner's turn (open / closed) to the phone — turn_state —
     *  and answers the turn_open query the same (the fallback) */
    pushTurn: async (open: boolean, then?: 'answer' | 'resume') => {
      const lost = await page.evaluate(
        async ({ open, to, then }) => {
          const w = window as unknown as { __room: import('livekit-client').Room; __turnOpen: boolean; __seq?: number; __loseTurns?: number; __noResend?: boolean };
          w.__turnOpen = open;
          const seq = (w.__seq = (w.__seq || 0) + 1);
          const out: string[] = [];
          // as the real agent (voice/agent.py _tell_turn): 1.5 s for an answer, sent again only while it is the newest
          for (let n = 1; n <= 4; n++) {
            try {
              if ((w.__loseTurns || 0) > 0) {
                w.__loseTurns!--;
                await new Promise((r) => setTimeout(r, 1_500));
                throw new Error('lost on purpose (loseTurns)');
              }
              await w.__room.localParticipant.performRpc({
                destinationIdentity: to, method: 'turn_state', responseTimeout: 1_500, payload: JSON.stringify({ open, seq, ...(then ? { then } : {}) }),
              });
              return out;
            } catch (e) {
              out.push(`turn_state #${seq} ${open ? 'open' : 'closed'}: try ${n} got no answer (${(e as Error).message})`);
            }
            if (w.__noResend) return out;
            await new Promise((r) => setTimeout(r, 300 * n));
            if (w.__seq !== seq) return out;
          }
          return out;
        },
        { open, to: `user_${room}`, then }
      );
      // never swallowed: a lost push looks exactly like a page that plays into his turn
      for (const l of lost) console.log(`  [rig] LOST ${new Date().toISOString().slice(11, 23)} ${l}`);
      return lost.length;
    },
    /** the next `n` turn pushes never reach the phone; `resend: false` = an agent from before 12-25, which sent each once */
    loseTurns: (n: number, resend = true) =>
      page.evaluate(([n, resend]) => Object.assign(window, { __loseTurns: n, __noResend: !resend }), [n, resend] as const),
    /** the agent's free_state RPC after a keyword commit ("… over"): today it shuts the phone's mic */
    freeState: (state: string, more: { words?: boolean } = {}) =>
      page.evaluate(
        ({ state, more, to }) =>
          (window as unknown as { __room: import('livekit-client').Room }).__room.localParticipant
            .performRpc({ destinationIdentity: to, method: 'free_state', payload: JSON.stringify({ state, ...more }) })
            .catch(() => 'err'),
        { state, more, to: `user_${room}` }
      ),
    /** early-start speech (12-23): the agent forwards one completed sentence of the reply being written
     *  (`reply_early`); `done` closes the stream. Returns the phone's answer ("ok", "ignored"). */
    early: (turn: string, seq: number, text: string, done = false) =>
      page.evaluate(
        ({ turn, seq, text, done, to }) =>
          (window as unknown as { __room: import('livekit-client').Room }).__room.localParticipant
            .performRpc({ destinationIdentity: to, method: 'reply_early', payload: JSON.stringify({ turn, seq, text, done }) })
            .catch((e: Error) => `err: ${e.message}`),
        { turn, seq, text, done, to: `user_${room}` }
      ),
    /** every cue_played the phone told this agent, in order */
    cuePlayed: () => page.evaluate(() => (window as unknown as { __cuePlayed: { kind: string; ago_ms: number }[] }).__cuePlayed),
    /** the agent from before the switch (false: UNSUPPORTED_METHOD for conv_mode) or the current one */
    convSupport: (on: boolean) => page.evaluate((o) => (window as unknown as { __setConv: (on: boolean) => void }).__setConv(o), on),
    /** every conv_mode the phone told this agent, in order */
    convModes: () => page.evaluate(() => (window as unknown as { __convs: string[] }).__convs),
    /** every line_back the phone told this agent, in order */
    lineBacks: () => page.evaluate(() => (window as unknown as { __lineBacks: { cut_ms: number; why: string }[] }).__lineBacks),
    /** any RPC the agent can make to the phone (voice_command with fields …): the phone's answer */
    call: (method: string, payload: Record<string, unknown>) =>
      page.evaluate(
        ({ method, payload, to }) =>
          (window as unknown as { __room: import('livekit-client').Room }).__room.localParticipant
            .performRpc({ destinationIdentity: to, method, payload: JSON.stringify(payload) })
            .catch((e: Error) => `err: ${e.message}`),
        { method, payload, to: `user_${room}` }
      ),
    /** every mute/unmute of the owner's microphone the room saw, and whether it is muted now */
    micEvents: () => page.evaluate(() => (window as unknown as { __micEvents: { muted: boolean; at: number }[] }).__micEvents),
    micMuted: () => page.evaluate(() => (window as unknown as { __micMuted: () => boolean | null }).__micMuted()),
    /** the agent says it serves this room, as the real one does once it can answer the phone's calls */
    serve: () => page.evaluate(() => (window as unknown as { __room: import('livekit-client').Room }).__room.localParticipant.setAttributes({ 'bifrost.serving': '1' })),
    /** the owner's mic coming into / leaving the room, in order */
    micPubs: () => page.evaluate(() => (window as unknown as { __micPubs: { on: boolean; at: number }[] }).__micPubs),
    /** every phone_mode the phone told this agent (hands-free or not; muted), in order */
    phoneModes: () => page.evaluate(() => (window as unknown as { __modes: { mode: string; muted?: boolean }[] }).__modes),
    /** every deck_state the phone sent (speaking + the words, for the agent's echo stripping) */
    deckStates: () => page.evaluate(() => (window as unknown as { __deck: { speaking: boolean; text?: string }[] }).__deck),
    commits: () => page.evaluate(() => (window as unknown as { __commits: number }).__commits),
    /** when each commit_turn reached the agent (its clock, like micPubs) */
    commitTimes: () => page.evaluate(() => (window as unknown as { __commitAt: number[] }).__commitAt),
    /** how the next commit_turns answer: slow, or not at all ("not-running") */
    setCommit: (c: { delayMs?: number; answer?: string }) =>
      page.evaluate((o) => ((window as unknown as { __commit: unknown }).__commit = o), c),
    /** what the voice agent does when it hears a deck command ("stop", "catch up" …): the phone's
     *  voice_command RPC */
    command: (cmd: string) =>
      page.evaluate(
        async ({ cmd, to }) => {
          const r = (window as unknown as { __room: import('livekit-client').Room }).__room;
          return r.localParticipant.performRpc({ destinationIdentity: to, method: 'voice_command', payload: JSON.stringify({ cmd }) });
        },
        { cmd, to: `user_${room}` }
      ),
  };
}

/** a thumb on the glass: touchStart, hold `ms`, touchEnd — the click is the browser's */
export async function touchTap(page: Page, sel: ReturnType<Page['getByRole']>, ms = 90) {
  const b = (await sel.boundingBox())!;
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}
