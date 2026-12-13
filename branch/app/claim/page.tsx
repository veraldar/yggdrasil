/** /claim — the trunk's claim face (set the admin user/password from the console's link), from
 *  the shared source. The gate lets this page through unauthenticated: it IS onboarding (the
 *  ticket rides the #t= fragment and never reaches a server log, as on the trunk). */
import TrunkFace from '@/components/trunk-face';

export default function ClaimPage() {
  return <TrunkFace face="claim" dataPage="claim" />;
}
