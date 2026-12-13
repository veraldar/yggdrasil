/** /trunk — the TRUNK-ADMIN FACE at ap (owner ruling 12-13, verbatim: "B that is the all point
 *  they both should be the same code separeatd instance of ygdrqsil"): the SAME shared
 *  frontend/trunk/devices.html + shell.js as ljoolq's /trunk (differ only by config), driven by
 *  THIS ap's registry through the /api/t/* adapters (public/t/s/ap-config.js maps the endpoints;
 *  no ljoolq contact — separate instances, one repo source). The walk is NOT here: it is the
 *  door's business on / (app/page.tsx:792 renders the Door while the tree-first state is not
 *  'done' — a new device walks there), and the face needs a live device credential: an unpaired
 *  visitor on /trunk gets the gate's /pair (as before), and shell.js's authed() sends a 401 to
 *  /pair (ap-config overrides loginPage) to sign in.
 *
 *  Embed: the committed copy public/t/s/devices.html (byte-equal to frontend/trunk/devices.html —
 *  app/trunk/assets.test.mjs enforces it) is read server-side and set as DOM — the markup rides
 *  the page in every deploy shape (dev, next start, standalone). shell.js dispatches on the first
 *  [data-page] element after DOMContentLoaded; the wrapper carries data-page="devices" (on the
 *  trunk the <body data-page> wins — same file, same dispatch, ljoolq byte-identical defaults).
 *  {{HOST}} in the markup is filled per config here, as the trunk fills it per config there.
 *
 *  Styling: /t/s/tokens.css + brand.css (the app's bundled globals carry the same bytes) + NOW
 *  shell.css — the console look (the walk is gone from this page, max-width no longer hurts).
 *  React hoists the <link>s. ap-config.js loads BEFORE shell.js — the API map is read at boot. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const devicesHtml = readFileSync(
  join(process.cwd(), 'public', 't', 's', 'devices.html'),
  'utf8'
).replaceAll('{{HOST}}', process.env.BIFROST_HOST_NAME || 'ap');

export default function TrunkPage() {
  return (
    <>
      <link rel="stylesheet" href="/t/s/tokens.css" />
      <link rel="stylesheet" href="/t/s/brand.css" />
      <link rel="stylesheet" href="/t/s/shell.css" />
      <div className="oz-trunk-admin" data-page="devices" dangerouslySetInnerHTML={{ __html: devicesHtml }} />
      <script src="/t/s/ap-config.js" />
      <script src="/t/s/shell.js" />
    </>
  );
}
