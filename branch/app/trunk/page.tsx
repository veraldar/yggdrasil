/** /trunk — the trunk-admin face (devices), from the shared source. See components/trunk-face.tsx
 *  for the seam; owner ruling 12-13 verbatim in app/trunk/page.test.mjs. The walk is retired:
 *  this page never served the Door again. */
import TrunkFace from '@/components/trunk-face';

export default function TrunkPage() {
  return <TrunkFace face="devices" dataPage="devices" />;
}
