// The trunk's pages — vanilla JS, nothing third-party, no inline handlers (CSP script-src 'self').
// One file; each page names itself in <body data-page="…">.
'use strict';

const $ = (id) => document.getElementById(id);
const show = (el, on = true) => { if (el) el.hidden = !on; };

function say(el, text, kind) {
  if (!el) return;
  el.textContent = text || '';
  el.classList.remove('err', 'ok');
  if (kind) el.classList.add(kind);
  el.hidden = !text;
}

async function call(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    return { status: 0, data: { error: 'the trunk is not answering — check your connection' } };
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, data };
}
const post = (path, body) => call('POST', path, body || {});

// A signed-in call: an expired (or moved) access token is refreshed once; anything else → /login.
async function authed(method, path, body) {
  let r = await call(method, path, body);
  if (r.status === 401 && r.data && r.data.reauth === 'refresh') {
    const f = await post(API.refresh);
    if (f.status === 200) r = await call(method, path, body);
  }
  if (r.status === 401) {
    location.replace(API.loginPage + '?next=' + encodeURIComponent(location.pathname));
    return null;
  }
  return r;
}

function errText(r, fallback) {
  const d = (r && r.data) || {};
  let t = d.error || fallback || 'something went wrong';
  if (r && r.status === 429 && d.retry_after) t += ' (' + fmtWait(d.retry_after) + ')';
  return t;
}

function fmtWait(s) {
  s = Math.max(0, Math.round(s));
  return s >= 60 ? Math.floor(s / 60) + ' min ' + (s % 60 ? (s % 60) + ' s' : '') : s + ' s';
}

// The endpoints the pages call. The trunk's own paths are the defaults; an install that serves the
// same face from different routes overrides them before this file loads (ap: /t/s/ap-config.js —
// the same code, separate instances; owner 12-13).
const API = Object.assign(
  {
    me: '/t/me',
    state: '/t/state',
    account: '/t/account',
    devices: '/t/devices',
    device: '/t/devices/',
    roots: '/t/roots',
    root: '/t/roots/',
    kill: '/t/kill',
    unclaim: '/t/unclaim',
    stepUp: '/t/auth/step-up',
    refresh: '/t/auth/refresh',
    logout: '/t/auth/logout',
    obsUi: '/t/obs/ui',
    passkeyBegin: '/t/auth/passkey/begin',
    passkeyFinish: '/t/auth/passkey/finish',
    pkAccountBegin: '/t/account/passkeys/begin',
    pkAccountFinish: '/t/account/passkeys/finish',
    claimTicket: '/t/claim/ticket',
    claimTotp: '/t/claim/totp',
    oauth: '/t/auth/oauth/',
    claimApprove: '/t/claim/approve',
    claimRefuse: '/t/claim/refuse',
    signup: '/t/auth/signup',
    totpConfirm: '/t/auth/totp/confirm',
    mfaOptions: '/t/auth/mfa/options',
    login: '/t/auth/login',
    mfa: '/t/auth/mfa',
    loginPage: '/login',
    acctTotpReset: '/t/account/totp/reset',
    acctTotpConfirm: '/t/account/totp/confirm',
    recovery: '/t/account/recovery/regenerate',
    password: '/t/account/password',
    pairQr: '/t/pair/qr/',
    pairQrNew: '/t/pair/qr',
    pairRedeem: '/t/pair/redeem',
    audit: '/t/audit?',
  },
  (typeof window !== 'undefined' && window.ozApiPaths) || {}
);

