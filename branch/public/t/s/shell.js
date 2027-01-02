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

// A signed-in call: an expired (or moved) access token is refreshed once; no valid sign-in → /login.
async function authed(method, path, body) {
  let r = await call(method, path, body);
  if (r.status === 401 && r.data && r.data.reauth === 'refresh') {
    const f = await post('/t/auth/refresh');
    if (f.status === 200) r = await call(method, path, body);
  }
  // a wrong code or password is a 401 too, with its reason and no `reauth`: the page says it, nobody is signed out
  if (r.status === 401 && !(r.data && r.data.why && !r.data.reauth)) {
    location.replace('/login?next=' + encodeURIComponent(location.pathname));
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

// a `next` that stays on this origin
// (no backslash, whitespace or control character: browsers drop tabs and newlines, "/\t/x" → "//x")
function nextPath() {
  const n = new URLSearchParams(location.search).get('next') || '/';
  return /^\/(?!\/)[^\\\s\u0000-\u001f\u007f]*$/.test(n) && !n.startsWith('/t/') ? n : '/';
}

// ---- OAuth buttons (passkey WebAuthn helpers deferred to feat/passkey-login) -----------------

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

// Passkey helpers deferred to feat/passkey-login.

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
  const info = await post('/t/claim/ticket', { ticket });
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
    if (left < -1 && !ended && !$('c-approve').hidden) { ended = true; dead(await post('/t/claim/ticket', { ticket })); }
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
    const r = await post('/t/claim/totp', { ticket });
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
    const r = await post('/t/auth/oauth/' + encodeURIComponent(p.id) + '/start', { intent: 'claim', ticket });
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
    const r = await post('/t/claim/approve', { ticket });
    busy($('c-approve-btn'), false);
    if (r.status === 200) toSignup(); else if (!dead(r)) say($('c-approve-err'), errText(r), 'err');
  });
  $('c-refuse-btn').addEventListener('click', async () => {
    const r = await post('/t/claim/refuse', { ticket });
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
    const r = await post('/t/auth/signup', { ticket, email: $('c-email').value, password: $('c-password').value });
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
    const r = await post('/t/auth/totp/confirm', { ticket, code: digitsOnly($('c-code').value) });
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
    const f = await post('/t/auth/refresh');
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
  const st = await call('GET', '/t/state');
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
      location.assign('/t/auth/oauth/' + encodeURIComponent(p.id) + '/start?intent=login' + (n !== '/' ? '&next=' + encodeURIComponent(n) : ''));
    });
  }
  if (oauthErr) say($('l-err'), 'that sign-in was not accepted', 'err');
  if (oauthTicket) {
    const o = await post('/t/auth/mfa/options', { mfa_ticket: oauthTicket });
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
        const r = await post('/t/auth/login', { email: $('l-email').value, password: $('l-password').value });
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
      const m = await post('/t/auth/mfa', mode === 'totp' ? { mfa_ticket: ticket, totp: code } : { mfa_ticket: ticket, recovery: rec });
      if (m.status === 200) { finish(m); return; }
      if (m.data && m.data.why === 'ticket') ticket = '';
      say($('l-err'), errText(m), 'err');
    } finally {
      busy($('l-btn'), false);
    }
  });
  $('l-enroll-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const m = await post('/t/auth/mfa', { mfa_ticket: ticket, totp: digitsOnly($('l-enroll-code').value) });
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
    const r = await authed('GET', '/t/account');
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
    const r = await authed('POST', '/t/auth/step-up', body);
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
    const r = await guarded(() => authed('POST', '/t/account/totp/reset'), resetTotp);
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
    const r = await guarded(() => authed('POST', '/t/account/totp/confirm', { code: digitsOnly($('a-totp-code').value) }), confirmTotp);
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
    const r = await guarded(() => authed('POST', '/t/account/recovery/regenerate'), newCodes);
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
    const r = await guarded(() => authed('POST', '/t/account/password', body), changePw);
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
    await post('/t/auth/logout');
    location.replace('/login');
  });
  await load();
}

