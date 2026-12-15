/* story.js — what the main film says and when (movie.html draws it). Everything time-bound lives here:
 * scene starts, the voice lines, the headlines, the chips, the footage cuts and the camera on the phone.
 * Footage seconds (CUT) are seconds from the first picture of that recording (record.sh → raw/<film>);
 * make.sh writes footage/<film>/NNNNN.jpg 30 a second from that same first picture. */
(function () {
  const T = { hook: 0, talk: 3.0, tree: 11.45, file: 17.45, how: 23.15, keys: 28.45, setup: 30.95, end: 36.55 };
  T.END = T.end + 4.0;
  window.TIMES = T;
  const R = window.REC || {};                     // the recording's own marks (make.sh: rec.js)
  const m = (film, k, d = 0) => ((R[film] || {})[k] ?? 0) + d;

  // ------------------------------------------------------------------------------------- the voice
  window.VO_LINES = [
    { t: 0.15, voice: 'narrator', text: 'Your own AI. Living on your own computers.' },
    { t: T.talk + 0.05, voice: 'narrator', text: 'Hold the tree, and talk. From anywhere.' },
    { t: T.talk + 2.35, voice: 'you', text: 'How did the backup go last night?' },
    { t: T.talk + 4.85, voice: 'app', text: 'Done at ten past three. Everything copied, no errors.' },
    { t: T.tree + 0.1, voice: 'narrator', text: 'Every computer you own, in one tree.' },
    { t: T.tree + 2.35, voice: 'narrator', text: 'Each with its own main session. Switch with one tap.' },
    { t: T.file + 0.1, voice: 'narrator', text: 'Send it a file. It sends a document back.' },
    { t: T.how + 0.15, voice: 'narrator', text: 'A small server you rent is the door.' },
    { t: T.how + 2.25, voice: 'narrator', text: 'Your computer dials out.' },
    { t: T.how + 3.85, voice: 'narrator', text: 'No open ports.' },
    { t: T.keys + 0.1, voice: 'narrator', text: 'Your keys. Your model, or a local one.' },
    { t: T.setup + 0.1, voice: 'narrator', text: 'Set up in three moves.' },
    { t: T.setup + 1.5, voice: 'narrator', text: 'The trunk.' },
    { t: T.setup + 2.45, voice: 'narrator', text: 'One line.' },
    { t: T.setup + 3.45, voice: 'narrator', text: 'One scan.' },
    { t: T.end + 0.35, voice: 'narrator', text: 'Yggdrasil. Your own AI. Free, for everyone.' },
  ];

  // --------------------------------------------------------------------------------- the headlines
  // *word* amber, _word_ green, | new line
  window.SCENES = [
    { at: 0.0, out: T.talk, head: 'Your own *AI.*', size: 150, top: 230, sub: 'living on your own computers.', subAt: 1.0 },
    { at: T.talk + 0.05, out: T.tree, kick: '01 · talk', head: 'Hold the tree.|*Talk.*', sub: 'from anywhere, by voice or typing.', subAt: T.talk + 1.6 },
    { at: T.tree + 0.05, out: T.file, kick: '02 · all your computers', head: 'Every computer.|*One tree.*', sub: 'each with its own main session.', subAt: T.tree + 2.35 },
    { at: T.file + 0.05, out: T.how, kick: '03 · files', head: 'Send a file.|Get a *document.*' },
    { at: T.how + 0.05, out: T.how + 2.2, kick: '04 · the door', head: 'A small server|you rent: the *door.*' },
    { at: T.how + 2.25, out: T.keys, kick: '04 · the door', head: 'Your computer|*dials out.*|_No_ _open_ _ports._', size: 92 },
    { at: T.keys + 0.05, out: T.setup, kick: 'yours', head: 'Your *keys.*|Your *model.*', sub: 'any provider, or a model on your own network.', subAt: T.keys + 0.6 },
    { at: T.setup + 0.05, out: T.end, kick: '05 · setup', head: 'Set up in|*three moves.*' },
  ];

  // -------------------------------------------------------------------------------- speech chips
  window.CHIPS = [
    { at: T.talk + 2.2, out: T.talk + 4.45, y: 1060, who: 'you', label: 'you, holding the tree', text: '“How did the backup go last night?”' },
    { at: T.talk + 4.8, out: T.tree - 0.2, y: 1060, who: 'app', label: 'your computer, out loud', text: '“Done at ten past three. Everything copied, no errors.”' },
  ];

  // -------------------------------------------------------------------------- the map, pills, cards
  window.MAP = { in: T.how - 0.05, out: T.keys - 0.1, trunk: T.how + 0.9, dial: T.how + 2.3, ports: T.how + 3.85 };
  window.PILLS = {
    out: T.setup, top: 820, note: 'the key stays on your computer.', noteAt: T.keys + 1.5,
    items: [
      { at: T.keys + 0.45, text: 'Anthropic' }, { at: T.keys + 0.55, text: 'OpenAI' }, { at: T.keys + 0.65, text: 'OpenRouter' },
      { at: T.keys + 0.75, text: 'Z AI' }, { at: T.keys + 0.85, text: '…' }, { at: T.keys + 1.25, text: 'or a local model', ok: true },
    ],
  };
  window.CARDS = {
    out: T.end + 0.1,
    items: [
      { at: T.setup + 1.5, y: 610, title: 'The trunk, on a small server', cmd: 'sudo bash trunk.sh --name trunk.example.org', type: 0.6 },   // v1.2.0, as on veraldar.org/start
      { at: T.setup + 2.45, y: 930, title: 'One line, on your computer', cmd: 'curl -fsSL \\\n  https://trunk.example.org/install/root.sh | bash', type: 0.9 },
      { at: T.setup + 3.45, y: 1250, title: 'One scan, with your phone', qr: 'footage/qr.png' },
    ],
  };
  window.ENDC = { at: T.end - 0.2 };

  // ---------------------------------------------------------------------------- footage + camera
  // CUT: [film second, recording second] — a straight line = real speed, steeper = faster. The recording
  // seconds are those of the run make.sh is given (talk + file: rec4, tree: rec5 of 12-15); another
  // recording = look at its sheet and set them again (the marks are in window.REC).
  window.CUT = {
    talk: [[0, 4.0], [T.talk, 4.0], [T.talk + 0.3, 4.6], [T.talk + 0.9, 5.5], [T.talk + 1.6, 7.7], [T.talk + 2.2, 8.9],
      [T.talk + 4.0, 10.7], [T.talk + 4.4, 11.7], [T.talk + 4.8, 14.1], [T.tree, 14.1 + (T.tree - T.talk - 4.8)]],
    tree: [[T.tree, 5.6], [T.tree + 0.4, 6.1], [T.tree + 1.6, 9.3], [T.tree + 1.8, 9.7], [T.tree + 1.9, 10.0], [T.tree + 3.5, 12.9],
      [T.tree + 3.6, 13.1], [T.tree + 4.0, 15.5], [T.tree + 4.2, 16.0], [T.tree + 4.6, 17.3], [T.file, 18.5]],
    file: [[T.file, 5.2], [T.file + 0.5, 6.0], [T.file + 0.9, 7.3], [T.file + 1.3, 8.2], [T.file + 2.1, 10.7], [T.file + 2.7, 13.3],
      [T.file + 2.9, 13.7], [T.how, 15.5]],
  };
  // the phone in its window: phone pixels (760 × 1519; the screen is 732 wide from 14, 1 CSS px = 1.777)
  const css = (x, y) => ({ fx: 14 + x * 1.777, fy: 14 + y * 1.777 });
  const FULL = { fx: 380, fy: 760, px: 540, py: 1183, s: 0.82 };
  const BAR = { fx: 380, fy: 1440, px: 540, py: 1720, s: 1.22 };        // the tree bar at the bottom of a home screen
  const ROWS = { ...css(206, 70), px: 540, py: 760, s: 1.3 };            // the roots list's rows
  const TOP = { ...css(206, 110), px: 540, py: 840, s: 1.4 };            // the first messages of a session
  const COMP = { ...css(206, 795), px: 540, py: 1700, s: 1.2 };          // the composer: paperclip, words
  const DOC = { ...css(206, 470), px: 540, py: 1230, s: 1.25 };          // the answer and the file it made
  window.CAM = {
    talk: [[T.talk, FULL], [T.talk + 0.7, FULL], [T.talk + 1.3, BAR], [T.tree, BAR]],
    tree: [[T.tree, FULL], [T.tree + 0.45, FULL], [T.tree + 0.75, ROWS], [T.tree + 1.7, ROWS], [T.tree + 1.95, FULL],
      [T.tree + 4.2, FULL], [T.tree + 4.6, TOP], [T.file, TOP]],
    file: [[T.file, FULL], [T.file + 0.8, FULL], [T.file + 1.15, COMP], [T.file + 2.2, COMP], [T.file + 2.8, DOC], [T.how, DOC]],
  };
  const WHIP = 1150;
  window.PHONE = function (t) {
    if (t < T.talk) {                            // the hook: the phone rises into place
      const u = span(t, 0.45, 0.9);
      return { film: 'talk', o: t > 0.4 ? 1 : 0, rot: lerp(9, 0, eo(u)), cam: { ...FULL, py: lerp(2600, FULL.py, back(u)) } };
    }
    if (t >= T.how + 0.55) return null;
    const film = t < T.tree ? 'talk' : t < T.file ? 'tree' : 'file';
    const cam = { ...kf(window.CAM[film], t) };
    // whips between films: out to the left, the next in from the right
    for (const b of [T.tree, T.file]) {
      if (t >= b - 0.2 && t < b) cam.px -= WHIP * eio(span(t, b - 0.2, 0.2));
      if (t >= b && t < b + 0.3) cam.px += WHIP * (1 - eo(span(t, b, 0.3)));
    }
    // into the map: the phone shrinks into the little phone at the top of it
    if (t >= T.how) {
      const u = eio(span(t, T.how, 0.5));
      return { film, o: 1 - span(t, T.how + 0.35, 0.2), cam: { fx: lerp(cam.fx, 380, u), fy: lerp(cam.fy, 760, u), px: lerp(cam.px, 540, u), py: lerp(cam.py, 685, u), s: lerp(cam.s, 0.18, u) } };
    }
    return { film, o: 1, cam };
  };
})();