function mmss(s) {
  s = Math.max(0, Math.floor(s));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// The server renders the QR as plain SVG (no inline style, no data: URI).
function putSvg(el, svg) {
  if (!el) return;
  const doc = new DOMParser().parseFromString(svg || '', 'image/svg+xml');
  const node = doc.documentElement;
  el.textContent = '';
  if (node && node.nodeName.toLowerCase() === 'svg') el.appendChild(document.importNode(node, true));
}

function putCodes(el, codes) {
  el.textContent = '';
  // 16-character codes (XXXX-XXXX-XXXX-XXXX, M2) need the whole width
  el.classList.toggle('wide', (codes || []).some((c) => String(c).length > 12));
  for (const c of codes || []) {
    const d = document.createElement('div');
    d.className = 'recovery-code';
    d.textContent = c;
    el.appendChild(d);
  }
}

function busy(btn, on) {
  if (!btn) return;
  btn.disabled = on;
}

function digitsOnly(v) { return String(v || '').replace(/\D/g, ''); }

// The label for the account: its email, or "owner" when it has none (a passkey-only account).
const ownerLabel = (account) => (account && account.email) || 'owner';

// Which sign-in methods the trunk reports: `methods` is ["password", "passkey"] (B1); no list = all.
function hasMethod(methods, name) {
  if (!methods) return true;
  if (Array.isArray(methods)) return methods.includes(name);
  return !!methods[name] && methods[name] !== 0;
}

const isTouch = () => !!((window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || navigator.maxTouchPoints > 0);

// P1: "Open in authenticator app" (touch devices) and "copy key" beside a TOTP QR. `p` = the id prefix.
function otpHelp(p, data) {
  const open = $(p + '-otp-open');
  if (open) {
    const uri = String(data.totp_uri || '');
    if (/^otpauth:\/\/totp\//.test(uri)) open.setAttribute('href', uri); else open.removeAttribute('href');
    show(open, isTouch() && /^otpauth:\/\/totp\//.test(uri));
  }
  const copy = $(p + '-otp-copy');
  if (copy) {
    const key = String(data.secret || '').replace(/\s+/g, '');
    copy.onclick = async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(key); ok = true; } catch (e) {
        const t = document.createElement('input');
        t.value = key;
        document.body.appendChild(t);
        t.select();
        try { ok = document.execCommand('copy'); } catch (e2) { /* no clipboard */ }
        t.remove();
      }
      copy.textContent = ok ? 'copied ✓' : 'select the key below';
      setTimeout(() => { copy.textContent = 'copy key'; }, 2500);
    };
  }
}

// Can this device make a passkey with its own lock (Face ID, fingerprint, screen lock)?
async function platformPasskey() {
  if (!hasWebAuthn()) return false;
  try { return !!(await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; }
}

// a `next` that stays on this origin
// (no backslash, whitespace or control character: browsers drop tabs and newlines, "/\t/x" → "//x")
function nextPath() {
  const n = new URLSearchParams(location.search).get('next') || '/';
  return /^\/(?!\/)[^\\\s\u0000-\u001f\u007f]*$/.test(n) && !n.startsWith('/t/') ? n : '/';
}

// ---- OAuth buttons and WebAuthn (passkeys) ---------------------------------------------------

// The fragment's key=value pairs (the claim ticket, a second-factor ticket, an error flag).
function hashParams() { return new URLSearchParams(location.hash.slice(1)); }

// One button per configured provider ({id, name} from /t/state or the claim ticket).
function oauthButtons(el, providers, sub, onPick) {
  if (!el) return;
  el.textContent = '';
  for (const p of providers || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'oauth-btn';
    b.dataset.provider = p.id;
    const ic = document.createElement('span');
    ic.className = 'oauth-ic';
    ic.textContent = p.id === 'github' ? 'GH' : String(p.name || p.id).slice(0, 1).toUpperCase();
    const t = document.createElement('span');
    t.textContent = 'Continue with ' + (p.name || p.id);
    const s2 = document.createElement('span');
    s2.className = 'sub';
    s2.textContent = sub;
    b.append(ic, t, s2);
    b.addEventListener('click', () => onPick(p, b));
    el.appendChild(b);
  }
  show(el, (providers || []).length > 0);
}

const hasWebAuthn = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && window.isSecureContext);

function b64uToBuf(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}

function bufToB64u(b) {
  const u = new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The trunk's options (JSON, binary fields as base64url) → what navigator.credentials wants.
function pkCreateOptions(o) {
  const pk = Object.assign({}, o.publicKey);
  pk.challenge = b64uToBuf(pk.challenge);
  pk.user = Object.assign({}, pk.user, { id: b64uToBuf(pk.user.id) });
  if (pk.excludeCredentials) pk.excludeCredentials = pk.excludeCredentials.map((c) => Object.assign({}, c, { id: b64uToBuf(c.id) }));
  return { publicKey: pk };
}

function pkGetOptions(o) {
  const pk = Object.assign({}, o.publicKey);
  pk.challenge = b64uToBuf(pk.challenge);
  if (pk.allowCredentials) pk.allowCredentials = pk.allowCredentials.map((c) => Object.assign({}, c, { id: b64uToBuf(c.id) }));
  return { publicKey: pk };
}

function pkRegJson(c) {
  return {
    id: c.id, rawId: bufToB64u(c.rawId), type: c.type, extensions: {},
    response: { attestationObject: bufToB64u(c.response.attestationObject), clientDataJSON: bufToB64u(c.response.clientDataJSON) },
  };
}

function pkAuthJson(c) {
  return {
    id: c.id, rawId: bufToB64u(c.rawId), type: c.type, extensions: {},
    response: {
      authenticatorData: bufToB64u(c.response.authenticatorData), clientDataJSON: bufToB64u(c.response.clientDataJSON),
      signature: bufToB64u(c.response.signature), userHandle: c.response.userHandle ? bufToB64u(c.response.userHandle) : null,
    },
  };
}

const PK_CANCELLED = { status: 0, data: { error: 'the passkey prompt was closed — nothing changed', why: 'cancelled' } };

// The trunk's flow log hears what only the browser knows (the passkey prompt's own error): the
// page, what was tried and the DOMException name — never a credential. Fire and forget.
function uiBeacon(ev, intent, e) {
  try {
    const body = JSON.stringify({ ev, intent: String(intent || ''), name: String((e && e.name) || (e === null ? 'null' : '')), page: location.pathname });
    fetch(API.obsUi, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch (_) { /* never in the way */ }
}

// A passkey assertion for `intent` (login | step-up | mfa); `via` is call or authed.
async function passkeyUse(intent, extra, via) {
  via = via || call;
  const b = await via('POST', API.passkeyBegin, Object.assign({ intent }, extra || {}));
  if (!b || b.status !== 200) return b;
  let cred;
  try { cred = await navigator.credentials.get(pkGetOptions(b.data.options)); } catch (e) { uiBeacon('passkey.get_error', intent, e); return PK_CANCELLED; }
  if (!cred) { uiBeacon('passkey.get_error', intent, null); return PK_CANCELLED; }
  return via('POST', API.passkeyFinish, Object.assign({ intent, challenge: b.data.challenge, credential: pkAuthJson(cred) }, extra || {}));
}

// Make a passkey: `begin` → the browser's prompt → `finish`. `via` is call or authed; `extra` rides on both bodies.
async function passkeyCreate(via, beginPath, finishPath, extra) {
  const b = await via('POST', beginPath, extra);
  if (!b || b.status !== 200) return b;
  let cred;
  try { cred = await navigator.credentials.create(pkCreateOptions(b.data.options)); } catch (e) { uiBeacon('passkey.create_error', beginPath, e); return PK_CANCELLED; }
  if (!cred) { uiBeacon('passkey.create_error', beginPath, null); return PK_CANCELLED; }
  return via('POST', finishPath, Object.assign({}, extra, { challenge: b.data.challenge, credential: pkRegJson(cred) }));
}

// Enrol a passkey on this (admin, fresh) device.
const passkeyAdd = (name) => passkeyCreate(authed, API.pkAccountBegin, API.pkAccountFinish, { name });

// ---- /claim ------------------------------------------------------------------------------

async function claimPage() {
  // the agent may open the link in a tab already on /claim: a new fragment is a new claim
  window.addEventListener('hashchange', () => location.reload());
  const hp = hashParams();
  const ticket = hp.get('t') || '';
  const oauthErr = hp.get('e') === 'oauth';
  const steps = ['c-wait', 'c-dead', 'c-approve', 'c-signup', 'c-totp', 'c-codes'];
  const pills = { 'c-wait': 'admin claim', 'c-dead': 'link ended', 'c-approve': 'agent claim', 'c-signup': 'admin claim', 'c-totp': '2FA required', 'c-codes': 'claimed ✓' };
  const only = (...ids) => {
    steps.forEach((s) => show($(s), ids.includes(s)));
    if (pills[ids[0]]) $('claim-pill').textContent = pills[ids[0]];
  };
  // A dead link (401 why=ticket) says which death it died — expired, replaced by a newer link, refused, reset —
  // and the one way out: a fresh link from the server's console (the answer's `fresh`). Any step can meet it.
  const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dead = (r) => {
    if (!r || r.status !== 401 || !r.data || r.data.why !== 'ticket') return false;
    const d = r.data;
    const at = typeof d.at === 'number' ? hhmm(d.at) : '';
    const words = {
      expired: ['this claim link expired', 'It ran out at ' + at + ': a claim link lasts 10 minutes.'],
      replaced: ['a newer claim link replaced this one', 'A newer link was made at ' + at + ', and only the newest link works. If you have it, open that one.'],
      refused: ['this claim link was refused', 'It was refused on its Approve step at ' + at + '. Nothing was created.'],
      reset: ['the claim was reset', 'The claim was reset on the server at ' + at + ', which ends every link.'],
      unknown: ['this claim link is not valid', 'This trunk never made it — it may be cut short or mistyped.'],
    }[d.ticket] || ['this claim link no longer works', d.error || ''];
    $('c-dead-title').textContent = words[0];
    $('c-dead-why').textContent = words[1];
    $('c-dead-cmd').textContent = d.fresh || 'sudo trunk-ctl claim-link --qr';
    history.replaceState(null, '', '/claim');
    show($('c-ribbon'), false);
    show($('c-ribbon2'), false);
    only('c-dead');
    return true;
  };
  if (!ticket) { only('c-wait'); return; }
  const info = await post(API.claimTicket, { ticket });
  if (info.status === 410) { location.replace('/claim'); return; }
  if (dead(info)) return;
  if (info.status !== 200) {
    only('c-wait');
    say($('c-wait-err'), errText(info, 'this claim link is not valid'), 'err');
    return;
  }
  const d = info.data;
  // the digits the agent verified (display only)
  const slots = $('c-slots');
  slots.textContent = '';
  if (d.code) {
    for (const ch of d.code) {
      const s = document.createElement('span');
      s.className = ch === '-' ? 'slot dash' : 'slot';
      s.textContent = ch === '-' ? '–' : ch;
      slots.appendChild(s);
    }
  } else {
    show(slots, false);
  }
  if (d.via === 'console') {
    $('c-via').textContent = 'server console ✓';
    $('c-approve-lead').textContent = 'This link was made on the server console — confirm to claim admin:';
  }
  let left = d.expires_in;
  let ended = false;
  const tick = async () => {
    $('c-left').textContent = 'link valid ' + mmss(left);
    left -= 1;
    // its 10 minutes are over: ask once, and show what the trunk says (expired — or replaced meanwhile)
    if (left < -1 && !ended && !$('c-approve').hidden) { ended = true; dead(await post(API.claimTicket, { ticket })); }
  };
  tick();
  setInterval(tick, 1000);

  const toSignup = () => {
    only('c-signup');
    show($('c-ribbon'));
    if (d.pending_email && d.pending_via === 'password') $('c-email').value = d.pending_email;
    if (oauthErr) say($('c-signup-err'), 'that sign-in was not accepted — try again, or use email + password', 'err');
    $('c-email').focus();
  };
  // back from the provider: the admin exists (no password); enrol the authenticator — mandatory
  const toTotp = async () => {
    const r = await post(API.claimTotp, { ticket });
    if (dead(r)) return;
    if (r.status !== 200) { toSignup(); say($('c-signup-err'), errText(r), 'err'); return; }
    putSvg($('c-qr'), r.data.qr_svg);
    $('c-secret').textContent = (r.data.secret || '').replace(/(.{4})/g, '$1 ').trim();
    otpHelp('c', r.data);
    only('c-totp');
    show($('c-ribbon2'));
    $('c-code').focus();
  };
  oauthButtons($('c-oauth'), d.providers, 'OAuth', async (p, btn) => {
    busy(btn, true);
    say($('c-signup-err'), '');
    const r = await post(API.oauth + encodeURIComponent(p.id) + '/start', { intent: 'claim', ticket });
    if (r.status === 200 && r.data.url) { location.assign(r.data.url); return; }
    busy(btn, false);
    if (dead(r)) return;
    say($('c-signup-err'), errText(r, 'that provider is not answering'), 'err');
  });
  if (d.state === 'approved' && String(d.pending_via || '').startsWith('oauth:') && !oauthErr) toTotp();
  else if (d.state === 'approved') toSignup();
  else only('c-approve');

  $('c-approve-btn').addEventListener('click', async () => {
    busy($('c-approve-btn'), true);
    const r = await post(API.claimApprove, { ticket });
    busy($('c-approve-btn'), false);
    if (r.status === 200) toSignup(); else if (!dead(r)) say($('c-approve-err'), errText(r), 'err');
  });
  $('c-refuse-btn').addEventListener('click', async () => {
    const r = await post(API.claimRefuse, { ticket });
    if (r.status === 200) {
      history.replaceState(null, '', '/claim');
      only('c-wait');
      say($('c-wait-err'), 'Refused. The claim code rotated; nothing was created.', 'ok');
    } else if (!dead(r)) {
      say($('c-approve-err'), errText(r), 'err');
    }
  });
  $('c-signup-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    busy($('c-signup-btn'), true);
    say($('c-signup-err'), '');
    const r = await post(API.signup, { ticket, email: $('c-email').value, password: $('c-password').value });
    busy($('c-signup-btn'), false);
    if (dead(r)) return;
    if (r.status !== 200) { say($('c-signup-err'), errText(r), 'err'); return; }
    putSvg($('c-qr'), r.data.qr_svg);
    $('c-secret').textContent = (r.data.secret || '').replace(/(.{4})/g, '$1 ').trim();
    otpHelp('c', r.data);
    only('c-totp');
    show($('c-ribbon'), false);
    show($('c-ribbon2'));
    $('c-code').focus();
  });
  $('c-totp-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    busy($('c-totp-btn'), true);
    const r = await post(API.totpConfirm, { ticket, code: digitsOnly($('c-code').value) });
    busy($('c-totp-btn'), false);
    if (dead(r)) return;
    if (r.status !== 200) { say($('c-totp-err'), errText(r), 'err'); return; }
    history.replaceState(null, '', '/claim');
    show($('c-ribbon'), false);
    show($('c-ribbon2'), false);
    putCodes($('c-codes-grid'), r.data.recovery_codes);
    only('c-codes');
  });
  // Passkey claim and post-claim passkey prompt deferred to feat/passkey-login.
}

// ---- /login --------------------------------------------------------------------------------

async function loginPage() {
  const hp = hashParams();
  // back from an OAuth provider: the first factor passed, the second is owed (#mfa=<ticket>)
  const oauthTicket = hp.get('mfa') || '';
  const oauthErr = hp.get('e') === 'oauth';
  // M3: a one-time link from the server console (`trunk-ctl account recover`)
  const recoverTicket = hp.get('recover') || '';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  // a page sent here by an expired (or moved) access token: the refresh cookie (path /t/auth)
  // may still be good — try it once, quietly, before asking for the password
  if (!oauthTicket && !recoverTicket) {
    const f = await post(API.refresh);
    if (f.status === 200) { location.replace(nextPath()); return; }
  }
  if (new URLSearchParams(location.search).get('killed') === '1') {
    say($('l-info'), 'Every device was signed out. Sign in again on the devices you keep.', 'ok');
  }
  let mode = 'totp';
  const setMode = (m) => {
    mode = m;
    show($('l-code-field'), m === 'totp');
    show($('l-recovery-field'), m === 'recovery');
    (m === 'totp' ? $('l-code') : $('l-recovery')).focus();
  };
  $('l-use-recovery').addEventListener('click', () => setMode('recovery'));
  $('l-use-code').addEventListener('click', () => setMode('totp'));
  $('l-use-recovery-alt').addEventListener('click', () => { show($('l-mfa-alt'), false); show($('l-use-code'), false); say($('l-err'), ''); setMode('recovery'); });
  let ticket = '';
  let noTotp = false;
  const finish = (r) => {
    if (r.data.recovery_codes) {
      putCodes($('l-codes-grid'), r.data.recovery_codes);
      $('l-done').href = nextPath();
      show($('l-signin'), false);
      show($('l-enroll'), false);
      show($('l-codes'));
      return;
    }
    location.replace(nextPath());
  };
  // the second step only (after OAuth): no email or password on screen
  const secondOnly = (via, offer) => {
    show($('l-first'), false);
    show($('l-email-field'), false);
    show($('l-password-field'), false);
    $('l-email').required = false;
    $('l-password').required = false;
    $('l-title').textContent = 'one more step';
    const v = $('l-via');
    v.textContent = 'Signed in with ' + via + '. Now your second factor:';
    show(v);
    $('l-btn').textContent = 'Confirm →';
    setMode('totp');
  };
  const st = await call('GET', API.state);
  const methods = st.status === 200 ? st.data.methods : undefined;
  const wantPassword = hasMethod(methods, 'password');
  if (!wantPassword && !oauthTicket) {
    show($('l-form'), false);
    show($('l-sep'), false);
    $('l-email').required = false;
    $('l-password').required = false;
  }
  // Passkey sign-in and passkey recovery links deferred to feat/passkey-login.
  if (st.status === 200) {
    oauthButtons($('l-oauth'), st.data.providers, 'same account', (p) => {
      const n = nextPath();
      location.assign(API.oauth + encodeURIComponent(p.id) + '/start?intent=login' + (n !== '/' ? '&next=' + encodeURIComponent(n) : ''));
    });
  }
  if (oauthErr) say($('l-err'), 'that sign-in was not accepted', 'err');
  if (oauthTicket) {
    const o = await post(API.mfaOptions, { mfa_ticket: oauthTicket });
    if (o.status === 200) {
      ticket = oauthTicket;
      const p = ((st.data && st.data.providers) || []).find((x) => x.id === o.data.via);
      secondOnly(p ? p.name : 'your provider', o.data);
      if (o.data.enroll) {
        putSvg($('l-qr'), o.data.enroll.qr_svg);
        $('l-secret').textContent = (o.data.enroll.secret || '').replace(/(.{4})/g, '$1 ').trim();
        otpHelp('l', o.data.enroll);
        show($('l-signin'), false);
        show($('l-enroll'));
      }
    } else {
      say($('l-err'), 'that sign-in expired — start again', 'err');
    }
  }
  $('l-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    say($('l-err'), '');
    const code = digitsOnly($('l-code').value);
    const rec = $('l-recovery').value.trim();
    busy($('l-btn'), true);
    try {
      if (!ticket) {
        const r = await post(API.login, { email: $('l-email').value, password: $('l-password').value });
        if (r.status !== 200) { say($('l-err'), errText(r), 'err'); return; }
        ticket = r.data.mfa_ticket;
        if (!r.data.enroll && !(r.data.mfa || []).includes('totp')) {
          noTotp = true;
          mode = 'none';
          show($('l-code-field'), false);
          show($('l-recovery-field'), false);
          show($('l-mfa-alt'), (r.data.mfa || []).includes('recovery'));
          say($('l-err'), 'Now your second factor: a recovery code.');
          return;
        }
        if (r.data.enroll) {
          putSvg($('l-qr'), r.data.enroll.qr_svg);
          $('l-secret').textContent = (r.data.enroll.secret || '').replace(/(.{4})/g, '$1 ').trim();
          otpHelp('l', r.data.enroll);
          show($('l-signin'), false);
          show($('l-enroll'));
          $('l-enroll-code').focus();
          return;
        }
      }
      if (mode === 'none') { say($('l-err'), 'use a recovery code', 'err'); return; }
      if (mode === 'totp' && code.length !== 6) { say($('l-err'), 'enter the 6-digit code from your authenticator', 'err'); $('l-code').focus(); return; }
      if (mode === 'recovery' && !rec) { say($('l-err'), 'enter one of your recovery codes', 'err'); return; }
      const m = await post(API.mfa, mode === 'totp' ? { mfa_ticket: ticket, totp: code } : { mfa_ticket: ticket, recovery: rec });
      if (m.status === 200) { finish(m); return; }
      if (m.data && m.data.why === 'ticket') ticket = '';
      say($('l-err'), errText(m), 'err');
    } finally {
      busy($('l-btn'), false);
    }
  });
  $('l-enroll-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const m = await post(API.mfa, { mfa_ticket: ticket, totp: digitsOnly($('l-enroll-code').value) });
    if (m.status === 200) finish(m); else say($('l-enroll-err'), errText(m), 'err');
  });
  if (oauthTicket) ($('l-enroll').hidden ? $('l-code') : $('l-enroll-code')).focus(); else if (wantPassword && !recoverTicket) $('l-email').focus();
}

// ---- /account ------------------------------------------------------------------------------

async function accountPage() {
  let pending = null; // an action waiting for step-up
  // the sign-in page leaves the recovery codes left here after a recovery-code sign-in (M2)
  let recLeft = null;
  try { recLeft = sessionStorage.getItem('recovery_left'); sessionStorage.removeItem('recovery_left'); } catch (e) { /* no storage */ }
  const load = async () => {
    const r = await authed('GET', API.account);
    if (!r) return null;
    const a = r.data;
    $('a-email').textContent = ownerLabel(a.account);
    $('a-pw-user').value = a.account.email || '';
    $('a-dev-name').textContent = a.device.name;
    $('a-dev-role').textContent = a.device.role;
    $('a-dev-via').textContent = a.device.created_via + ' · ' + new Date(a.device.created_at).toLocaleDateString();
    const fresh = $('a-dev-fresh');
    if (a.device.fresh) {
      fresh.textContent = 'fresh until ' + new Date(a.device.fresh_until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      fresh.className = 'v ok';
    } else {
      fresh.textContent = 'changes need a fresh code';
      fresh.className = 'v warn';
    }
    $('a-totp').textContent = a.totp.enrolled ? 'on · since ' + new Date(a.totp.enrolled_at).toLocaleDateString() : 'not set';
    $('a-recovery').textContent = a.recovery.left + ' of ' + a.recovery.total + ' left';
    $('a-recovery').className = a.recovery.left < 3 ? 'v warn' : 'v';
    const oauth = !a.password && a.oauth && a.oauth.length > 0;
    show($('a-pw-form'), a.password);
    show($('a-pw-none'), oauth);
    if (oauth) $('a-oauth-name').textContent = a.oauth[0].name + (a.oauth[0].email ? ' (' + a.oauth[0].email + ')' : '');
    show($('a-admin'), true);
    $('a-stepup-lead').textContent = 'Changes to sign-in need a fresh code from your authenticator (good for 10 minutes on this device).';
    $('a-stepup-hint').textContent = 'Lost the authenticator? A recovery code works here too.';
    $('a-stepup-code').placeholder = '000000';
    return a;
  };
  // Passkey list/registration deferred to feat/passkey-login.
  // run `fn`; when the trunk asks for step-up, ask for a code first, then run `again` — the whole
  // action, so what it shows (new recovery codes, the new QR) is shown after the step-up too
  const guarded = async (fn, again) => {
    const r = await fn();
    if (r && r.status === 403 && r.data && r.data.step_up) {
      pending = again || fn;
      show($('a-stepup'));
      $('a-stepup-code').focus();
      window.scrollTo(0, 0);
      return null;
    }
    return r;
  };
  $('a-stepup-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = $('a-stepup-code').value.trim();
    const body = /^\d[\d ]*$/.test(v) ? { totp: digitsOnly(v) } : { recovery: v };
    const r = await authed('POST', API.stepUp, body);
    if (!r) return;
    if (r.status !== 200) { say($('a-stepup-err'), errText(r), 'err'); return; }
    await stepped();
  });
  const stepped = async () => {
    say($('a-stepup-err'), '');
    $('a-stepup-code').value = '';
    show($('a-stepup'), false);
    await load();
    if (pending) { const fn = pending; pending = null; await fn(); }
  };

  const msg2 = $('a-2fa-msg');
  const resetTotp = async () => {
    const r = await guarded(() => authed('POST', API.acctTotpReset), resetTotp);
    if (!r) return r;
    if (r.status !== 200) { say(msg2, errText(r), 'err'); return r; }
    putSvg($('a-qr'), r.data.qr_svg);
    $('a-secret').textContent = (r.data.secret || '').replace(/(.{4})/g, '$1 ').trim();
    otpHelp('a', r.data);
    show($('a-codes-box'), false);
    show($('a-totp-box'));
    $('a-totp-code').focus();
    return r;
  };
  $('a-totp-reset').addEventListener('click', () => { pending = null; resetTotp(); });
  const confirmTotp = async () => {
    const r = await guarded(() => authed('POST', API.acctTotpConfirm, { code: digitsOnly($('a-totp-code').value) }), confirmTotp);
    if (!r) return;
    if (r.status === 200) {
      show($('a-totp-box'), false);
      say(msg2, 'new authenticator is on — the old one stopped working', 'ok');
      load();
    } else {
      say(msg2, errText(r), 'err');
    }
  };
  $('a-totp-form').addEventListener('submit', (ev) => { ev.preventDefault(); confirmTotp(); });
  const newCodes = async () => {
    const r = await guarded(() => authed('POST', API.recovery), newCodes);
    if (!r) return r;
    if (r.status !== 200) { say(msg2, errText(r), 'err'); return r; }
    putCodes($('a-codes-grid'), r.data.recovery_codes);
    show($('a-totp-box'), false);
    show($('a-codes-box'));
    load();
    return r;
  };
  $('a-recovery-new').addEventListener('click', () => newCodes());
  const changePw = async () => {
    const body = { current: $('a-pw-current').value, new: $('a-pw-new').value };
    const r = await guarded(() => authed('POST', API.password, body), changePw);
    if (!r) return;
    if (r.status === 200) {
      $('a-pw-current').value = '';
      $('a-pw-new').value = '';
      say($('a-pw-msg'), 'password changed', 'ok');
    } else {
      say($('a-pw-msg'), errText(r), 'err');
    }
  };
  $('a-pw-form').addEventListener('submit', (ev) => { ev.preventDefault(); changePw(); });
  $('a-logout').addEventListener('click', async () => {
    await post(API.logout);
    location.replace('/login');
  });
  await load();
}

// ---- / (signed in, no root yet) and /offline -------------------------------------------------

async function whoami() {
  const r = await authed('GET', API.me);
  if (r && r.status === 200) {
    const e = $('e-email') || $('o-email') || $('d-email') || $('a-email');
    if (e) e.textContent = ownerLabel(r.data.account);
    return r.data;
  }
  return null;
}

async function emptyPage() {
  whoami();
  const poll = async () => {
    const r = await call('GET', API.state);
    if (r.status === 200 && r.data.has_roots) {
      $('e-roots').textContent = 'roots 1';
      $('e-listen').textContent = 'connected ✓';
      setTimeout(() => location.reload(), 600);
      return;
    }
    setTimeout(poll, 3000);
  };
  setTimeout(poll, 3000);
}

// The root is linked but its app is not answering yet (it starts with the link): ask every second, and reload
// this very address — a door fragment (#door=…) comes along — the moment the app answers.
async function startingPage() {
  const t0 = Date.now();
  $('s-retry').addEventListener('click', (ev) => { ev.preventDefault(); location.reload(); });
  const tick = async () => {
    let st = 0;
    try {
      const r = await fetch('/api/build', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      st = r.status;
    } catch (e) { st = 0; }
    if (st && st !== 502 && st !== 503) { location.reload(); return; }
    const s = Math.round((Date.now() - t0) / 1000);
    $('s-status').textContent = s < 60 ? 'checking every second · ' + s + ' s'
      : 'still starting after ' + Math.floor(s / 60) + ' min — if it stays like this, check the computer: is its app running?';
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
}

async function offlinePage() {
  whoami();
  // back to the door as soon as one answers (the trunk sends us here again while none does)
  setTimeout(() => location.replace('/'), 10000);
}

// ---- /trunk (and /devices) ------------------------------------------------------------------

async function devicesPage() {
  let me = null;
  let roots = null;
  let acct = null; // GET /t/account: the methods this account has (wording of the step-up, the unclaim proof)
  let devs = [];
  const sheet = {
    title: $('d-sheet-title'), body: $('d-sheet-body'), kv: $('d-sheet-kv'), yes: $('d-sheet-yes'),
    pending: null,
  };
  const say2 = (text, kind) => say($('d-msg'), text, kind);
  // `rows` = [[key, value, bad?]] shown above the text (the remove sheet of a computer, frame 7b)
  const ask = (title, body, action, opts) => {
    opts = opts || {};
    sheet.title.textContent = title;
    sheet.body.textContent = body;
    sheet.kv.textContent = '';
    for (const [k, v, bad] of opts.rows || []) {
      const li = document.createElement('li');
      const ke = document.createElement('span');
      ke.className = 'k';
      ke.textContent = k;
      const ve = document.createElement('span');
      ve.className = 'v' + (bad ? ' bad' : '');
      ve.textContent = v;
      li.append(ke, ve);
      sheet.kv.append(li);
    }
    show(sheet.kv, !!(opts.rows && opts.rows.length));
    sheet.yes.textContent = opts.yes || 'Remove';
    $('d-sheet-tag').textContent = opts.tag || '';
    sheet.pending = action;
    show($('d-sheet'));
  };
  $('d-sheet-no').addEventListener('click', () => { sheet.pending = null; show($('d-sheet'), false); });
  $('d-sheet-yes').addEventListener('click', async () => {
    const fn = sheet.pending;
    sheet.pending = null;
    busy($('d-sheet-yes'), true);
    try {
      if (fn) await fn();
    } finally {
      busy($('d-sheet-yes'), false);
      show($('d-sheet'), false);
    }
  });

  const guarded = async (fn, again) => {
    const r = await fn();
    if (r && r.status === 403 && r.data && r.data.step_up) {
      show($('d-stepup'));
      stepUp.pending = again || fn;
      $('d-stepup-code').focus();
      window.scrollTo(0, 0);
      return null;
    }
    return r;
  };
  const stepped = async () => {
    say($('d-stepup-err'), '');
    $('d-stepup-code').value = '';
    show($('d-stepup'), false);
    const fn = stepUp.pending;
    stepUp.pending = null;
    if (fn) await fn();
    await load();
  };
  // a recovery code is XXXX-XXXX (8) or XXXX-XXXX-XXXX-XXXX (16) — digits only (and spaces) is an authenticator code
  const proofBody = (v) => (/^[\d ]+$/.test(v) && v.replace(/\D/g, '').length >= 6 ? { totp: v.replace(/\D/g, '') } : { recovery: v });
  const stepUp = async (ev) => {
    if (ev) ev.preventDefault();
    const r = await authed('POST', API.stepUp, proofBody($('d-stepup-code').value.trim()));
    if (!r) return;
    if (r.status !== 200) { say($('d-stepup-err'), errText(r), 'err'); return; }
    await stepped();
  };
  stepUp.pending = null;
  $('d-stepup-form').addEventListener('submit', stepUp);

  function fmtWhen(t) {
    if (!t) return 'never';
    const s = (Date.now() - t) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return new Date(t).toLocaleDateString();
  }
  const isAdmin = () => !!(me && me.device && me.device.role === 'admin');

  async function load() {
    const r = await authed('GET', API.devices);
    if (!r) return;
    const d = r.data;
    me = { device: { id: d.self_id, role: d.role, fresh: d.fresh } };
    const mi = (d.devices || []).find((x) => x.id === d.self_id);
    if (mi) me.device = Object.assign(me.device, mi);
    const activeDevs = (d.devices || []).filter((x) => !x.revoked_at);
    devs = activeDevs;
    const ar = await authed('GET', API.account);
    if (ar && ar.status === 200) {
      acct = ar.data;
      $('d-email').textContent = ownerLabel(acct.account);
      $('d-stepup-lead').textContent = 'This needs a fresh code from your authenticator (good for 10 minutes on this device).';
      $('d-stepup-hint').textContent = 'Lost the authenticator? A recovery code works here too.';
      $('d-stepup-code').placeholder = '000000';
    } else {
      await whoami();
    }
    const list = $('d-list');
    list.textContent = '';
    show($('d-empty'), !activeDevs.length);
    $('d-count').textContent = activeDevs.length ? String(activeDevs.length) : '';
    for (const dev of activeDevs) {
      list.appendChild(deviceRow(dev));
    }
    // roots (from WIRE's /t/roots): the list for everyone who may read it; buttons for admins
    const rr = await authed('GET', API.roots);
    if (rr && rr.status === 200 && Array.isArray(rr.data)) {
      roots = rr.data;
      show($('d-roots-blk'), true);
      $('d-roots-count').textContent = roots.length ? roots.length + (roots.length === 1 ? ' root' : ' roots') : '';
      const rl = $('d-roots-list');
      rl.textContent = '';
      show($('d-roots-empty'), !roots.length);
      show($('d-roots-hint'), roots.length > 0);
      for (const rt of roots) rl.appendChild(rootRow(rt));
    } else {
      roots = [];
      show($('d-roots-blk'), false);
    }
    // the danger zone: admins only
    show($('d-danger'), isAdmin());
  }

  function deviceRow(dev) {
    const revoked = !!dev.revoked_at;
    const row = document.createElement('div');
    row.className = 'dev-row' + (revoked ? ' gone' : '');
    row.dataset.id = dev.id;
    const you = me && me.device && dev.id === me.device.id;
    if (you) row.dataset.self = '1';
    const hd = document.createElement('div');
    hd.className = 'head';
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = dev.name;
    const role = document.createElement('span');
    role.className = 'role ' + (dev.role || 'member') + (you ? ' you' : '');
    role.textContent = (dev.role || 'member') + (you ? ' · this device' : '');
    hd.append(n, role);
    row.append(hd);
    const meta = document.createElement('p');
    meta.className = 'meta';
    const via = { claim: 'claimed here', qr: 'paired by QR', pair: 'paired by QR', login: 'signed in', passkey: 'signed in with passkey', recovery: 'signed in with a recovery code' }[dev.created_via] || dev.created_via;
    const items = [ 'added ' + fmtWhen(dev.created_at), 'last seen ' + fmtWhen(dev.last_seen), via ];
    if (dev.door) items.push('door: ' + dev.door);
    for (const t of items) {
      const sp = document.createElement('span');
      sp.textContent = t;
      meta.append(sp);
    }
    row.append(meta);
    if (!revoked) {
      const acts = document.createElement('div');
      acts.className = 'acts';
      const rename = document.createElement('div');
      rename.className = 'rename';
      const inp = document.createElement('input');
      inp.value = dev.name;
      inp.maxLength = 40;
      inp.placeholder = 'name';
      inp.ariaLabel = 'rename ' + dev.name;
      const save = document.createElement('button');
      save.className = 'oz-k';
      save.type = 'button';
      save.textContent = 'Save';
      save.addEventListener('click', async () => {
        const name = inp.value.trim();
        if (!name || name === dev.name) return;
        const r = await authed('PATCH', API.device + encodeURIComponent(dev.id), { name });
        if (!r) return;
        if (r.status !== 200) { say2(errText(r), 'err'); return; }
        await load();
      });
      rename.append(inp, save);
      acts.append(rename);
      if (isAdmin()) {
        const roleBtn = document.createElement('button');
        roleBtn.className = 'oz-k';
        roleBtn.type = 'button';
        roleBtn.textContent = dev.role === 'admin' ? '→ member' : '→ admin';
        roleBtn.addEventListener('click', async () => {
          const target = dev.role === 'admin' ? 'member' : 'admin';
          const doRole = async () => {
            const r = await guarded(() => authed('PATCH', API.device + encodeURIComponent(dev.id), { role: target }), doRole);
            if (!r) return;
            if (r.status === 200) { await load(); return; }
            if (r.status === 403 && r.data && (r.data.why === '2fa-on-device' || r.data.why === 'no-2fa-on-device')) {
              say2(r.data.error, 'err');
              return;
            }
            say2(errText(r), 'err');
          };
          if (you && target === 'member') {
            ask(
              'step down to member on this device?',
              'You will lose admin controls on this device until you sign in again as admin.',
              doRole,
              { yes: 'Step down' }
            );
          } else {
            await doRole();
          }
        });
        acts.append(roleBtn);
        const rm = document.createElement('button');
        rm.className = 'oz-k danger';
        rm.type = 'button';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => {
          const doRemove = async () => {
            const r = await guarded(() => authed('DELETE', API.device + encodeURIComponent(dev.id), {}), doRemove);
            if (!r) return;
            if (r.status === 200) {
              if (you) { location.replace(API.loginPage); return; }
              row.remove();
              devs = devs.filter((x) => x.id !== dev.id);
              $('d-count').textContent = devs.length ? String(devs.length) : '';
              show($('d-empty'), !devs.length);
              say2('Removed ' + dev.name + ' — disconnected.', 'ok');
              await load();
              return;
            }
            say2(errText(r), 'err');
          };
          ask('remove ' + dev.name + '?',
              you ? 'This is the device you are using — you sign out of it now.'
                  : 'Its sessions, routes and voice die with it. It signs in again with email + 2FA.',
              doRemove);
        });
        acts.append(rm);
      } else if (you) {
        const rm = document.createElement('button');
        rm.className = 'oz-k danger';
        rm.type = 'button';
        rm.textContent = 'Sign out';
        rm.addEventListener('click', () => ask('sign out ' + dev.name + '?', 'This device signs out.', async () => {
          const r = await authed('DELETE', API.device + encodeURIComponent(dev.id), {});
          if (!r) return;
          if (r.status === 200) { location.replace(API.loginPage); return; }
          say2(errText(r), 'err');
        }));
        acts.append(rm);
      }
      row.append(acts);
    }
    return row;
  }

  // R1: a computer — name (tap to rename), system · version · door · last seen · joined, Remove
  function rootRow(rt) {
    const row = document.createElement('div');
    row.className = 'dev-row root-row' + (rt.revoked_at ? ' gone' : '');
    row.dataset.id = rt.id;
    const admin = isAdmin();
    const txt = document.createElement('div');
    txt.className = 'txt';
    const hd = document.createElement('div');
    hd.className = 'head';
    const label = rt.name + (rt.hostname && rt.hostname !== rt.name ? ' (' + rt.hostname + ')' : '');
    let n;
    if (admin && !rt.revoked_at) {
      n = document.createElement('button');
      n.type = 'button';
      n.className = 'n link-name';
      n.title = 'tap to rename';
      n.addEventListener('click', () => renameRoot(row, rt, hd, n));
    } else {
      n = document.createElement('span');
      n.className = 'n';
    }
    n.textContent = label;
    const role = document.createElement('span');
    role.className = 'role st' + (rt.online ? ' you' : '');
    role.textContent = '· ' + (rt.online ? 'online' : 'offline');
    hd.append(n, role);
    txt.append(hd);
    const meta = document.createElement('p');
    meta.className = 'meta';
    const sys = (rt.os || '') + (rt.arch ? ' ' + rt.arch : '');
    const items = [sys.trim(), rt.version ? 'v' + String(rt.version).replace(/^v/, '') : '', rt.door ? 'your door' : '',
      rt.online ? '' : 'last seen ' + fmtWhen(rt.last_seen), rt.enrolled_at ? 'joined ' + new Date(rt.enrolled_at).toLocaleDateString([], { day: 'numeric', month: 'short' }) : ''].filter(Boolean);
    meta.textContent = items.join(' · ');
    txt.append(meta);
    row.append(txt);
    if (!rt.revoked_at && admin) {
      const rm = document.createElement('button');
      rm.className = 'oz-k danger sm';
      rm.type = 'button';
      rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        const doRemoveRoot = async () => {
          const r = await guarded(() => authed('DELETE', API.root + encodeURIComponent(rt.id), {}), doRemoveRoot);
          if (!r) return;
          if (r.status === 200) {
            row.remove();
            await load();
            return;
          }
          say2(errText(r), 'err');
        };
        ask('remove ' + rt.name + '?',
            'It disconnects now and its key is refused for good. To add it back later, run on that computer: bash root.sh --rejoin',
            doRemoveRoot,
            { yes: 'Remove ' + rt.name, tag: 'immediate', rows: [['computer', rt.name]].concat(rt.wg_fp ? [['tunnel key', String(rt.wg_fp)]] : [], [['effect', 'disconnects now · key refused for good', true]]) });
      });
      row.append(rm);
    }
    return row;
  }

  // tap the name → an input in its place; Save → PATCH /t/roots/:id {name}
  function renameRoot(row, rt, hd, nameEl) {
    const wrap = document.createElement('div');
    wrap.className = 'rename';
    const inp = document.createElement('input');
    inp.value = rt.name;
    inp.maxLength = 40;
    inp.placeholder = 'name';
    inp.ariaLabel = 'rename ' + rt.name;
    const save = document.createElement('button');
    save.className = 'oz-k';
    save.type = 'button';
    save.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.className = 'oz-k';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    wrap.append(inp, save, cancel);
    nameEl.replaceWith(wrap);
    inp.focus();
    cancel.addEventListener('click', () => wrap.replaceWith(nameEl));
    const doSave = async () => {
      const name = inp.value.trim();
      if (!name || name === rt.name) { wrap.replaceWith(nameEl); return; }
      const r = await authed('PATCH', API.root + encodeURIComponent(rt.id), { name });
      if (!r) return;
      if (r.status !== 200) { say2(errText(r), 'err'); return; }
      await load();
    };
    save.addEventListener('click', doSave);
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); doSave(); } });
  }

  // the kill-switch (admin): unchanged gate — an admin device and the confirm sheet
  const killOpen = () => { show($('d-kill-sheet')); $('d-kill-lockdown').checked = false; };
  $('d-kill-open').addEventListener('click', () => {
    if (!(me && me.device && me.device.fresh)) { show($('d-stepup')); stepUp.pending = killOpen; window.scrollTo(0, 0); return; }
    killOpen();
  });
  $('d-kill-no').addEventListener('click', () => show($('d-kill-sheet'), false));
  $('d-kill-yes').addEventListener('click', async () => {
    busy($('d-kill-yes'), true);
    try {
      const lockdown = $('d-kill-lockdown').checked;
      const r = await authed('POST', API.kill, { lockdown });
      if (!r) return;
      if (r.status === 200) {
        show($('d-kill-sheet'), false);
        $('d-list').textContent = '';
        $('d-count').textContent = '';
        location.replace(API.loginPage + '?killed=1');
        return;
      }
      show($('d-kill-sheet'), false);
      say2(errText(r), 'err');
    } finally {
      busy($('d-kill-yes'), false);
    }
  });

  // U1: unclaim — the name typed, a second factor given just now (authenticator or recovery code), then POST /t/unclaim
  const host = () => ($('d-uc-host').textContent || '').trim();
  const nameOk = () => $('d-uc-name').value.trim().toLowerCase() === host().toLowerCase() && host() !== '';
  const syncUnclaim = () => {
    const ok = nameOk();
    $('d-uc-yes').disabled = !ok;
  };
  $('d-uc-name').addEventListener('input', syncUnclaim);
  $('d-unclaim-open').addEventListener('click', () => {
    $('d-uc-devices').textContent = devs.length + (devs.length === 1 ? ' signed out' : ' signed out');
    const live = (roots || []).length;
    $('d-uc-roots').textContent = live + (live === 1 ? ' disconnected' : ' disconnected');
    show($('d-uc-code'), true);
    $('d-uc-code').placeholder = '000000';
    $('d-uc-proof-kind').textContent = 'code from your authenticator';
    $('d-uc-name').value = '';
    $('d-uc-code').value = '';
    say($('d-uc-err'), '');
    syncUnclaim();
    show($('d-unclaim-sheet'));
    $('d-uc-name').focus();
  });
  $('d-uc-no').addEventListener('click', () => show($('d-unclaim-sheet'), false));
  const unclaim = async () => {
    if (!nameOk()) return;
    say($('d-uc-err'), '');
    busy($('d-uc-yes'), true);
    try {
      // the step-up first: the trunk wants it within the last 120 s
      const v = $('d-uc-code').value.trim();
      if (!v) { say($('d-uc-err'), 'enter a code from your authenticator or a recovery code', 'err'); return; }
      const r = await authed('POST', API.stepUp, proofBody(v));
      if (!r) return;
      if (r.status !== 200) { say($('d-uc-err'), errText(r, 'that confirmation was not accepted'), 'err'); return; }
      const u = await authed('POST', API.unclaim, { confirm: $('d-uc-name').value.trim() });
      if (!u) return;
      if (u.status === 200) { location.replace(u.data.next || '/claim'); return; }
      if (u.status === 403 && u.data && u.data.step_up) { say($('d-uc-err'), 'that confirmation is older than 2 minutes — confirm again', 'err'); return; }
      say($('d-uc-err'), u.status === 400 && u.data && u.data.why === 'confirm' ? 'the trunk\'s name does not match' : errText(u), 'err');
    } finally {
      busy($('d-uc-yes'), false);
      syncUnclaim();
    }
  };
  $('d-uc-yes').addEventListener('click', () => unclaim());

  await load();
}