// ---- / (signed in, no root yet) and /offline -------------------------------------------------

async function whoami() {
  const r = await authed('GET', '/t/me');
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
    const r = await call('GET', '/t/state');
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

// The link to the computer ended before one byte of this page came back (the trunk's 502, relay/hub.rs). Ask
// until it answers, then load this very address again — a page a person opened, so nothing is ever sent twice.
// The question is `HEAD /`: relayed like the page, and not a path the app's service worker carries over its own
// channel. Fewer asks the longer it takes, none while the page is hidden.
// The trunk picks the computer by the phone, not by the address: with two of them another one answers while this
// page's own is still away, and it does not have what was asked for. So the page also waits for its own.
const LOST_WAITS = [2, 3, 5, 8, 13, 20, 30]; // seconds; the last one repeats

async function lostPage() {
  const KEY = 'bifrost-lost';
  let step = 0;
  // loaded again and lost again: go on waiting where the last one stopped, never from the start
  try {
    const was = JSON.parse(sessionStorage.getItem(KEY));
    if (was && Date.now() - was.at < 90000) step = was.step;
  } catch (e) { /* no storage */ }
  let timer = 0;
  let asking = false;
  let renewed = false;
  const mine = $('l-box').dataset.root;
  const mineBack = async () => {
    const r = await call('GET', '/t/me/roots');
    if (r.status === 200 && Array.isArray(r.data)) return !r.data.some((x) => x.id === mine && !x.online);
    return r.status === 401 || r.status === 403; // signed out: the address itself leads to the sign-in
  };
  const again = () => {
    try { sessionStorage.setItem(KEY, JSON.stringify({ step, at: Date.now() })); } catch (e) { /* no storage */ }
    location.reload();
  };
  const plan = (ms) => {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(ask, ms);
  };
  const next = () => {
    const s = LOST_WAITS[Math.min(step, LOST_WAITS.length - 1)];
    $('l-status').textContent = 'not yet — asking again in ' + s + ' s';
    plan(s * 1000);
  };
  const ask = async () => {
    asking = true;
    $('l-status').textContent = 'asking your computer…';
    let st = 0;
    try {
      const r = await fetch('/', { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      st = r.status;
    } catch (e) { st = 0; }
    step += 1;
    // a long wait outlives the sign-in's short token: renew it here, so the page stays on its own address
    if (st === 401 && !renewed) {
      const s = (await post('/t/auth/refresh')).status;
      if (s === 200) renewed = true;
      else if (s && s !== 429) { again(); return; } // signed out: the address itself leads to the sign-in
    } else {
      renewed = false;
      if (st && ![429, 502, 503, 504].includes(st) && (await mineBack())) { again(); return; }
    }
    asking = false;
    next();
  };
  // "try again" asks now, and loads nothing while the computer is away (that would end on /offline, and the
  // address the person asked for would be gone)
  $('l-retry').addEventListener('click', (ev) => {
    ev.preventDefault();
    if (asking) return;
    clearTimeout(timer);
    ask();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else if (!asking) plan(500);
  });
  next();
}

async function offlinePage() {
  whoami();
  // back to the door as soon as one answers (the trunk sends us here again while none does)
  setTimeout(() => location.replace('/'), 10000);
}

// a recovery code is XXXX-XXXX (8) or XXXX-XXXX-XXXX-XXXX (16) — digits only (and spaces) is an authenticator code
const proofBody = (v) => (/^[\d ]+$/.test(v) && v.replace(/\D/g, '').length >= 6 ? { totp: v.replace(/\D/g, '') } : { recovery: v });

// ---- /trunk/permissions ----------------------------------------------------------------------
// What a role may do on each root and on the trunk itself (trunk/src/v1/roles.rs keeps and enforces it).
// Everything is changed here first; one save with a 2FA code sends all of it, or nothing.

async function permissionsPage() {
  const VERBS = [['get', 'see'], ['post', 'add'], ['patch', 'change'], ['delete', 'remove']];
  const K = VERBS.map((v) => v[0]);
  const LOCKED = 'Admin is always on, so you can’t lock yourself out.';
  const ADMIN_ONLY = 'Only an admin can have this one.';
  let page = null; // GET /t/roles, as saved
  let devs = [];
  let user = null; // page.user, as changed here
  let roleOf = {}; // branch id → 'admin' | 'user', as changed here
  let role = 'user'; // the role shown
  let open = ''; // the branch whose role is being picked
  let note = 0;

  const node = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const wire = (r) => (r === 'admin' ? 'admin' : 'user');
  const can = () => page.role === 'admin';
  // the four cells in force on a root
  const on = (u, id) => {
    const c = K.map((k) => (id && u.roots[id] && k in u.roots[id] ? u.roots[id][k] : u.every[k]));
    return c[0] ? c : [false, false, false, false];
  };
  // … and which of them differ from “every root”
  const apart = (u, id) => { const e = on(u); return on(u, id).map((c, i) => (c === e[i] ? null : c)); };

  // ---- the bar: what is not saved yet, or one short message
  const moved = () => devs.filter((d) => roleOf[d.id] !== wire(d.role)).map((d) => d.id);
  const changes = () => {
    const was = page.user;
    let n = K.filter((k) => user.every[k] !== was.every[k]).length;
    for (const r of page.roots) { const old = apart(was, r.id); n += apart(user, r.id).filter((c, i) => c !== old[i]).length; }
    return n + (user.join !== was.join) + (user.branches !== was.branches) + moved().length;
  };
  const bar = (err) => {
    clearTimeout(note);
    const n = changes();
    const first = can() && page.state !== 'saved';
    const ask = n > 0 || first;
    say($('m-say'), err || (n ? n + (n === 1 ? ' change' : ' changes') : 'not in force yet'), err ? 'err' : '');
    for (const id of ['m-code', 'm-save']) show($(id), ask);
    show($('m-undo'), n > 0);
    show($('m-bar'), ask || !!err);
  };
  const tell = (text) => {
    clearTimeout(note);
    say($('m-say'), text);
    for (const id of ['m-code', 'm-save', 'm-undo']) show($(id), false);
    show($('m-bar'));
    note = setTimeout(() => bar(), 2600);
  };

  // ---- the tables
  function cell(label, yes, opts, tap) {
    const b = node('button', 'oz-cell' + (opts.inherited ? ' inh' : ''), yes ? 'on' : 'off');
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(yes));
    b.setAttribute('aria-label', label);
    b.dataset.v = yes ? 'yes' : 'none';
    if (opts.differs) b.dataset.changed = '';
    if (!can()) b.disabled = true;
    else if (opts.locked) b.setAttribute('aria-disabled', 'true');
    b.addEventListener('click', () => (opts.locked ? tell(opts.locked) : tap()));
    return b;
  }
  function table(el, rows) {
    el.textContent = '';
    const hr = node('tr');
    hr.append(node('td'));
    for (const [k, what] of VERBS) {
      const th = node('th', '', k);
      th.scope = 'col';
      th.append(node('small', '', what));
      hr.append(th);
    }
    const head = node('thead');
    head.append(hr);
    const body = node('tbody');
    for (const [name, cells, cls] of rows) {
      const tr = node('tr', cls);
      const th = node('th', '', name);
      th.scope = 'row';
      tr.append(th);
      for (const c of cells) {
        const td = node('td');
        td.append(c || node('span', 'na', '·'));
        tr.append(td);
      }
      body.append(tr);
    }
    el.append(head, body);
  }
  // see off takes the other three with it; any other one on brings see
  const flip = (cells, i) => {
    const c = cells.slice();
    c[i] = !c[i];
    if (!c[0] && i === 0) c.fill(false);
    if (i > 0 && c[i]) c[0] = true;
    return c;
  };
  function tapEvery(i) {
    // what is set apart on a root stays set apart, also while “every root” passes over the same value
    const now = flip(on(user), i);
    user.every = Object.fromEntries(K.map((k, q) => [k, now[q]]));
    render();
  }
  function tapRoot(id, i) {
    const now = flip(on(user, id), i);
    user.roots[id] = Object.fromEntries(K.map((k, q) => [k, now[q]]).filter(([k, v]) => v !== user.every[k]));
    render();
  }

  function chips(el, now, pick) {
    el.textContent = '';
    for (const r of ['admin', 'user']) {
      const b = node('button', '', r);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(r === now));
      b.addEventListener('click', () => pick(r));
      el.append(b);
    }
  }

  function render() {
    // the page is drawn again at each tap: the key the finger or the keyboard is on stays the same
    const at = document.activeElement && document.activeElement.getAttribute('aria-label');
    const admin = role === 'admin';
    const lock = admin ? LOCKED : '';
    show($('m-read'), !can());
    show($('m-role-blk'), can());
    chips($('m-role'), role, (r) => { role = r; render(); });
    $('m-roots-h').textContent = 'what ' + role + ' may do on each root';
    const every = admin ? [true, true, true, true] : on(user);
    table($('m-roots'), [['every root', VERBS.map((v, i) => cell('every root ' + v[1], every[i], { locked: lock }, () => tapEvery(i))), 'all']]
      .concat(page.roots.map((r) => {
        const now = admin ? every : on(user, r.id);
        return [r.name, VERBS.map((v, i) => cell(r.name + ' ' + v[1], now[i], { locked: lock, inherited: now[i] === every[i], differs: now[i] !== every[i] },
          () => tapRoot(r.id, i)))];
      })));
    const old = page.roots.filter((r) => r.holds === false).map((r) => r.name);
    say($('m-old'), old.length ? 'Needs an update first: ' + old.join(', ') + '. Until then a limited user can’t open it directly.' : '');

    const own = (label, key) => cell(label, admin || user[key], { locked: lock }, () => { user[key] = !user[key]; render(); });
    const shut = (label) => cell(label, admin, { locked: lock || ADMIN_ONLY });
    table($('m-trunk'), [
      ['join a root', [null, own('join a root', 'join'), null, null]],
      ['branches', [own('branches see', 'branches'), shut('branches add'), shut('branches change'), shut('branches remove')]],
      ['sign-in', [shut('sign-in see'), null, shut('sign-in change'), null]],
    ]);

    const list = $('m-branches');
    list.textContent = '';
    $('m-count').textContent = devs.length > 1 ? String(devs.length) : '';
    for (const d of devs) {
      const b = node('button', 'oz-perm-row');
      b.type = 'button';
      b.dataset.id = d.id;
      b.disabled = !can();
      b.setAttribute('aria-label', d.name + ' · ' + roleOf[d.id]);
      b.setAttribute('aria-expanded', String(open === d.id));
      const t = node('span', 't', d.name + ' ');
      if (d.id === page.self_id) t.append(node('small', '', 'this branch'));
      b.append(t, node('span', 'e', roleOf[d.id] + (can() ? ' ›' : '')));
      b.addEventListener('click', () => { open = open === d.id ? '' : d.id; render(); });
      list.append(b);
      if (open !== d.id || !can()) continue;
      const c = node('div', 'oz-chips oz-perm-chips');
      chips(c, roleOf[d.id], (r) => {
        if (r === roleOf[d.id]) return;
        if (r === 'user' && !devs.some((x) => x.id !== d.id && roleOf[x.id] === 'admin')) { tell('One admin has to stay.'); return; }
        roleOf[d.id] = r;
        render();
      });
      // which one it is, before it is made admin: the name alone may be the same on two phones
      const day = new Date(d.created_at).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      list.append(c, node('p', 'm-hint', (d.created_via === 'qr' ? 'came by QR' : 'signed in') + ' · ' + day));
    }
    for (const id of ['m-roots-blk', 'm-trunk-blk', 'm-branches-blk']) show($(id));
    if (at) {
      const same = [...document.querySelectorAll('main [aria-label]')].find((e) => e.getAttribute('aria-label') === at);
      if (same && same !== document.activeElement) same.focus({ preventScroll: true });
    }
    bar();
  }

  function take(p) {
    page = p;
    user = copy(p.user);
    if (!can()) role = 'user';
  }
  async function branches() {
    const r = await authed('GET', '/t/devices');
    if (!r) return false;
    devs = (r.data.devices || []).filter((d) => !d.revoked_at);
    roleOf = Object.fromEntries(devs.map((d) => [d.id, wire(d.role)]));
    return true;
  }

  $('m-undo').addEventListener('click', () => {
    user = copy(page.user);
    roleOf = Object.fromEntries(devs.map((d) => [d.id, wire(d.role)]));
    $('m-code').value = '';
    render();
  });
  $('m-bar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const code = $('m-code').value.trim();
    if (!code) { bar('Type the code from your authenticator.'); $('m-code').focus(); return; }
    const ids = moved();
    const body = proofBody(code);
    // a role alone is saved alone: it must not put rules in force that nobody has saved yet
    if (!ids.length || changes() > ids.length) body.user = user;
    if (ids.length) body.branches = Object.fromEntries(ids.map((id) => [id, roleOf[id]]));
    busy($('m-save'), true);
    try {
      const r = await authed('PUT', '/t/roles', body);
      if (!r) return;
      $('m-code').value = '';
      if (r.status !== 200) { bar(errText(r)); $('m-code').focus(); return; }
      take(r.data);
      open = '';
      if (!(await branches())) return;
      render();
      tell('saved ✓');
    } finally {
      busy($('m-save'), false);
    }
  });

  const r = await authed('GET', '/t/roles');
  if (!r) return;
  if (r.status !== 200) { say($('m-msg'), errText(r), 'err'); return; }
  take(r.data);
  if (await branches()) render();
  if (page.state === 'unreadable') say($('m-msg'), 'The saved permissions can’t be read: every user is shut out until an admin saves again.', 'err');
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
  const stepUp = async (ev) => {
    if (ev) ev.preventDefault();
    const r = await authed('POST', '/t/auth/step-up', proofBody($('d-stepup-code').value.trim()));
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
    const r = await authed('GET', '/t/devices');
    if (!r) return;
    const d = r.data;
    me = { device: { id: d.self_id, role: d.role, fresh: d.fresh } };
    const mi = (d.devices || []).find((x) => x.id === d.self_id);
    if (mi) me.device = Object.assign(me.device, mi);
    const activeDevs = (d.devices || []).filter((x) => !x.revoked_at);
    devs = activeDevs;
    const ar = await authed('GET', '/t/account');
    if (ar && ar.status === 200) {
      acct = ar.data;
      $('d-email').textContent = ownerLabel(acct.account);
      $('d-stepup-lead').textContent = 'This needs a fresh code from your authenticator (good for 10 minutes on this branch).';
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
    const rr = await authed('GET', '/t/roots');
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
    const word = dev.role === 'admin' ? 'admin' : 'user';
    role.className = 'role ' + word + (you ? ' you' : '');
    role.textContent = word + (you ? ' · this branch' : '');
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
        const r = await authed('PATCH', '/t/devices/' + encodeURIComponent(dev.id), { name });
        if (!r) return;
        if (r.status !== 200) { say2(errText(r), 'err'); return; }
        await load();
      });
      rename.append(inp, save);
      acts.append(rename);
      if (isAdmin()) {
        const rm = document.createElement('button');
        rm.className = 'oz-k danger';
        rm.type = 'button';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => {
          const doRemove = async () => {
            const r = await guarded(() => authed('DELETE', '/t/devices/' + encodeURIComponent(dev.id), {}), doRemove);
            if (!r) return;
            if (r.status === 200) {
              if (you) { location.replace('/login'); return; }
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
              you ? 'This is the branch you are using — you sign out of it now.'
                  : 'Its sessions, routes and voice die with it. It signs in again with email + 2FA.',
              doRemove);
        });
        acts.append(rm);
      } else if (you) {
        const rm = document.createElement('button');
        rm.className = 'oz-k danger';
        rm.type = 'button';
        rm.textContent = 'Sign out';
        rm.addEventListener('click', () => ask('sign out ' + dev.name + '?', 'This branch signs out.', async () => {
          const r = await authed('DELETE', '/t/devices/' + encodeURIComponent(dev.id), {});
          if (!r) return;
          if (r.status === 200) { location.replace('/login'); return; }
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
          const r = await guarded(() => authed('DELETE', '/t/roots/' + encodeURIComponent(rt.id), {}), doRemoveRoot);
          if (!r) return;
          if (r.status === 200) {
            row.remove();
            await load();
            return;
          }
          say2(errText(r), 'err');
        };
        ask('remove ' + rt.name + '?',
            'It disconnects now and its key is refused for good. To add it back later, run on that machine: bash root.sh --rejoin',
            doRemoveRoot,
            { yes: 'Remove ' + rt.name, tag: 'immediate', rows: [['root', rt.name]].concat(rt.wg_fp ? [['tunnel key', String(rt.wg_fp)]] : [], [['effect', 'disconnects now · key refused for good', true]]) });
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
      const r = await authed('PATCH', '/t/roots/' + encodeURIComponent(rt.id), { name });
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
      const r = await authed('POST', '/t/kill', { lockdown });
      if (!r) return;
      if (r.status === 200) {
        show($('d-kill-sheet'), false);
        $('d-list').textContent = '';
        $('d-count').textContent = '';
        location.replace('/login?killed=1');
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
      const r = await authed('POST', '/t/auth/step-up', proofBody(v));
      if (!r) return;
      if (r.status !== 200) { say($('d-uc-err'), errText(r, 'that confirmation was not accepted'), 'err'); return; }
      const u = await authed('POST', '/t/unclaim', { confirm: $('d-uc-name').value.trim() });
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
    const r = await authed('POST', '/t/auth/step-up', proofBody($('p-stepup-code').value.trim()));
    if (!r) return;
    if (r.status !== 200) { say($('p-stepup-err'), errText(r), 'err'); return; }
    await afterStepUp();
  });
  const tick = async () => {
    if (!id || closed) return;
    const r = await authed('GET', '/t/pair/qr/' + encodeURIComponent(id));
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
      const word = r.data.role === 'admin' ? 'admin' : 'user';
      $('p-joined-role').textContent = word;
      $('p-joined-line').textContent = 'joined: ' + (r.data.device_name || 'phone') + ' · ' + word;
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
      ? await authed('POST', '/t/pair/qr/' + encodeURIComponent(id) + '/regenerate', {})
      : await authed('POST', '/t/pair/qr', {});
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
      await authed('DELETE', '/t/pair/qr/' + encodeURIComponent(id), {});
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
    const r = await authed('GET', '/t/audit?' + q.toString());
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
  const r = await post('/t/pair/redeem', { token: tok });
  if (r.status === 200) {
    only('p-joined');
    const devRole = r.data.device && r.data.device.role === 'admin' ? 'admin' : 'user';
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

const pages = { claim: claimPage, login: loginPage, account: accountPage, empty: emptyPage, offline: offlinePage, starting: startingPage, lost: lostPage, devices: devicesPage, trunk: devicesPage, permissions: permissionsPage, pair: pairPage, audit: auditPage };
const run = pages[document.body.dataset.page];
if (run) run();
