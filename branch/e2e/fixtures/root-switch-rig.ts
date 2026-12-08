/**
 * The switch-roots-by-voice rig (plan PLAN-root-switch.md, build B3): the BUILT app against an
 * in-process stand-in of home's brain — home's MAIN and one MAIN proxy per joined root (thor, hub
 * reachable; loki off), GET /root as home answers it, and C3 (POST /session/<id>/switch-line) with a
 * scripted answer per session (fast, slow, 404 …). The voice agent is a stand-in participant per
 * room on a PRIVATE LiveKit (sim/acceptance/root-switch-app-e2e.sh): it sends C1 (voice_command
 * switch / switch_dropped) the way the real agent will, and records what the phone sends back
 * (C2 expect_yes, deck_state, commit_turn). Nothing live is touched.
 */
import http from 'node:http';
import { resolve } from 'path';
import type { Browser } from '@playwright/test';
import { type BrainMsg, freePort, type privateLiveKit } from './visibility-rig';

export const HOME = 'ses_rs00000000000000000000000home';
export const PROXY = {
  thor: 'ses_rs00000000000000000000000thor',
  hub: 'ses_rs000000000000000000000000hub',
  loki: 'ses_rs00000000000000000000000loki',
} as const;
type RootName = keyof typeof PROXY;
const TITLE: Record<string, string> = {
  [HOME]: '[MAIN]',
  [PROXY.thor]: '[MAIN] thor',
  [PROXY.hub]: '[MAIN] hub',
  [PROXY.loki]: '[MAIN] loki',
};
const WORDS: Record<string, string> = {
  [HOME]: 'omarchy',
  [PROXY.thor]: 'thor',
  [PROXY.hub]: 'hub',
  [PROXY.loki]: 'loki',
};

/** what C3 answers for one session: after `delay` ms, `status`; a 200 appends `line` to that MAIN */
export type LinePlan = {
  delay: number;
  status: number;
  line: string;
  fallback?: boolean;
  /** a refusal's body (B2: an older root → 502 {root_status: 404}; a dead root → 502 without it) */
  body?: Record<string, unknown>;
};
export type LineAsk = { sid: string; body: Record<string, unknown>; at: number; id?: string };

let n = 0;
function msg(
  sid: string,
  role: 'user' | 'assistant',
  text: string,
  created: number,
  meta?: Record<string, unknown>
): BrainMsg {
  n++;
  return {
    info: {
      id: `msg_rs${String(n).padStart(8, '0')}`,
      role,
      sessionID: sid,
      ...(meta ? { meta } : {}),
      time: role === 'assistant' ? { created, completed: created + 1_000 } : { created },
    },
    parts: [{ type: 'text', text }],
  };
}