// ---- /pair: the phone's side (a fragment to redeem) or the admin's side (mint) --------------

async function pairPage() {
  const hp = new URLSearchParams(location.hash.slice(1));
  const tok = hp.get('t');
  const door = hp.get('door');
  if (tok) return pairRedeem(tok, door);
  let id = null;
  let timer = null;
  let closed = false;
  const clearTimer = () => { if (timer) { clearInterval(timer); timer = null; } };
  const draw = (qr) => {
    putSvg($('p-qr-img'), qr.qr_svg);
    $('p-qr-count').textContent = 'expires in ' + mmss(qr.expires_in);
  };
  const proofBody = (v) => (/^[\d ]+$/.test(v) && v.replace(/\D/g, '').length >= 6 ? { totp: v.replace(/\D/g, '') } : { recovery: v });
  const loadStepUpMethods = async () => {
    $('p-stepup-lead').textContent = 'Pairing a phone needs a fresh code from your authenticator (good for 10 minutes on this device).';
    $('p-stepup-hint').textContent = 'Lost the authenticator? A recovery code works here too.';
    $('p-stepup-code').placeholder = '000000';
  };
  const afterStepUp = async () => {
    say($('p-stepup-err'), '');
    $('p-stepup-code').value = '';
    show($('p-stepup'), false);
    show($('p-qr'), true);
    await mint(false);
  };
  $('p-stepup-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const r = await authed('POST', API.stepUp, proofBody($('p-stepup-code').value.trim()));
    if (!r) return;
    if (r.status !== 200) { say($('p-stepup-err'), errText(r), 'err'); return; }
    await afterStepUp();
  });
  const tick = async () => {
    if (!id || closed) return;
    const r = await authed('GET', API.pairQr + encodeURIComponent(id));
    if (!r) return;
    if (r.status === 200 && r.data.expires_in !== undefined && r.data.status === 'waiting') {
      $('p-qr-count').textContent = 'expires in ' + mmss(r.data.expires_in);
      return;
    }
    if (r.status === 200 && r.data.status === 'waiting') return;
    clearTimer();
    if (r.status === 200 && r.data.status === 'joined') {
      closed = true;
      // B4: the token is in the fragment; wipe it before showing the joined state
      history.replaceState(null, '', '/pair');
      show($('p-qr'), false);
      $('p-joined-role').textContent = r.data.role || 'member';
      $('p-joined-line').textContent = 'joined: ' + (r.data.device_name || 'phone') + ' · ' + (r.data.role || 'member');
      show($('p-joined'));
      return;
    }
    closed = true;
    history.replaceState(null, '', '/pair');
    show($('p-qr'), false);
    $('p-burned-line').textContent = (r.data && r.data.status === 'burned')
      ? 'This QR was cancelled (regenerated or closed).'
      : 'This QR expired or was used — mint a new one on your trunk page.';
    show($('p-burned'));
  };
  const mint = async (regen) => {
    const r = regen && id
      ? await authed('POST', API.pairQr + encodeURIComponent(id) + '/regenerate', {})
      : await authed('POST', API.pairQrNew, {});
    if (!r) return;
    if (r.status === 403 && r.data && r.data.step_up) {
      show($('p-qr'), false);
      show($('p-stepup'), true);
      await loadStepUpMethods();
      $('p-stepup-code').focus();
      return;
    }
    if (r.status !== 200) { say($('p-msg'), errText(r), 'err'); return; }
    say($('p-msg'), '');
    show($('p-stepup'), false);
    show($('p-qr'), true);
    id = r.data.id;
    draw(r.data);
    clearTimer();
    timer = setInterval(tick, 2000);
    tick();
  };
  $('p-regen').addEventListener('click', () => { closed = false; show($('p-burned'), false); show($('p-joined'), false); show($('p-qr')); mint(true); });
  $('p-done').addEventListener('click', async () => {
    closed = true;
    clearTimer();
    if (id) {
      await authed('DELETE', API.pairQr + encodeURIComponent(id), {});
      history.replaceState(null, '', '/pair');
    }
    location.replace('/trunk');
  });
  await mint(false);
}

