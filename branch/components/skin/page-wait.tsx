import { WAIT_LOOKS, type WaitLook } from '@/lib/skin/wait-look';

/** What the loading screen can show (lib/skin/wait-look.ts): all of it is in the page's HTML (a few dozen empty elements, no file to load) and
 *  the mark on <html> shows one. Every moving part is an element of its own that only moves, scales or fades, so the browser can run it
 *  beside the page's start. The shapes are in styles/skin-wait.css. */
const DRAWINGS: Record<WaitLook, React.ReactNode> = {
  // the logo (docs/brand/fork-mono.svg): the trunk grows up into its long bough, then the short one
  yggdrasil: (
    <>
      <i className="lw a">
        <i className="lg" />
      </i>
      <i className="lw b">
        <i className="lg" />
      </i>
    </>
  ),
  // Akari ("light"): the striped sun comes up inside its ring
  akari: (
    <>
      <i className="rg" />
      <i className="sky">
        <i className="sun">
          <i className="st" />
        </i>
      </i>
      <i className="hz" />
      <i className="sp a" />
      <i className="sp b2" />
    </>
  ),
  // Vanta: a cyber eye comes online — a targeting ring, brackets, a scan line, and the picture tears in cyan and magenta
  vanta: (
    <>
      <i className="rg a" />
      <i className="rg b" />
      <i className="br" />
      {['c', 'm', 'w'].map((k) => (
        <i key={k} className={`gh ${k}`}>
          <i className="lid">
            <i className="ir" />
          </i>
        </i>
      ))}
      <i className="sl a" />
      <i className="sl b" />
      <i className="sc" />
      <i className="da l" />
      <i className="da r" />
    </>
  ),
};

export function WaitDrawings() {
  return (
    <>
      {WAIT_LOOKS.map((l) => (
        <div key={l} className="oz-wd" data-wait={l} aria-hidden="true">
          {DRAWINGS[l]}
        </div>
      ))}
      {/* the skin's own picture (contract 1.3 `wait`): the figure, its eyes shut for a moment, and what floats around it */}
      <div className="oz-wd" data-wait="pic" aria-hidden="true">
        <i className="sh" />
        <i className="hop">
          <i className="p p1" />
          <i className="p p2" />
        </i>
        <i className="p p3" />
      </div>
    </>
  );
}
