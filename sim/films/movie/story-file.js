/* story-file.js — close-up "files": the paperclip, a PDF, a question, the document it makes, opened under the answer (rec4 file, 12-15). */
(function () {
  const FILM = 'file';
  const T = { talk: 0, end: 11.6 }; T.END = T.end; window.TIMES = T;
  window.VO_LINES = [
    { t: 0.2, voice: 'narrator', text: 'Tap the paperclip. Send it any file.' },
    { t: 3.6, voice: 'narrator', text: 'Ask about it.' },
    { t: 6.7, voice: 'narrator', text: 'It answers, and makes a document. It opens right there.' },
  ];
  window.SCENES = [
    { at: 0.0, out: 3.5, kick: 'files', head: 'Send it|*any file.*', sub: 'the paperclip takes it.', subAt: 0.9 },
    { at: 3.55, out: 6.5, kick: 'files', head: 'Ask about it.' },
    { at: 6.55, out: T.END + 1, kick: 'files', head: 'It makes|a *document.*', sub: 'it opens right there, on your phone.', subAt: 7.6 },
  ];
  window.CHIPS = [];
  window.CUT = { file: [[0, 5.2], [0.5, 5.7], [0.9, 6.1], [1.4, 7.3], [2.2, 8.0], [3.6, 8.5], [5.0, 10.7], [5.2, 10.9], [6.4, 13.3],
    [6.6, 13.7], [11.6, 15.5]] };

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

  window.CAM = { file: [[0, FULL], [1.2, FULL], [1.6, COMP], [5.2, COMP], [6.0, DOC], [T.END, DOC]] };
})();
