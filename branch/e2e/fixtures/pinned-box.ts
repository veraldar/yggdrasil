/**
 * The phone's two roads to the box, on loopback: an https front (the trunk's TLS, "edge") and the
 * PINNED channel (lib/pinned.ts) — with a real browser, the app's real service worker, real carrier
 * and real speech route. Only the wire under them is a stand-in: the page's RTCPeerConnection is a
 * fake whose data channel rides a websocket to this file, which does what the box's bridge does with
 * its frames (trunk/src/bridge.rs tunnel_frame, ap.rs tunnel_stream): one TCP connection to the app
 * per OPEN, DATA both ways, CLOSE drops it.
 *
 * The test drives what goes wrong: `stall()` (the channel carries nothing either way and nobody is
 * told — a dead radio), `cut()` (the channel closes). And `speechDoor()` is the Mac's speech server:
 * one generation at a time, a second one RESETS the first (as the real one does), its first byte
 * when the test says. Never a live door.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

type Sock = {
  on: (e: string, f: (d: Buffer) => void) => void;
  send: (b: Buffer) => void;
  close: () => void;
  readyState: number;
};
// next ships a copy of `ws`: no new dependency
const { WebSocketServer } = createRequire(__filename)('next/dist/compiled/ws') as {
  WebSocketServer: new (o: { noServer: boolean }) => {
    handleUpgrade: (r: http.IncomingMessage, s: unknown, h: Buffer, f: (ws: Sock) => void) => void;
  };
};

export const FP = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0').toUpperCase()).join(':');

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;
const mux = (kind: number, id: number, b: Buffer = Buffer.alloc(0)) => {
  const h = Buffer.alloc(5);
  h[0] = kind;
  h.writeUInt32BE(id, 1);
  return Buffer.concat([h, b]);
};

export type Gen = {
  text: string;
  /** a worn skin look's voice, as the route passed it on */
  voice?: string;
  speed?: number;
  at: number;
  firstAt: number;
  endedAt: number;
  end: '' | 'done' | 'aborted' | 'reset' | 'error';
};

