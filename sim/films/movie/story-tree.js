/* story-tree.js — close-up "tree": every computer in one list, another computer's MAIN, a typed turn there (rec5 tree, 12-15). */
(function () {
  const FILM = 'tree';
  const T = { talk: 0, end: 12.6 }; T.END = T.end; window.TIMES = T;
  window.VO_LINES = [
    { t: 0.2, voice: 'narrator', text: 'Every computer you own, in one list.' },
    { t: 3.6, voice: 'narrator', text: 'Tap one. Each has its own main session.' },
    { t: 7.6, voice: 'narrator', text: 'Ask it anything. It answers from that computer.' },
  ];
  window.SCENES = [
    { at: 0.0, out: 3.5, kick: 'all your computers', head: 'Every computer.|*One list.*' },
    { at: 3.55, out: 7.4, kick: 'all your computers', head: 'Tap one.|Its own *main.*', sub: 'each computer has its own main session.', subAt: 4.3 },
    { at: 7.45, out: T.END + 1, kick: 'all your computers', head: 'Ask it.|It answers *from there.*', size: 84 },
  ];
  window.CHIPS = [];
  window.CUT = { tree: [[0, 5.0], [0.9, 5.9], [1.2, 6.2], [3.3, 9.3], [3.6, 9.7], [3.8, 10.0], [6.8, 12.9], [7.0, 13.1], [7.4, 13.6],
    [8.4, 15.5], [8.7, 16.0], [9.6, 17.3], [12.6, 20.3]] };

  // the phone in its window: phone pixels (760 × 1519; the screen is 732 wide from 14, 1 CSS px = 1.777)
  const css = (x, y) => ({ fx: 14 + x * 1.777, fy: 14 + y * 1.777 });
  const FULL = { fx: 380, fy: 760, px: 540, py: 1183, s: 0.82 };
  const BAR = { fx: 380, fy: 1440, px: 540, py: 1720, s: 1.22 };
  const ROWS = { ...css(206, 70), px: 540, py: 760, s: 1.3 };
  const TOP = { ...css(206, 110), px: 540, py: 840, s: 1.4 };
  const COMP = { ...css(206, 795), px: 540, py: 1700, s: 1.2 };
  const DOC = { ...css(206, 470), px: 540, py: 1230, s: 1.25 };
  window.NORAIL = true;
  window.PHONE = function (t) {
    const cam = { ...kf(window.CAM[FILM], t) };
    const u = span(t, 0, 0.55);
    cam.py = lerp(cam.py + 1300, cam.py, back(u));
    return { film: FILM, o: 1, rot: lerp(6, 0, eo(u)), cam };
  };

  window.CAM = { tree: [[0, FULL], [1.1, FULL], [1.45, ROWS], [3.3, ROWS], [3.65, FULL], [8.6, FULL], [9.1, TOP], [T.END, TOP]] };
})();