// ---- /audit (admin) ---------------------------------------------------------------------

async function auditPage() {
  let before = null;
  let filter = '';
  const draw = (entries, total, chain) => {
    $('au-count').textContent = total + ' entries';
    const c = $('au-chain');
    c.className = chain ? 'ok' : 'bad';
    c.textContent = chain ? 'hash chain verified ✓' : 'HASH CHAIN BROKEN — run trunk-ctl audit verify';
    const list = $('au-list');
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = 'au-row';
      const hd = document.createElement('div');
      hd.className = 'hd';
      const at = document.createElement('span');
      at.className = 'at';
      at.textContent = e.action;
      const ts = document.createElement('span');
      ts.className = 'ts';
      ts.textContent = new Date(e.ts).toLocaleString();
      hd.append(at, ts);
      const bd = document.createElement('div');
      bd.className = 'bd';
      const parts = [];
      if (e.actor_account) parts.push('by ' + (e.actor_device || e.actor_account));
      if (e.target_kind) parts.push(e.target_kind + ' ' + (e.target_id || ''));
      if (e.ip) parts.push(e.ip);
      if (e.region) parts.push(e.region);
      const det = {};
      for (const [k, v] of Object.entries(e.detail || {})) if (v !== null && v !== undefined && v !== '') det[k] = v;
      if (Object.keys(det).length) parts.push(JSON.stringify(det));
      for (const t of parts) {
        const b = document.createElement('b');
        b.textContent = t + '  ';
        bd.append(b);
      }
      row.append(hd, bd);
      list.append(row);
    }
    if (!entries.length) {
      const p = document.createElement('p');
      p.className = 'dim';
      p.textContent = 'No entries.';
      list.append(p);
    }
    const last = entries[entries.length - 1];
    if (last) before = last.seq;
    $('au-more').disabled = entries.length < 50;
  };
  const load = async () => {
    const q = new URLSearchParams();
    q.set('limit', '50');
    if (before) q.set('before', String(before));
    if (filter) q.set('action', filter);
    const r = await authed('GET', API.audit + q.toString());
    if (!r) return;
    if (r.status === 403) { location.replace('/'); return; }
    if (r.status !== 200) return;
    // first load fills the filter's options
    if (!filter && !$('au-action').options.length && r.data.actions) {
      for (const a of r.data.actions) {
        const o = document.createElement('option');
        o.value = a;
        o.textContent = a;
        $('au-action').append(o);
      }
    }
    draw(r.data.entries || [], r.data.total || 0, r.data.chain_ok !== false);
  };
  $('au-action').addEventListener('change', () => {
    filter = $('au-action').value;
    before = null;
    $('au-list').textContent = '';
    load();
  });
  $('au-more').addEventListener('click', load);
  whoami();
  await load();
}

