/** /login — the trunk's sign-in face (email + password [+ 2FA once enrolled]), from the shared
 *  source. The gate lets it through unauthenticated: it IS onboarding. Passkeys/OAuth ship
 *  disabled (empty providers — ljoolq's own login.html carries them commented out). */
import TrunkFace from '@/components/trunk-face';

export default function LoginPage() {
  return <TrunkFace face="login" dataPage="login" />;
}
