# The trunk's flow log (branch `ljoolq-obs`, 2026-12-02)

Why: on 12-02 the owner claimed ljoolq, installed a root and could not connect it. The trunk kept only its
hash-chained audit (security actions) and a few journal lines. No request log existed, the meter was
memory-only, and second-factor failures did not say what was tried. The friction could be pieced together,
but not read straight from the logs.

## Switch it on

Nothing is written unless `BIFROST_OBS_DIR` is set. Without it the trunk stays memory-only, as before. On
ljoolq a systemd drop-in sets it. `trunk.sh` rewrites the unit file but leaves drop-ins in place:

    /etc/systemd/system/yggdrasil-trunk.service.d/obs.conf
    [Service]
    Environment=BIFROST_OBS_DIR=/var/lib/yggdrasil-trunk/obs

Files:

- `<dir>/ap-events-YYYY-MM-DD.jsonl` — one event per line (UTC day).
- `<dir>/ap-min-….jsonl` — the meter's minute lines.

The folder is 0700 and files are 0600. The meter's writer caps each file at 64 MB/day and keeps 14 days. Its queue is bounded and never blocks a request.

Read it live: `sudo incus exec trunk-ljoolq -- tail -F /var/lib/yggdrasil-trunk/obs/ap-events-$(date -u +%F).jsonl`

## Events (`kind`)

| kind | where | fields |
|---|---|---|
| `http` | `server.rs` `Incoming::answer` — every answer the trunk writes itself | `m`, `p` (path: no query; segments that look like secrets → `~`; off-namespace paths keep 2 segments), `q` (query KEYS only), `st`, `ms`, `ua` (family: "Firefox · Linux"), `net` (/24), `dev`+`role` (when the request carries a valid token; `invalid` otherwise), `to` (redirect target path), `why`/`err`/`step_up`/`left`/`retry_after`/`reauth` from an error answer |
| `auth.second_fail` | `idp/account.rs` `second_factor` (step-up, mfa sign-in step, unclaim proof) | `what`, `tried` (totp\|recovery\|none), `why` (no-authenticator \| wrong-code \| used \| bad-chars \| len-N \| unknown \| empty), `totp_enrolled`, `recovery_left`, `account`, `net`, `locked_s` (set when this failure started a lockout) |
| `auth.second_locked` | same; a try refused during a lockout (no check runs, so the audit never saw these) | `what`, `scope` (account\|network), `left_s`, `net` |
| `auth.login_fail` | `idp/account.rs` `recovery_signin` | `step`, `why` (as above + `no-passwordless-account`), `ua`, `net` |
| `root.enroll.poll` | `roots/mod.rs` `enroll_poll` (an installer waiting) | `enrollment`, `status` (pending → approved/refused/expired/delivered), `left_s`, `first`. Logged on the first poll, on each status change and as a once-a-minute heartbeat. The 2-second polls get no `http` line. |
| `root.link_refused` / `root.link_up` / `root.link_down` | `relay/hub.rs` | `root` (the id the dialer CLAIMED — an old revoked install shows here), `why`, `name`, `link` |
| `door` | `relay/hub.rs` `relay_http` (a request passed through to the door root — written when it ends, any way out) | `root`, `m`, `p` (2 segments), `st` (the root's status, or 503 + `why: nolink`), `bytes`, `ms`, `dev`, `ua` |
| `ui` | `POST /t/obs/ui` (the pages' beacon: `shell.js` `uiBeacon`, `roots/assets/ui.js` `beacon`) | `ev` (passkey.get_error\|passkey.create_error), `intent`, `name` (DOMException name: NotAllowedError = closed/no passkey here), `page`, `ua`, `net` |

The audit entries `step_up.mfa_fail`, `mfa.mfa_fail` and `auth.login_fail` (step recovery) now carry `{tried, why, totp_enrolled, recovery_left}` as well.

`ua` marks in-app browsers: `· WebView` (Android WebView, `; wv)`) and `· Google app` (`GSA/`) — they keep their own cookies.

Never in a line: bodies, query values, cookies, tokens, tickets, codes, passwords, full IPs. Tests: `cargo test --release v1::obs`.

## Still not observable (proposals, not built)

1. **The real client address.** sni-443 hands ljoolq's TLS to Caddy as raw TCP with no PROXY line, so Caddy sees
   127.0.0.1 and every browser arrives as `127.0.0.0/24 · loopback`. Every per-network limit is then
   shared by all users: 20 failed second factors an hour, 5 enrolments per 10 min. Region checks are blind too.
   Fix: in `sni-443.conf`, add a `route ljoolq.veraldar.org 127.0.0.1:8444 proxy`, and give Caddy a site on :8444 with
   `listener_wrappers { proxy_protocol { allow 127.0.0.1/32 } tls }`. This touches the VPS :443 front that also carries ap.veraldar.org, so it needs the owner's go.
2. **Root side (root.sh, the bridge).** The installer writes no file: everything goes to the terminal. The bridge's `link.fail`
   meter event has no reason, and no line marks a dial start. Proposal: root.sh tees each step to
   `~/.local/share/yggdrasil-root/log/install-<ts>.jsonl` (step, ok, ms, enrolment status as it changes). The bridge's
   `link.fail` carries `why`, and `trunk-state.json` keeps `link.error`.
3. **The phone's browser context.** On 12-02 a paired phone lost its new sign-in 3 s after the pair (the next page load
   carried no cookie). Proof needs the page's side: which context ran /pair and which opened the tree. The `ua` WebView/Google
   app marks (added after that day) cover the in-app browser case server-side.
4. **The v1 trunk's gauges** `roots.linked` and `link` stay 0 in `ap-min-*.jsonl` while a root is linked: they are v0.9
   names the v1 hub never sets. Read `root.link_up`/`root.link_down` events instead.
