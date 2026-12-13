// ap's endpoint override for the SHARED trunk shell (owner ruling 12-13, verbatim: "B that is the
// all point they both should be the same code separeatd instance of ygdrqsil"): the same
// devices.html + shell.js face as the trunk install's /trunk, driven by THIS ap's registry through
// the /api/t/* adapters (lib/devices + lib/roots — ap's own data; no cross-install contact).
// External file, loaded before shell.js: keeps the no-inline-script CSP spirit (frontend_trunk
// purity tests). The trunk's own /t/* paths are shell.js's defaults — the trunk install's
// behavior is byte-identical without this file.
window.ozApiPaths = {
  me: '/api/t/me',
  devices: '/api/t/devices',
  device: '/api/t/devices/',
  roots: '/api/t/roots',
  root: '/api/t/roots/',
  kill: '/api/t/kill',
  unclaim: '/api/t/unclaim',
  stepUp: '/api/t/step-up',
  refresh: '/api/pair/refresh',
  logout: '/api/pair/refresh',
  account: '/api/t/account',
  // ap has no /login route: the gate's landing IS the sign-in face here
  loginPage: '/pair',
};
