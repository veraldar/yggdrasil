# Trunk v1 — IDP API as built (M1)

What `bifrost-net trunk` answers itself after M1, for the streams that call it (APP: device-auth,
INSTALL: the claim in `trunk.sh`, LADDER: G3.6 steps 1–3). Spec §7 is the plan; this is the shape.
Code: `trunk/src/v1/idp/api.rs`. Contract shapes (tokens, cookies, `why`) are C3 and unchanged.

## Rules for every call
- Every write (POST/PATCH/PUT/DELETE) needs `Origin` = `public_url` (or `https://<extra_name>`),
  browsers and scripts alike → else `403 {"why":"origin"}`. JSON object bodies, ≤ 64 KiB.
- P12 on everything: one request per connection, `Connection: close`, chunked → 411, conflicting
  `Content-Length` → 400.
- Signed-in calls carry the `bifrost_device` cookie (or `Authorization: Bearer <paseto>`). A refusal is
  `401 {"why","reauth"}` exactly as C3 (`expired`/`region` → `refresh`, else `login`).
- Fresh = a second factor on this device within 600 s; a change that needs it answers
  `403 {"why":"step-up","step_up":true}`.
- Lockouts answer `429 {"error","why":"locked","retry_after":s}` + `Retry-After`.

## Anyone
| Call | Body → answer |
|---|---|
| `GET /t/state` | → `{claimed, has_roots, lockdown, providers[]}` |

## F1 · Claim (410 `{"why":"claimed"}` once claimed)
| Call | Body → answer |
|---|---|
| `POST /t/claim/begin` | `{code}` → `{ticket, url: "<public_url>/claim#t=<ticket>", expires_in}`; wrong → `401 {"why":"wrong","left"}`; the 5th wrong in total → `423 {"why":"locked"}` (until `trunk-ctl claim-reset`) |
| `POST /t/claim/ticket` | `{ticket}` → `{state: "begun"\|"approved", code: "482-917"\|null, via: "agent"\|"console", host, expires_in, pending_email, providers}` (what `/claim` shows) |
| `POST /t/claim/approve` · `/t/claim/refuse` | `{ticket}` → `{ok}` (refuse burns the ticket and rotates the code) |
| `POST /t/auth/signup` | `{ticket, email, password}` (ticket approved) → `{totp_uri, qr_svg, secret}`; rules: 12–128 chars, not in the top-100k, not the email |
| `POST /t/auth/totp/confirm` | `{ticket, code}` → `{recovery_codes[10], device, next:"/"}` + cookies; the trunk is claimed |