/** the speech server: `firstByteMs` of synthesis, then `secs` of a quiet tone */
export async function speechDoor() {
  const door = { firstByteMs: 300, secs: 2, headFirst: false, fail: false, gens: [] as Gen[], url: '', close: () => {} };
  let running: { g: Gen; res: http.ServerResponse } | null = null;
  const srv = http.createServer(async (req, res) => {
    if (req.method === 'GET') return void res.writeHead(404).end('{}'); // no list of voices, as on the Mac today
    let b = '';
    for await (const c of req) b += c;
    const { input, voice, speed } = JSON.parse(b);
    const g: Gen = { text: input, voice, speed, at: Date.now(), firstAt: 0, endedAt: 0, end: '' };
    door.gens.push(g);
    const end = (how: Gen['end']) => {
      if (g.end) return;
      g.end = how;
      g.endedAt = Date.now();
      if (running?.g === g) running = null;
    };
    if (door.fail) {
      g.end = 'error';
      return void res.writeHead(500).end('no voice');
    }
    if (running) {
      const r = running;
      r.g.end = 'reset';
      r.g.endedAt = Date.now();
      r.res.destroy();
    }
    running = { g, res };
    res.on('close', () => end(res.writableFinished ? 'done' : 'aborted'));
    const head = () => res.writeHead(200, { 'content-type': 'application/octet-stream', 'X-Sample-Rate': '24000' });
    if (door.headFirst) {
      head();
      res.flushHeaders();
    }
    await new Promise((r) => setTimeout(r, door.firstByteMs));
    if (g.end) return;
    if (!door.headFirst) head();
    g.firstAt = Date.now();
    const pcm = Buffer.alloc(Math.round(24_000 * 2 * door.secs));
    for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(900 * Math.sin((2 * Math.PI * 220 * i) / 24000)), i * 2);
    for (let o = 0; o < pcm.length && !g.end; o += 24_000) {
      res.write(pcm.subarray(o, o + 24_000));
      await new Promise((r) => setTimeout(r, 20));
    }
    res.end();
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  door.url = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  door.close = () => {
    srv.closeAllConnections();
    srv.close();
  };
  return door;
}

export type Ask = { via: 'edge' | 'pinned'; method: string; path: string; at: number; head: string };

/** the front: https → `appUrl`, the pinned channel's /offer and its frames */
export async function pinnedBox(appUrl: string) {
  const dir = mkdtempSync(join(homedir(), '.cache', 'pinned-box-'));
  const ssl = spawnSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', 'k.pem', '-out', 'c.pem'],
    { cwd: dir, encoding: 'utf8' }
  );
  if (ssl.status !== 0) throw new Error(`openssl: ${ssl.stderr}`);
  const app = new URL(appUrl);
  const asks: Ask[] = [];
  /** ms a request is held before it reaches the app over the pinned channel (null: at once) */
  const box = { hold: (_path: string): number => 0, offers: true };
  type Chan = { ws: Sock; dead: boolean; socks: Map<number, net.Socket> };
  const chans = new Set<Chan>();

  const srv = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    const path = req.url || '/';
    if (path === '/offer') {
      if (!box.offers) return void res.writeHead(502).end();
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ type: 'answer', sdp: `v=0\r\na=fingerprint:sha-256 ${FP}\r\n` }));
    }
    if (path.startsWith('/api/'))
      asks.push({ via: 'edge', method: req.method || '', path, at: Date.now(), head: JSON.stringify(req.headers) });
    const up = http.request(
      { host: app.hostname, port: app.port, path, method: req.method, headers: { ...req.headers, host: app.host, 'x-forwarded-proto': 'https' } },
      (r) => {
        res.writeHead(r.statusCode || 502, r.headers);
        r.pipe(res);
        r.on('error', () => res.destroy());
      }
    );
    up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  const wss = new WebSocketServer({ noServer: true });
  srv.on('upgrade', (req, s, h) => {
    if (req.url !== '/__tun') return void s.destroy();
    wss.handleUpgrade(req, s, h, (ws) => {
      const c: Chan = { ws, dead: false, socks: new Map() };
      chans.add(c);
      const out = (b: Buffer) => {
        if (!c.dead && ws.readyState === 1) ws.send(b);
      };
      ws.on('message', (d) => {
        if (c.dead) return;
        const kind = d[0];
        const id = d.readUInt32BE(1);
        const body = d.subarray(5);
        if (kind === OPEN) {
          const text = body.toString();
          const [method, path] = text.split(' ');
          asks.push({ via: 'pinned', method, path, at: Date.now(), head: text });
          // as ap.rs rewrite_head: one request per connection
          const head = text.replace(/\r\nhost: [^\r]*/i, `\r\nHost: ${app.host}\r\nConnection: close\r\nX-Forwarded-Proto: https`);
          const t = net.connect(Number(app.port), app.hostname);
          c.socks.set(id, t);
          const early: Buffer[] = [];
          (t as unknown as { early: Buffer[] | null }).early = early;
          setTimeout(() => {
            if (t.destroyed) return;
            t.write(head);
            for (const x of early) t.write(x);
            (t as unknown as { early: Buffer[] | null }).early = null;
          }, box.hold(path));
          t.on('data', (b) => {
            for (let o = 0; o < b.length; o += 16_384) out(mux(DATA, id, b.subarray(o, o + 16_384)));
          });
          t.on('error', () => {});
          t.on('close', () => {
            if (c.socks.delete(id)) out(mux(CLOSE, id));
          });
        } else if (kind === DATA) {
          const t = c.socks.get(id) as (net.Socket & { early?: Buffer[] | null }) | undefined;
          if (t?.early) t.early.push(Buffer.from(body));
          else t?.write(body);
        } else if (kind === CLOSE) {
          const t = c.socks.get(id);
          c.socks.delete(id);
          t?.destroy();
        }
      });
      ws.on('close', () => {
        chans.delete(c);
        // a dead radio: the box learns nothing of the phone's side, its requests go on
        if (!c.dead) for (const t of c.socks.values()) t.destroy();
      });
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const origin = `https://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  return {
    origin,
    asks,
    box,
    /** the asks for one path, oldest first */
    of: (path: string) => asks.filter((a) => a.path.split('?')[0] === path),
    stall: () => chans.forEach((c) => (c.dead = true)),
    cut: () => chans.forEach((c) => c.ws.close()),
    close: () => {
      for (const c of chans) for (const t of c.socks.values()) t.destroy();
      srv.closeAllConnections();
      srv.close();
    },
  };
}

/** before any script of the app: a paired phone (the pin), the fake peer, and what the speaker did */
/** `room`: a real LiveKit room too (hands-free) — only the pinned channel's connection is the stand-in,
 *  told by its config, `{ iceServers: [] }` and nothing else (lib/pinned.ts) */
export async function pairedPhone(page: Page, opts: { room?: boolean } = {}) {
  await page.addInitScript(
    ({ fp, room }) => {
      localStorage.setItem('bifrost.pin', JSON.stringify({ fp, bridge: '', box: 'box', deviceId: 'dev_t', pairedAt: '' }));
      if (!room) localStorage.setItem('bifrost-voice-test', '1');
      localStorage.setItem('bifrost-door', 'v2');
      localStorage.setItem('bifrost-first-turn', '1');
      const WS = window.WebSocket;
      class DC {
        ws: WebSocket | null = null;
        readyState = 'connecting';
        binaryType = 'arraybuffer';
        onopen: (() => void) | null = null;
        onclose: (() => void) | null = null;
        onmessage: ((e: { data: unknown }) => void) | null = null;
        get bufferedAmount() {
          return this.ws?.bufferedAmount || 0;
        }
        dial() {
          const ws = new WS(`wss://${location.host}/__tun`);
          this.ws = ws;
          ws.binaryType = 'arraybuffer';
          ws.onopen = () => {
            this.readyState = 'open';
            this.onopen?.();
          };
          ws.onmessage = (e) => this.onmessage?.({ data: e.data });
          ws.onclose = () => {
            if (this.readyState === 'closed') return;
            this.readyState = 'closed';
            this.onclose?.();
          };
        }
        send(b: ArrayBuffer) {
          this.ws!.send(b);
        }
        close() {
          this.readyState = 'closed';
          this.ws?.close();
        }
      }
      class PC extends EventTarget {
        dc = new DC();
        // defined, not assigned: LiveKit's adapter puts getters of these on the prototype
        constructor() {
          super();
          for (const [k, value] of [['iceGatheringState', 'complete'], ['connectionState', 'new']])
            Object.defineProperty(this, k, { value });
        }
        createDataChannel() {
          return this.dc;
        }
        async createOffer() {
          return { type: 'offer', sdp: 'v=0\r\n' };
        }
        async setLocalDescription(value: unknown) {
          Object.defineProperty(this, 'localDescription', { value, configurable: true });
        }
        async setRemoteDescription() {
          this.dc.dial();
        }
        async getStats() {
          return new Map();
        }
        close() {
          this.dc.close();
        }
      }
      const Real = window.RTCPeerConnection;
      const pinned = (c?: RTCConfiguration) => !!c && Object.keys(c).length === 1 && c.iceServers?.length === 0;
      (window as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = room
        ? new Proxy(Real, { construct: (_t, [c]) => (pinned(c) ? new PC() : new Real(c)) })
        : PC;
      // the speaker: every moment an audio element really advanced (not only play() called)
      const w = window as unknown as { __heard: number[] };
      w.__heard = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...a: []) {
        const el = this as HTMLMediaElement & { __w?: boolean };
        if (!el.__w) {
          el.__w = true;
          el.addEventListener('timeupdate', () => {
            if (el.currentTime > 0.05 && !el.paused) w.__heard.push(Date.now());
          });
        }
        return play.apply(this, a);
      };
    },
    { fp: FP, room: !!opts.room }
  );
}
