/* story-talk.js — close-up "talk": hold the tree, speak, let go, hear the answer (rec4 talk, 12-15). */
(function () {
  const FILM = 'talk';
  const T = { talk: 0, end: 13.2 }; T.END = T.end; window.TIMES = T;
  window.VO_LINES = [
    { t: 0.2, voice: 'narrator', text: 'Hold the tree, and talk.' },
    { t: 2.3, voice: 'you', text: 'How did the backup go last night?' },
    { t: 4.4, voice: 'narrator', text: 'Let go.' },
    { t: 5.9, voice: 'app', text: 'Done at ten past three. Everything copied, no errors.' },
    { t: 9.7, voice: 'narrator', text: 'It answers out loud, from your own computer.' },
  ];
  window.SCENES = [
    { at: 0.0, out: 4.3, kick: 'talk', head: 'Hold the tree.|*Talk.*', sub: 'hold, speak, let go.', subAt: 0.9 },
    { at: 4.35, out: 9.55, kick: 'talk', head: 'Let go.|It answers *out loud.*', size: 84 },
    { at: 9.6, out: T.END + 1, kick: 'talk', head: 'From your own|*computer.*', sub: 'on your phone, from anywhere.', subAt: 10.4 },
  ];
  window.CHIPS = [
    { at: 2.2, out: 4.45, y: 1060, who: 'you', label: 'you, holding the tree', text: '“How did the backup go last night?”' },
    { at: 5.8, out: 9.6, y: 1060, who: 'app', label: 'your computer, out loud', text: '“Done at ten past three. Everything copied, no errors.”' },
  ];
  window.CUT = { talk: [[0, 4.4], [1.3, 5.4], [1.9, 7.7], [2.3, 8.9], [4.1, 10.7], [4.6, 11.7], [5.5, 14.1], [10.9, 19.3], [13.2, 19.35]] };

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

  window.CAM = { talk: [[0, FULL], [1.0, FULL], [1.6, BAR], [T.END, BAR]] };
})();