export async function standInHome() {
  const t0 = Date.now() - 3_600_000;
  const msgs: Record<string, BrainMsg[]> = {};
  for (const sid of [HOME, ...Object.values(PROXY)]) {
    const w = WORDS[sid];
    msgs[sid] = [];
    for (let i = 0; i < 3; i++) {
      msgs[sid].push(msg(sid, 'user', `${w} question ${i}`, t0 + i * 60_000));
      msgs[sid].push(
        msg(sid, 'assistant', `${w} answer ${i}: all quiet here.`, t0 + i * 60_000 + 5_000)
      );
    }
  }
  const lines: Record<string, LinePlan> = {};
  const asked: LineAsk[] = [];
  const reachable: Record<RootName, boolean> = { thor: true, hub: true, loki: false };
  const busy = new Set<string>();
  /** a session whose transcript GET hangs this long (a hung root: the poll goes through home) */
  const hang: Record<string, number> = {};
  const streams = new Set<http.ServerResponse>();
  const emit = (o: unknown) => {
    for (const r of streams) r.write(`data: ${JSON.stringify(o)}\n\n`);
  };
  const stamp = (sid: string) =>
    Math.max(Date.now(), (msgs[sid].at(-1)?.info.time.created || 0) + 1);
  const port = await freePort();
  const srv = http.createServer((req, res) => {
    const p = (req.url || '').split('?')[0];
    const json = (code: number, o: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    const m = p.match(/^\/session\/([^/]+)(\/[a-z-]+)?$/);
    const sid = m?.[1] || '';
    const tail = m?.[2] || '';
    if (req.method === 'GET' && p === '/session')
      return json(
        200,
        Object.keys(msgs).map((id) => ({ id, title: TITLE[id], time: { updated: Date.now() } }))
      );
    if (req.method === 'GET' && p === '/session/status')
      return json(200, Object.fromEntries([...busy].map((s) => [s, { type: 'busy' }])));
    if (req.method === 'GET' && p === '/root')
      return json(200, {
        name: 'omarchy',
        main: HOME,
        hardware: { os: 'linux', arch: 'x86_64', cpus: 8, mem_gb: 32 },
        roots: (Object.keys(PROXY) as RootName[]).map((r) => ({
          name: r,
          reachable: reachable[r],
          seen: Date.now(),
          main: `ses_remote_${r}_main`,
          main_proxy: PROXY[r],
        })),
      });
    if (req.method === 'GET' && p === '/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('data: {"type":"server.connected"}\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (sid && msgs[sid]) {
      if (req.method === 'GET' && !tail) return json(200, { id: sid, title: TITLE[sid] });
      if (req.method === 'GET' && tail === '/message') {
        if (hang[sid]) {
          setTimeout(() => json(502, { error: `${WORDS[sid]} did not answer` }), hang[sid]);
          return;
        }
        return json(200, msgs[sid]);
      }
      if (req.method === 'POST' && tail === '/abort') return json(200, true);
      if (req.method === 'POST' && tail === '/switch-line') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(raw);
          } catch {
            /* recorded as {} */
          }
          const ask: LineAsk = { sid, body, at: Date.now() };
          asked.push(ask);
          const plan = lines[sid] ?? {
            delay: 150,
            status: 200,
            line: `${WORDS[sid]} here. Anything for me?`,
          };
          setTimeout(() => {
            if (plan.status !== 200)
              return json(plan.status, plan.body ?? { error: `stand-in ${plan.status}` });
            const after = typeof body.heard_after === 'number' ? body.heard_after : 0;
            const waiting = msgs[sid].filter(
              (x) => x.info.role === 'assistant' && x.info.time.created > after
            ).length;
            const line = msg(sid, 'assistant', plan.line, stamp(sid), { switch_line: true });
            msgs[sid].push(line);
            ask.id = line.info.id;
            emit({ type: 'message.updated', properties: { sessionID: sid, info: line.info } });
            json(200, {
              line: plan.line,
              root: WORDS[sid],
              fallback: !!plan.fallback,
              waiting,
              id: line.info.id,
            });
          }, plan.delay);
        });
        return;
      }
    }
    return json(404, { error: 'not in the stand-in' });
  });
  await new Promise<void>((done) => srv.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${port}`,
    msgs,
    lines,
    asked,
    reachable,
    hang,
    /** a run starts in one MAIN that this phone did not send (its reply streams, unfinished) */
    startRun(sid: string, text: string) {
      busy.add(sid);
      const m = msg(sid, 'assistant', text, stamp(sid));
      delete m.info.time.completed;
      msgs[sid].push(m);
      emit({ type: 'message.updated', properties: { sessionID: sid, info: m.info } });
      return m.info.id;
    },
    /** …and ends: the reply is complete, the session idle */
    endRun(sid: string, id: string, text: string) {
      const m = msgs[sid].find((x) => x.info.id === id)!;
      m.parts = [{ type: 'text', text }];
      m.info.time.completed = Date.now();
      busy.delete(sid);
      emit({ type: 'message.updated', properties: { sessionID: sid, info: m.info } });
      emit({ type: 'session.idle', properties: { sessionID: sid } });
    },
    /** a finished reply lands in one MAIN (a reply that waits for the owner) */
    reply(sid: string, text: string) {
      const m = msg(sid, 'assistant', text, stamp(sid));
      msgs[sid].push(m);
      emit({ type: 'message.updated', properties: { sessionID: sid, info: m.info } });
      return m;
    },
    close() {
      for (const r of streams) r.end();
      srv.close();
    },
  };
}
export type Home = Awaited<ReturnType<typeof standInHome>>;

export type AgentCall = { method: string; payload: string; at: number; from: string };

/** the voice agent's stand-in in one room: sends C1 like the real agent, records the phone's RPCs */
export async function switchAgent(
  browser: Browser,
  lk: NonNullable<ReturnType<typeof privateLiveKit>>,
  room: string
) {
  const { AccessToken } = await import('livekit-server-sdk');
  const at = new AccessToken(lk.key, lk.secret, { identity: `agent-rs-${room}`, ttl: 3600 });
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true });
  const token = await at.toJwt();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent(`<html><body>stand-in agent ${room}</body></html>`);
  await page.evaluate(() => {
    const c = crypto as Crypto & { randomUUID?: () => string };
    if (!c.randomUUID)
      c.randomUUID = () =>
        'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
          const r = (Math.random() * 16) | 0;
          return (ch === 'x' ? r : (r & 3) | 8).toString(16);
        }) as `${string}-${string}-${string}-${string}-${string}`;
  });
  await page.addScriptTag({
    path: resolve(__dirname, '..', '..', 'node_modules/livekit-client/dist/livekit-client.umd.js'),
  });
  await page.evaluate(
    async ({ url, token }) => {
      const LK = (window as unknown as { LivekitClient: typeof import('livekit-client') })
        .LivekitClient;
      const r = new LK.Room();
      const w = window as unknown as { __room: unknown; __calls: AgentCall[]; __seen: string[] };
      w.__calls = [];
      w.__seen = [];
      for (const method of [
        'expect_yes',
        'phone_mode',
        'deck_state',
        'ptt_begin',
        'ptt_abort',
        'commit_turn',
      ]) {
        r.localParticipant.registerRpcMethod(method, async (d) => {
          w.__calls.push({ method, payload: d.payload, at: Date.now(), from: d.callerIdentity });
          return 'ok';
        });
      }
      r.on(LK.RoomEvent.ParticipantConnected, (p) => w.__seen.push(`+${p.identity}`));
      r.on(LK.RoomEvent.ParticipantDisconnected, (p) => w.__seen.push(`-${p.identity}`));
      r.on(LK.RoomEvent.TrackSubscribed, (_t, _p, who) => w.__seen.push(`track ${who.identity}`));
      await r.connect(url, token);
      w.__room = r;
    },
    { url: lk.url, token }
  );
  const phone = `user_${room}`;
  return {
    room,
    close: () => ctx.close(),
    /** C1 (or any voice command) to the phone in this room — its answer ("ok" / "unknown") */
    command: (payload: Record<string, unknown>) =>
      page.evaluate(
        async ({ payload, to }) => {
          const r = (window as unknown as { __room: import('livekit-client').Room }).__room;
          return r.localParticipant.performRpc({
            destinationIdentity: to,
            method: 'voice_command',
            payload: JSON.stringify(payload),
            responseTimeout: 8_000,
          });
        },
        { payload, to: phone }
      ),
    calls: (method?: string) =>
      page.evaluate(
        (m) =>
          (window as unknown as { __calls: AgentCall[] }).__calls.filter(
            (c) => !m || c.method === m
          ),
        method
      ),
    /** the phone's comings and goings in this room (+user_x, -user_x, track user_x) */
    seen: () => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen.slice()),
    /** the phone is in this room now */
    phoneIn: () =>
      page.evaluate(
        (to) =>
          [
            ...(
              window as unknown as { __room: import('livekit-client').Room }
            ).__room.remoteParticipants.values(),
          ].some((p) => p.identity === to),
        phone
      ),
    /** the phone publishes its mic here (hands-free on) */
    phoneMic: () =>
      page.evaluate((to) => {
        const r = (window as unknown as { __room: import('livekit-client').Room }).__room;
        const p = [...r.remoteParticipants.values()].find((x) => x.identity === to);
        return !!p && [...p.trackPublications.values()].some((t) => t.kind === 'audio');
      }, phone),
  };
}
export type Agent = Awaited<ReturnType<typeof switchAgent>>;
