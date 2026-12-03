// ice-tcp-browser-e2e.cjs — REAL browsers open the pinned channel's "tun" data channel to a bridge over
// relayed ICE-TCP only (driven by sim/ice-tcp-browser-e2e.sh; the bridge is bridge::dtls_load::browser_rig).
//   node sim/ice-tcp-browser-e2e.cjs <rig.json> <engine,engine…>
// The network of a trunk, in one machine: the bridge's answer names its ICE-TCP candidate (127.0.0.2:443,
// "the trunk's :443"); a relay on this machine's LAN address stands in for the trunk and hands each
// connection to the bridge's ICE-TCP listener FROM LOOPBACK — what the trunk link does on a root. The
// answer's UDP candidate is dropped (behind a trunk the box's UDP is unreachable): TCP is the only way.
// Firefox runs with its shipped default media.peerconnection.ice.loopback=false (ljoolq 12-03: it dropped
// the bridge's loopback XOR-MAPPED-ADDRESS and never opened the channel). Exit 1 if any engine fails.
'use strict';
const pw = require('playwright');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');

const [rigFile, enginesArg] = process.argv.slice(2);
const rig = JSON.parse(fs.readFileSync(rigFile, 'utf8'));
const engines = (enginesArg || 'firefox,chromium').split(',');
const log = (...m) => console.log(new Date().toISOString().slice(11, 23), ...m);

/** a LAN (non-loopback IPv4) address of this machine: where the browser dials "the trunk" */
function lanIp() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  throw new Error('no non-loopback IPv4 address here');
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>ice-tcp e2e</title><script>
window.openTun = async (bridge, token, from, to) => {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const dc = pc.createDataChannel('tun', { ordered: true });
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((done) => {            // the same 1.5 s gathering window as lib/pinned.ts
    if (pc.iceGatheringState === 'complete') return done();
    const t = setTimeout(done, 1500);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); done(); } });
  });
  const r = await fetch(bridge + '/offer', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(pc.localDescription) });
  if (!r.ok) return { ok: false, why: 'offer ' + r.status };
  const ans = await r.json();
  const lines = ans.sdp.split('\\r\\n');
  ans.sdp = lines.filter((l) => !(l.startsWith('a=candidate') && / udp /i.test(l)))
    .map((l) => (l.startsWith('a=candidate') ? l.replace(from, to) : l)).join('\\r\\n');
  await pc.setRemoteDescription(ans);
  const t0 = performance.now();
  const ok = await new Promise((done) => {
    const t = setTimeout(() => done(false), 15000);
    dc.onopen = () => { clearTimeout(t); done(true); };
  });
  const ms = Math.round(performance.now() - t0);
  const pairs = [];
  (await pc.getStats()).forEach((s) => { if (s.type === 'candidate-pair') pairs.push(s.state); });
  pc.close();
  return { ok, ms, pairs: pairs.join(',') };
};
</script>`;

(async () => {
  const ip = lanIp();
  const [, bridgePort] = rig.http.split(':');
  const [iceHost, icePort] = rig.ice.split(':');
  // "the trunk": every connection to it goes on to the bridge's ICE-TCP listener from loopback
  let relayed = 0;
  const relay = net.createServer((c) => {
    relayed++;
    const u = net.connect({ host: iceHost, port: Number(icePort) });
    c.pipe(u).pipe(c);
    const end = () => { c.destroy(); u.destroy(); };
    c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end);
  });
  await new Promise((r) => relay.listen(0, ip, r));
  const to = `${ip} ${relay.address().port}`;
  const from = rig.advertised.replace(':', ' ');
  const site = http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${site.address().port}`;
  log(`bridge 127.0.0.1:${bridgePort} · ICE-TCP "${from}" → relay ${to} → ${rig.ice} (from loopback)`);
  let fail = 0;
  for (const name of engines) {
    const prefs = name === 'firefox' ? { firefoxUserPrefs: { 'media.peerconnection.ice.loopback': false } } : {};
    const b = await pw[name].launch(prefs);
    const page = await (await b.newContext()).newPage();
    await page.goto(origin + '/');
    for (let i = 1; i <= 3; i++) {
      const before = relayed;
      const r = await page.evaluate(([br, tok, f, t]) => window.openTun(br, tok, f, t), [`http://127.0.0.1:${bridgePort}`, rig.token, from, to]);
      const relayedNow = relayed - before;
      log(`${name} #${i}: tun ${r.ok ? `OPEN in ${r.ms} ms` : 'NEVER opened (15 s)'} · ICE-TCP connections relayed: ${relayedNow} · pairs: ${r.pairs || r.why}`);
      if (!r.ok || relayedNow === 0) fail++;
    }
    await b.close();
  }
  relay.close(); site.close();
  log(fail ? `VERDICT: RED (${fail} failed)` : 'VERDICT: GREEN — every engine opened the channel over relayed ICE-TCP');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('e2e error:', e.message); process.exit(2); });