The agent's side, in a script: `trunk-ctl claim-code --json` → `{code, display, expires_in, rotated_at,
url, begin, attempts_left}`; then `POST /t/claim/begin` with `Origin: <url>`; open the returned `url`.
`sim/trunk-v1/claim-admin.py` does the whole claim for rigs (TOTP computed from `secret`).

## F2 · Sign in
| Call | Body → answer |
|---|---|
| `POST /t/auth/login` | `{email, password}` → `{mfa_ticket, mfa:["totp","recovery"]}`, or after a console 2FA reset `{mfa_ticket, mfa:["totp"], enroll:{totp_uri, qr_svg, secret}}`; wrong email or password → `401 {"error":"email or password is not right","why":"credentials"}` (same body, same argon2 time) |
| `POST /t/auth/mfa` | `{mfa_ticket, totp}` or `{mfa_ticket, recovery}` → `{ok, device, next:"/"}` + cookies (+ `recovery_left` / `recovery_codes` when enrolling); bad ticket → `401 {"why":"ticket"}`; bad code → `401 {"why":"code"}` |
| `POST /t/auth/refresh` | (cookie `bifrost_refresh`, path `/t/auth`) → `{ok, exp}` + both cookies rotated; dead token → `401 {"why","reauth":"login"}` + cookies cleared; a replaced token past the 30 s grace revokes the device |
| `POST /t/auth/step-up` | `{totp}` or `{recovery}` → `{ok, fresh_until, recovery_left}`; a `totp` on an account with no authenticator → `400 {"why":"no-authenticator"}`, not counted toward any lock (it can never pass; 12-02 such tries locked a passkey-only owner out) |
| `POST /t/auth/logout` | → `{ok, next:"/login"}`, device revoked (`signed out`), cookies cleared |
| `GET /t/me` | → `{account:{id,email,role}, device:{id,name,role,created_via,created_at,last_2fa_at,fresh,fresh_until}, trunk:{id,host,url}, token:{exp,rgn}, has_roots}` |

Cookies: `bifrost_device` (PASETO, path `/`) and `bifrost_refresh` (`bfnr-…`, path `/t/auth`), both
`HttpOnly; Secure; SameSite=Strict`, `Max-Age` = the refresh life (30 d) so an expired access token is
still presented (→ `expired` → refresh) instead of vanishing.

## 2FA management (signed in; changes need fresh)
`GET /t/account` → `{account, device, password:true, totp:{enrolled,enrolled_at}, recovery:{left,total},
passkeys:[], passkeys_ready:false, fresh_s}` · `POST /t/account/password {current,new}` ·
`POST /t/account/totp/reset` → `{totp_uri, qr_svg, secret}` then `POST /t/account/totp/confirm {code}`
(the old authenticator works until then) · `POST /t/account/recovery/regenerate` → `{recovery_codes[10]}`.

## Pages (shell, CSP of §8)
`/claim` (410 once claimed), `/login` (tries the refresh cookie first, then the form; `?next=` same-origin
path), `/account`, `/offline`, and `/` = the empty-trunk page while signed in with no root. A door page
without a valid token → `302 /login?next=<path>` (`/` → `/login`); an API call → `401` C3 body. Assets
under `/t/s/`. `/install/root.sh|.exe` are 503 placeholders until INSTALL.

## Console (`trunk-ctl`, root-only socket)
`state` · `claim-code [--json]` · `claim-link` · `claim-reset` · `account list | reset-2fa [EMAIL] |
reset-password [EMAIL] | unlock [EMAIL]` · `unlock` · `audit tail [N] | verify` · `backup [DIR]` ·
`backup check FILE`.

## Rig timers (`TRUNK_TEST_FAST=1`, never in production; counts never change)
claim rotation 300 s → 5 s (overlap 15 s → 1 s), claim ticket 10 min → 60 s, access 15 min → 20 s,
refresh grace 30 s → 3 s, fresh 600 s → 10 s, password lock 1 min…1 h → 1 s…60 s, TOTP lock 15 min →
15 s, per-/24 window 1 h → 60 s. argon2 cost and the TOTP step are never shortened.

## M4 · OAuth and passkeys (as built)
Code: `trunk/src/v1/idp/oauth.rs`, `passkey.rs`, `challenge.rs` (+ migration `002_auth_challenges.sql`).
Every ceremony is one-use and short-lived in `auth_challenges` (the handle's sha256 + the state sealed
under trunk-kek; OAuth 600 s, passkeys 120 s; rig: 60 s / 30 s); at most 16 live per /24 (/48) and
4096 in total → `429 {"why":"busy"}`.

**Origins.** A write's `Origin` may be `public_url`, `https://<extra name>` or any of `origins`
(spec §11 step 6 adds `ap.` there); passkeys accept the same list.

**Config (C2 + optional keys).** `[oauth.google]` and `[oauth.github]` are presets (`client_id` +
`client_secret_file` only). Any other `[oauth.<id>]` is a generic OpenID Connect provider and needs
`issuer` (discovery at `<issuer>/.well-known/openid-configuration`). Optional: `display` (button
label), `kind` = `oidc` | `github`, `scopes`, `authorize_url` / `token_url` / `api_url` (providers
without discovery, rigs). URLs are https (plain http only to loopback). A provider whose secret file
is missing from `cred_dir` is off (no button; logged at start). Register the redirect URI
`<public_url>/t/auth/oauth/<id>/callback` (and the same on each extra name) at the provider.
Passkeys: `rp_id` (default: the public host) must be that host or a parent of every origin in
`public_url` + `extra_names` + `origins` — checked at start.

