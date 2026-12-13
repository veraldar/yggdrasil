/** /account — the trunk's account face (email/password/2FA/recovery management), from the shared
 *  source. Needs a session (console) or device credential — the gate bounces strangers to /pair,
 *  as it always did. */
import TrunkFace from '@/components/trunk-face';

export default function AccountPage() {
  return <TrunkFace face="account" dataPage="account" />;
}
