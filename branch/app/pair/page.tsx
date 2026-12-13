/** /pair — the trunk's pair face (add a phone with the QR), from the shared source. Both halves
 *  live here exactly as on the trunk: an admin opens it to mint (step-up-less on ap, the device
 *  credential is the law), a phone opens it with the QR's fragment to redeem. The old React pair
 *  page is superseded by this shared face (owner ruling 12-13: same onboarding for both trunks). */
import TrunkFace from '@/components/trunk-face';

export default function PairPage() {
  return <TrunkFace face="pair" dataPage="pair" />;
}
