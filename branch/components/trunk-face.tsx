/** The trunk's faces, ap-side — ONE embed component for every admin/onboarding face (owner
 *  ruling 12-13: "they should both allow the same logic … everything admin trunk. The onboarding
 *  of the trunk should be the same for both trunks."). The committed copy in public/t/s/<face>.html
 *  is byte-equal to frontend/trunk/<face>.html (app/trunk/assets.test.mjs enforces the css/js
 *  subset + this pattern via page.test.mjs); {{HOST}} is filled per config, as the trunk fills it.
 *  shell.js dispatches on the first [data-page] element (boot waits for DOMContentLoaded); the
 *  wrapper carries it. ap-config.js loads BEFORE shell.js (the API map is read at boot).
 *  Styling: /t/s/tokens.css + brand.css + shell.css — the console look (React hoists the <link>s;
 *  the app's bundled globals carry the same token/brand bytes). No walk anywhere: the Door is
 *  retired from ap's product paths. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const trunkFaceHtml = (face: string, dataPage: string): string =>
  readFileSync(join(process.cwd(), 'public', 't', 's', `${face}.html`), 'utf8').replaceAll(
    '{{HOST}}',
    process.env.BIFROST_HOST_NAME || 'ap'
  );

export default function TrunkFace({ face, dataPage }: { face: string; dataPage: string }) {
  return (
    <>
      <link rel="stylesheet" href="/t/s/tokens.css" />
      <link rel="stylesheet" href="/t/s/brand.css" />
      <link rel="stylesheet" href="/t/s/shell.css" />
      <div className="oz-trunk-face" data-page={dataPage} dangerouslySetInnerHTML={{ __html: trunkFaceHtml(face, dataPage) }} />
      <script src="/t/s/ap-config.js" />
      <script src="/t/s/shell.js" />
    </>
  );
}
