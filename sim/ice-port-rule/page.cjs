// page.cjs — Chromium (Playwright) is handed ONE remote ICE-TCP candidate per case (a hand-made answer, tcptype
// passive) and we watch what it does with it: is it in getStats() as a remote candidate, does ICE connect.
// The far end (stun-tcp.py) logs whether Chromium ever dialled it. Prints one JSON line per case + the version.
//   NODE_PATH=<playwright> node page.cjs '<JSON [{name, ip, port}]>'
'use strict';
const { chromium } = require('playwright');
const cases = JSON.parse(process.argv[2]);

(async () => {
  const browser = await chromium.launch({ args: ['--enable-logging=stderr', '--v=0', '--vmodule=*/p2p/*=1,*/pc/*=1'] });
  console.log(JSON.stringify({ chromium: browser.version() }));
  const page = await browser.newPage();
  await page.goto('about:blank');
  for (const c of cases) {
    const r = await page.evaluate(async ({ ip, port }) => {
      const pc = new RTCPeerConnection();
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      const fp = Array.from({ length: 32 }, (_, i) => ((i * 37 + 11) & 255).toString(16).padStart(2, '0').toUpperCase()).join(':');
      const m = pc.localDescription.sdp.split('\r\n').find((l) => l.startsWith('m=application'));
      const fam = ip.includes(':') ? 'IP6' : 'IP4';
      const ans = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS', m,
        'c=IN ' + fam + ' ' + ip, 'a=ice-ufrag:rigU', 'a=ice-pwd:rigpasswordrigpassword12', 'a=fingerprint:sha-256 ' + fp,
        'a=setup:passive', 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144',
        'a=candidate:1 1 tcp 2105524479 ' + ip + ' ' + port + ' typ host tcptype passive', 'a=end-of-candidates', ''].join('\r\n');
      let err = '';
      try { await pc.setRemoteDescription({ type: 'answer', sdp: ans }); } catch (e) { err = String(e.message || e); }
      const states = [];
      pc.oniceconnectionstatechange = () => states.push(pc.iceConnectionState);
      const t0 = Date.now();
      while (Date.now() - t0 < 6000 && !['connected', 'completed'].includes(pc.iceConnectionState)) await new Promise((r) => setTimeout(r, 100));
      const remote = [];
      const pairs = [];
      (await pc.getStats()).forEach((s) => {
        if (s.type === 'remote-candidate') remote.push(s.address + ':' + s.port + '/' + s.protocol);
        if (s.type === 'candidate-pair') pairs.push(s.state);
      });
      const ice = pc.iceConnectionState;
      pc.close();
      return { err, ice, states, remote, pairs };
    }, c);
    console.log(JSON.stringify({ name: c.name, ip: c.ip, port: c.port, ...r }));
  }
  await browser.close();
})();
