/** A v1 trunk's door in front of the app whose pinned channel NEVER opens (12-31: the home bridge offered no address
 *  the browser could reach): the page is marked as a trunk page, the directory knows the box's key, every /offer is
 *  answered with that right key, and the one candidate in the answer leads nowhere. The browser's WebRTC and the app's
 *  service worker are the real ones. The tree is made up: home "home" and a joined root "hub" with a MAIN.
 *  `log`: every request that got here, with its time — what the page's fetches really did. */
import http from 'node:http';

const FP = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0').toUpperCase()).join(':');
const HUB_MAIN = { id: 'ses_hubmain', proxy: 'ses_hubproxy', title: '[MAIN] hub', busy: false };
const TREE = {
  home: { name: 'home', os: 'linux', running: 0, theme: 'aether', theme_rev: 0, main: 'ses_homemain' },
  roots: [
    { id: 'hub', name: 'hub', os: 'macos', reachable: true, theme: 'aether', theme_rev: 0, running: 1, main: HUB_MAIN.id, main_proxy: HUB_MAIN.proxy },
  ],
  joins: [],
};

function answerTo(offer) {
  const m = offer.split('\r\n').find((l) => l.startsWith('m=application'));
  const mid = /a=mid:(\S+)/.exec(offer)[1];
  return ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', `a=group:BUNDLE ${mid}`, 'a=msid-semantic: WMS', m,
    'c=IN IP4 127.0.0.1', 'a=ice-ufrag:rigU', 'a=ice-pwd:rigpasswordrigpassword12', `a=fingerprint:sha-256 ${FP}`,
    'a=setup:passive', `a=mid:${mid}`, 'a=sctp-port:5000', 'a=max-message-size:262144',
    'a=candidate:1 1 udp 2105524479 127.0.0.1 9 typ host', 'a=end-of-candidates', ''].join('\r\n');
}

export async function noChannelDoor(app) {
  const target = new URL(app);
  const log = [];
  const srv = http.createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    log.push({ at: Date.now(), method: req.method, path });
    const json = (body, ms = 0) =>
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
      }, ms);
    if (path === '/t/me/roots')
      return json([{ id: 'rt_home', name: 'home', online: true, has_app: true, has_voice: true, dtls_fp: `sha-256 ${FP}`, door: true }]);
    if (path === '/t/roots/pending') return json([]);
    if (path === '/offer') {
      let b = '';
      for await (const c of req) b += c;
      return json({ type: 'answer', sdp: answerTo(JSON.parse(b).sdp) });
    }
    if (path === '/api/roots') return json(TREE, 100);
    if (path === '/api/roots/hub/sessions') return json({ root: 'hub', reachable: true, main: HUB_MAIN, sessions: [] }, 600);
    if (path === '/api/roots/hub/artifacts') return json({ reachable: true, artifacts: [] }, 100);
    const up = http.request(
      { host: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers },
      (r) => {
        const h = { ...r.headers };
        if (/text\/html/.test(h['content-type'] || '')) h['set-cookie'] = [...[h['set-cookie'] || []].flat(), 'bifrost_mode=trunk; Path=/'];
        res.writeHead(r.statusCode, h);
        r.pipe(res);
      }
    );
    up.on('error', () => res.headersSent || res.writeHead(502).end());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    log,
    close: () => (srv.closeAllConnections(), new Promise((ok) => srv.close(ok))),
  };
}
