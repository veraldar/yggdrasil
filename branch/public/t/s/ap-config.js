// ap's endpoint override for the SHARED trunk shell (owner ruling 12-13, verbatim: "B that is the
// all point they both should be the same code separeatd instance of ygdrqsil" and "they should
// both allow the same logic of listing devices, setting admin user/password, adding phone with
// QR, listing devices, removing devices,... everything admin trunk. The onboarding of the trunk
// should be the same for both trunks."). The same faces as the trunk install's /trunk, driven by
// THIS ap's systems through the /api/t/* adapters (lib/console + lib/devices + lib/roots — ap's
// own data; no cross-install contact). External file, loaded before shell.js: keeps the
// no-inline-script CSP spirit (frontend_trunk purity tests). The trunk's own /t/* paths are
// shell.js's defaults — the trunk install's behavior is byte-identical without this file.
window.ozApiPaths = {
  // the console account (email + password + authenticator) — lib/console, ap's own store
  me: '/api/t/me',
  state: '/api/t/state',
  account: '/api/t/account',
  acctTotpReset: '/api/t/account/totp/reset',
  acctTotpConfirm: '/api/t/account/totp/confirm',
  recovery: '/api/t/account/recovery/regenerate',
  password: '/api/t/account/password',
  login: '/api/t/auth/login',
  signup: '/api/t/auth/signup',
  mfa: '/api/t/auth/mfa',
  mfaOptions: '/api/t/auth/mfa/options',
  totpConfirm: '/api/t/auth/totp/confirm',
  stepUp: '/api/t/auth/step-up',
  refresh: '/api/t/auth/refresh',
  logout: '/api/t/auth/logout',
  // the claim flow (the console's link → approve → signup → authenticator)
  begin: '/api/t/claim/begin',
  claimTicket: '/api/t/claim/ticket',
  claimApprove: '/api/t/claim/approve',
  claimRefuse: '/api/t/claim/refuse',
  claimTotp: '/api/t/claim/totp',
  // the device registry face — lib/devices + lib/roots through the trunk's shapes
  devices: '/api/t/devices',
  device: '/api/t/devices/',
  roots: '/api/t/roots',
  root: '/api/t/roots/',
  kill: '/api/t/kill',
  unclaim: '/api/t/unclaim',
  // QR pairing — ap's own registry (mintPairCode), the phone redeems against it
  pairQr: '/api/t/pair/qr/',
  pairQrNew: '/api/t/pair/qr',
  pairRedeem: '/api/t/pair/redeem',
  // ap has no /login route of its own law: the gate's landing IS the sign-in face (now the
  // shared login face) — but the faces live at /login, so the shell's redirects land there
  loginPage: '/login',
};
