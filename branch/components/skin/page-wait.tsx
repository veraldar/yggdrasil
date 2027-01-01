import { WAIT_LOOKS, type WaitLook } from '@/lib/skin/wait-look';

/** The drawings of the loading screen, one per skin: all of them are in the page's HTML (a few dozen empty elements, no file to load) and
 *  the mark on <html> shows one. Every moving part is an element of its own that only moves, scales or fades, so the browser can run it
 *  beside the page's start. The shapes are in styles/skin-wait.css. */
const DRAWINGS: Record<WaitLook, React.ReactNode> = {
  // a tree: the trunk grows, splits, splits again, and a leaf opens at every tip
  yggdrasil: (
    <>
      <i className="t" />
      <i className="b l" />
      <i className="b r" />
      <i className="u l" />
      <i className="u r" />
      <i className="w l" />
      <i className="w r" />
      <i className="f a" />
      <i className="f b2" />
      <i className="f c" />
      <i className="f d" />
    </>
  ),
  // Mochi: hops, lands soft, blinks
  blob: (
    <>
      <i className="sh" />
      <i className="bd">
        <i className="gl" />
        <i className="ey l" />
        <i className="ey r" />
        <i className="ck l" />
        <i className="ck r" />
        <i className="mo" />
      </i>
      <i className="dr" />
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
  // Vanta: an eye opens in the dark, looks, and the sound goes out on both sides
  vanta: (
    <>
      <i className="ar l a" />
      <i className="ar l b2" />
      <i className="ar r a" />
      <i className="ar r b2" />
      <i className="lid">
        <i className="ir">
          <i className="pu" />
        </i>
      </i>
      <i className="ln" />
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
    </>
  );
}