| Call | Body → answer |
|---|---|
| `GET /t/state` | `providers` is now `[{id, name}]` (configured and with their secret) |
| `GET /t/auth/oauth/:p/start?intent=login[&next=/path]` | → `302` to the provider + cookie `bifrost_oauth` (`Path=/t/auth/oauth; HttpOnly; Secure; SameSite=Lax`) binding the flow to this browser; refusal → `302 /login#e=oauth` (`intent=claim` is POST only; a GET → `302 /claim`) |
| `POST /t/auth/oauth/:p/start` | `{intent:"login"\|"claim", ticket?, next?}` → `{url}` + the binding cookie (claim: the ticket must be approved) |
| `GET /t/auth/oauth/:p/callback` | login, known identity → `302 /login[?next=…]#mfa=<ticket>&via=<p>` (no device yet); claim → `302 /claim#t=<ticket>&via=<p>` (admin made, TOTP owed); anything refused → `302 /login#e=oauth` (or `/claim#t=…&e=oauth`, only in the browser holding the binding cookie) + audit `auth.oauth_fail {provider, intent, why}`, why ∈ state, denied, exchange, malformed, alg, kid, signature, iss, aud, exp, nonce, email_unverified, unknown_identity, disabled, claim, lockdown, provider |
| `POST /t/claim/totp` | `{ticket}` → `{totp_uri, qr_svg, secret}` of the OAuth claim's pending authenticator; then `POST /t/auth/totp/confirm` as before |
| `POST /t/claim/ticket` | adds `pending_via: "password" \| "oauth:<p>" \| null` |
| `POST /t/auth/mfa/options` | `{mfa_ticket}` → `{mfa:[…], via?, enroll?}` (the OAuth path's second step asks here) |
| `POST /t/auth/login` | `mfa` gains `"passkey"` when the account has one |
| `POST /t/auth/passkey/begin` (`/t/passkey/options`) | `{intent:"login"\|"step-up"\|"mfa", mfa_ticket?}` → `{challenge, options:{publicKey}}` (WebAuthn JSON, binary as base64url); no passkey → `409 {"why":"no-passkey"}`; locked → 429 |
| `POST /t/auth/passkey/finish` (`/t/passkey/verify`) | `{intent, challenge, credential, mfa_ticket?}` → login/mfa: `{ok, device, next, passkey}` + cookies (an **admin** device); step-up: `{ok, fresh_until, recovery_left}`; refused → `401 {"why":"passkey"}` (audit `auth.passkey_fail {intent, why}`: origin, rp_id, uv, counter, signature, challenge, …), a used/expired/wrong-kind handle → `401 {"why":"challenge"}`. Every failure counts toward the network's lock; `mfa` and `step-up` failures also toward the TOTP lockout (5 → 15 min) — an anonymous `login` never does (it must not be able to lock the owner out). The sign counter must move past the **stored** one (not just the copy sealed at begin) |
| `GET /t/account` | `passkeys:[{id,name,created_at,last_used,sign_count}]`, `passkeys_ready:true`, `password:false` for an OAuth-only account, `oauth:[{provider,name,issuer,email,created_at}]` |
| `GET /t/account/passkeys` | `{passkeys:[…]}` |
| `POST /t/account/passkeys/begin` (`…/options`) · `…/finish` (`POST /t/account/passkeys`) | admin device + fresh; `{name?}` → `{challenge, options}`; `{challenge, credential, name?}` → `{ok, passkey}`; at most 16 |
| `DELETE /t/account/passkeys/:id` | admin device + fresh → `{ok}` |

Audit actions added: `auth.oauth`, `auth.oauth_fail`, `oauth.link`, `account.create {via:"oauth"}`,
`passkey.add`, `passkey.add_fail`, `passkey.remove`, `auth.passkey_fail`; `auth.login` detail now
`{first, second[, provider]}` with first ∈ password, oauth, passkey and second ∈ totp, recovery, passkey.

## Phone by QR — the landing (fix after M4)
`POST /t/pair/redeem {token, name?}` → `{ok, device:{id,name,role}, next}` + cookies. `next` is where a
fresh sign-in lands (spec §5.6 F5 step 3): `/` while a root that runs the app is online (the door;
its first contact is the tree door, S8) or while no root is enrolled yet (the empty-trunk page);
`/offline` when roots exist but none is online. The phone's `/pair` page shows "joined …" and goes
to `next` by itself (no tap). The trunk never plants MAIN (the door's `/api/onboard` does).

## v1.1 · claim with a passkey, recovery sign-in, console recovery, unclaim (as built)
Spec: `claim-flow-spec.md` rev 1 (items B1, M1–M6, U1). Code: `idp/account.rs` (B1, M2, M5, `account
recover`), `idp/passkey.rs` (M1, M3, M4), `idp/unclaim.rs` (U1), `idp/qr.rs` (M6), migration
`003_passkey_backup.sql`. Three account kinds: password + authenticator, passkey only, both.

**B1 · one rule.** `account::methods(account)` → `{password, totp, passkeys, recovery_left, oauth}`.
`methods` lists `"password"` (a password hash) and/or `"passkey"` (≥ 1 passkey), in that order.
`recovery_signin` is true only for an account with no password hash and no OAuth identity (an OAuth
account keeps its codes as a second factor: MUST NOT CHANGE 13).

| Call | Body → answer |
|---|---|
| `GET /t/state` | once claimed adds `methods:["password"\|"passkey",…]`, `recovery_signin:bool` (unclaimed: neither key) |
| `GET /t/account` | adds `methods` (the same array of strings as `/t/state`: `["password"]`, `["passkey"]` or `["password","passkey"]`), `recovery_signin`, `single_device` (the M4 warning, see below); `passkeys[]` items add `backed_up: true\|false\|null` |
| `POST /t/claim/ticket` | adds `qr_svg` (always, for the live ticket): the claim link `<public_url>/claim#t=<ticket>` as an inline SVG (no `style=`) |
| `POST /t/claim/passkey/begin` | `{ticket}` (approved) → `{challenge, options:{publicKey}}`; user `owner`, display `<host> owner`; bad ticket `401 why:ticket`, not approved `409 why:state`, claimed `410 why:claimed`, too many prompts `429 why:busy` |
| `POST /t/claim/passkey/finish` | `{ticket, challenge, credential, name?}` → `{recovery_codes[10] (16 chars, XXXX-XXXX-XXXX-XXXX), device, next:"/", passkey:{id,name,backed_up}, single_device}` + cookies; one transaction (account with no email and no password, role admin + passkey + codes + `claimed_at`); the device is `created_via:"claim"`, admin, fresh. Refusals as begin, plus a challenge begun under another ticket / used / expired `401 why:challenge`, a refused registration (no UV, wrong origin …) `400 why:passkey` (audit `passkey.add_fail`), a race lost `410 why:claimed` |
| `POST /t/auth/recovery` | `{code}` → `{ok, device, next:"/account#passkeys", recovery_left}` + cookies (an admin device, fresh). Only when the sole active account has `recovery_signin`; otherwise exactly a wrong code: `401 {"error":"that code is not right","why":"code"}`, nothing used up. Unclaimed `409 why:unclaimed`, lockdown `403 why:lockdown`. The network lock only (20 wrong per /24 per hour → `429`), never the account's second-factor lock |
| `POST /t/auth/recover/ticket` | `{ticket}` → `{qr_svg, expires_in}`: the recovery link `<public_url>/login#recover=<ticket>` as an inline SVG (the same `qr::svg` as `/t/claim/ticket`'s `qr_svg`), for "open this link on your phone". Checks the ticket, never burns it (the link still works after), never logs or audits it. Wrong, used or expired ticket `401 why:ticket` (counts toward the network lock); unclaimed `409`; lockdown `403` |
| `POST /t/auth/recover/passkey/begin` | `{ticket}` (from `trunk-ctl account recover`) → `{challenge, options}` (existing passkeys excluded); dead/used/expired ticket `401 why:ticket`; unclaimed `409`; lockdown `403`; 16 passkeys `409 why:full` |
| `POST /t/auth/recover/passkey/finish` | `{ticket, challenge, credential, name?}` → `{ok, device, next:"/account#passkeys", recovery_codes[10], passkey:{id,name,backed_up}}` + cookies. One transaction: the ticket is burned (once — a racing second finish gets `401 why:ticket`), the new passkey, 10 new codes (the old ones die; 16 chars for a password-less account, else 8). The device is admin and fresh; the old passkeys stay listed |
| `POST /t/account/password/add` | `{email, new}` (admin + fresh) → `{ok, email, methods}`; a password exists → `409 why:exists`; not fresh → `403 why:step-up`; a member → `403 why:role`; signup's rules (`400 why:email` / `why:password`) |
| `POST /t/auth/login` | an account with a passkey and **no** authenticator (a passkey account that added a password) → `{mfa_ticket, mfa:["passkey","recovery"]}` (`"recovery"` while codes are left), **no** `enroll`: the second factor is the passkey (`/t/auth/passkey/*`, `intent:"mfa"`) or a recovery code (`/t/auth/mfa {mfa_ticket, recovery}`). A new authenticator is never enrolled on the spot for such an account (the password alone would let anyone in). Without a passkey, unchanged |
| `POST /t/unclaim` | `{confirm}` → `{ok, roots_revoked, devices_revoked, next:"/claim"}` + cookies cleared. Refusals (nothing changes): a member `403 why:role`; the second factor on this device older than 120 s `403 {why:"step-up", step_up:true, max_age_s:120}` (step up with `/t/auth/step-up` or the passkey step-up, then call again); `confirm` ≠ the host (`/t/me` `trunk.host`, case-insensitive) `400 why:confirm` |
| `POST /t/account/passkeys/finish` | adds `passkey.backed_up` and `single_device` |

`single_device` (claim finish, passkey add) and the account page's warning: the account has no
password and no passkey with `backed_up == true` (a passkey whose flags are not known yet — `null`,
from before v1.1 — warns nobody). `backed_up` is read from the registration (BE/BS flags) and updated at
every passkey sign-in.

**Every registration** (account, claim, recover) sends `authenticatorSelection: {residentKey:"preferred",
requireResidentKey:false, userVerification:"required"}`.

**Unclaim** (both doors, `idp/unclaim.rs`): one transaction — every live root `revoked_at = now,
revoked_why = 'trunk unclaimed'` (rows stay), the kill-switch's writes (devices revoked, refresh tokens
retired, QRs burned, pending enrollments refused, kill epoch + 1), then `DELETE` in this order:
`refresh_tokens, pins_seen, pair_tokens, auth_challenges, passkeys, oauth_ids, recovery_codes, totp,
devices, accounts, limits`; meta `claimed_at, lockdown, recover_hash, recover_expires` removed; the claim
row `attempts_total = 0, locked = 0`, code and ticket columns NULL. After the commit: `root.revoked` to
each root (link cut), the kill-switch's live cut (`kill` with the new epoch), the in-memory second-factor
tickets and pending authenticators cleared, the claim runtime reset, a new claim code (the 0600 file).
Audit (append-only, nothing deleted): `trunk.unclaim {via:"web"|"console", roots, devices, epoch}`.

Audit actions added: `account.create {via:"claim", method:"passkey"}`, `passkey.add {via:"claim"|"recover",
backed_up}`, `recovery.issue {via?}`, `auth.login {via:"claim", second:"passkey"}` /
`{first:"recovery", second:"recovery"}` / `{first:"console", second:"passkey"}`, `auth.login_fail
{step:"recovery"}`, `account.password_add`, `account.recover_link {via:"console", expires_in}` (never the
ticket), `trunk.unclaim`.

**Console.**
- `trunk-ctl claim-link --qr` → the link, a blank line, the QR, a blank line, `valid 10 minutes — a new
  one: sudo trunk-ctl claim-link --qr`. `claim-link` alone is unchanged (the link only).
- `trunk-ctl account recover [EMAIL|ID] [--qr]` → `<public_url>/login#recover=<ticket>` (32 bytes, 10 minutes,
  one use; a new one kills the old; only its sha256 in meta `recover_hash` + `recover_expires`), then the
  QR with `--qr`, then one line. Unclaimed → exit 1, `this trunk is not claimed — there is no account to
  recover …`.
- `trunk-ctl account reset-password` on an account with no email (a passkey account) → exit 1, `… has no
  email: it signs in with a passkey — use sudo trunk-ctl account recover --qr …` (a password there could not
  be used to sign in and would switch the recovery-code sign-in off).
- `trunk-ctl unclaim` → what would go (account label — the email or `owner` —, computers, devices) and
  `nothing changed — to do it: sudo trunk-ctl unclaim --yes`; exit 0. `trunk-ctl unclaim --yes` → `trunk
  unclaimed: …`; works in a lockdown and lifts it. Unclaimed → exit 1.

**The terminal QR** (`qr::text`, the `qrcode` crate's unicode renderer, EC level M, quiet zone 4): each
character is two modules stacked, `U+2588 █` both light, `U+2580 ▀` top light, `U+2584 ▄` bottom light,
space both dark. Drawn for a dark terminal (lit = light module), so a camera sees dark on light. To
decode in a test: lit → light, else dark, two rows per line (`qr::tests::decode_text`).

**Rig timers (TRUNK_TEST_FAST=1).** The recovery link 10 min → 60 s; the unclaim's second-factor
window 120 s → 5 s (the answer's `max_age_s` says which).
