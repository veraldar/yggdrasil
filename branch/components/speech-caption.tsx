'use client';

/** The speaking card's caption (voice cursor spec, rules 3–5): the sentence being said, its words
 *  already said in ink, the current word lit in the mood's colour, the words to come dim; at most two
 *  lines, the lit word always on screen. Its own store subscription (lib/speech.ts caption store, one
 *  update per word from the deck's animation-frame loop): only this component re-renders per word. */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getCaption, getCaptionServer, subscribeCaption } from '@/lib/speech';
import { captionWindow } from '@/lib/speech-marks';

let ruler: CanvasRenderingContext2D | null = null;

/** characters that fit on the caption's two lines (the average width of lower-case prose) */
function measure(el: HTMLElement): number {
  if (!ruler) ruler = document.createElement('canvas').getContext('2d');
  const cs = getComputedStyle(el);
  if (!ruler) return 0;
  ruler.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const sample = 'the caption knows where it is, and so on ';
  const cw = ruler.measureText(sample).width / sample.length;
  const cpl = cw > 0 ? Math.floor(el.clientWidth / cw) : 0;
  return Math.max(0, cpl * 2 - 10); // a wrapped line leaves part of a word's width empty
}

export function SpeechCaption() {
  const c = useSyncExternalStore(subscribeCaption, getCaption, getCaptionServer);
  const box = useRef<HTMLDivElement>(null);
  const lit = useRef<HTMLElement>(null);
  const [budget, setBudget] = useState(0);
  const shown = useRef({ sentence: -1, start: -1 });
  const [nudge, setNudge] = useState(-1); // a window start forced by the layout check below

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setBudget(measure(el));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setBudget(measure(el)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // nothing heard yet (the reply's lead-in): the first sentence, all still to come
  const at = c ? (c.word ?? { start: c.sentence.start, end: c.sentence.start }) : null;
  let start = -1;
  if (c && at) {
    const prev = shown.current.sentence === c.sentence.start ? shown.current.start : -1;
    start = captionWindow(c.text, c.sentence, at, budget, Math.max(prev, nudge <= at.start ? nudge : -1));
    shown.current = { sentence: c.sentence.start, start };
  }

  // the guarantee behind the estimate: a lit word that wrapped past the second line moves the window
  useLayoutEffect(() => {
    const el = box.current;
    const w = lit.current;
    if (!c?.word || !el || !w) return;
    if (w.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 1 && start < c.word.start) setNudge(c.word.start);
  });

  if (!c || !at) return <div ref={box} className="oz-caption" aria-hidden="true" />;
  const cut = start > c.sentence.start;
  if (!c.word) {
    return (
      <div ref={box} className="oz-caption" aria-hidden="true" data-testid="speech-caption">
        <span className="tc">{c.text.slice(c.sentence.start, c.sentence.end)}</span>
      </div>
    );
  }
  // the mark holds the word itself: its trailing stop or comma (not said) stays with the dim rest
  const word = c.text.slice(c.word.start, c.word.end);
  const tail = /[.,;:!?…"'’”)\]]+$/.exec(word)?.[0] ?? '';
  const markEnd = tail.length < word.length ? c.word.end - tail.length : c.word.end;
  return (
    <div ref={box} className="oz-caption" aria-hidden="true" data-testid="speech-caption">
      {cut && '… '}
      <span className="said">{c.text.slice(start, c.word.start)}</span>
      <mark ref={lit} className="oz-mark">
        {c.text.slice(c.word.start, markEnd)}
      </mark>
      <span className="tc">{c.text.slice(markEnd, c.sentence.end)}</span>
    </div>
  );
}