// the phone side: redeem the QR's fragment, then land in the tree
// how long the phone shows "joined" before it opens BIFROST by itself
const PAIR_LANDING_MS = 1500;

async function pairRedeem(tok, door) {
  const sections = ['p-stepup', 'p-qr', 'p-joined', 'p-burned'];
  const only = (...ids) => sections.forEach((x) => show($(x), ids.includes(x)));
  const safeDoor = typeof door === 'string' && /^v1\.(en|fr)(?:\.(short|detail))?$/.test(door) ? door : '';
  // B4: the token never stays in the address bar (the history cannot hold it)
  history.replaceState(null, '', '/pair');
  only('p-qr');
  $('p-qr-img').textContent = '';
  $('p-qr-count').textContent = 'joining…';
  const r = await post(API.pairRedeem, { token: tok });
  if (r.status === 200) {
    only('p-joined');
    const devRole = (r.data.device && r.data.device.role) || 'member';
    const devName = (r.data.device && r.data.device.name) || 'phone';
    $('p-joined-role').textContent = devRole;
    $('p-joined-line').textContent = (r.data.already_signed_in ? 'signed in: ' : 'joined: ') + devName + ' · ' + devRole + ' — opening BIFROST…';
    // F5 step 3: the phone goes where a fresh sign-in goes — the door (its first contact is the
    // tree door, S8) or /offline; the trunk names it. When the QR came from the computer's door,
    // carry its answers in the fragment so the phone skips straight on.
    let next = typeof r.data.next === 'string' && /^\/(?!\/)[^\\\s\u0000-\u001f\u007f]*$/.test(r.data.next) && !r.data.next.startsWith('/t/') ? r.data.next : '/';
    if (safeDoor && next === '/') next = '/#door=' + safeDoor;
    $('p-open').href = next;
    setTimeout(() => location.replace(next), PAIR_LANDING_MS);
    return;
  }
  only('p-burned');
  $('p-burned-line').textContent = r.data && r.data.error ? r.data.error : 'This QR is not valid any more.';
}

const pages = { claim: claimPage, login: loginPage, account: accountPage, empty: emptyPage, offline: offlinePage, starting: startingPage, devices: devicesPage, trunk: devicesPage, pair: pairPage, audit: auditPage };
const run = pages[(document.querySelector('[data-page]') || document.body).dataset.page];
const boot = () => { if (run) run(); };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
