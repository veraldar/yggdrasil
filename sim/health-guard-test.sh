#!/usr/bin/env bash
# sim/health-guard-test.sh — scripts/hub-health-guard.sh against stubbed curl/systemctl/tailscale (no live unit is touched).
# 12-13 10:20: ap answered 502 while hub-app was restarting; the guard went on to mint link tokens and piped the
# refused/empty answer into json.load → JSONDecodeError traceback in health-guard.log.
# Usage: sim/health-guard-test.sh [SCRIPT]   (default scripts/hub-health-guard.sh)
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
SCRIPT=${1:-$HERE/scripts/hub-health-guard.sh}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail=0
ok(){ echo "PASS $*"; }
bad(){ echo "FAIL $*"; fail=1; }
mkdir -p "$T/bin"
# curl: the answers come from files in $T/ans; every call is logged
cat >"$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo "curl $*" >>"$T/calls"
case "$*" in
  *"/api/roots/omarchy-lab/tokens"*) cat "$T/ans/tokens" 2>/dev/null; exit 0 ;;
  *"ap.veraldar.org/pair"*) cat "$T/ans/ap" ; exit 0 ;;
  *"/pair"*) [ -e "$T/ans/app-down" ] && exit 7; exit 0 ;;
  *) exit 0 ;;
esac
STUB
cat >"$T/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "systemctl $*" >>"$T/calls"
case "$*" in
  *"cat yggdrasil-root-dial"*) [ -e "$T/ans/has-dial" ] ;;
  *) exit 0 ;;
esac
STUB
printf '#!/usr/bin/env bash\necho "tailscale $*" >>"$T/calls"\n' >"$T/bin/tailscale"
chmod +x "$T/bin/"*
export T
run(){ # run the guard in a clean scene; ans/* set by the caller
  : >"$T/calls"; rm -f "$T/log"
  PATH="$T/bin:$PATH" HG_LOG="$T/log" HG_LAB="$T/lab" HG_HUB=http://stub HG_SLEEP=0 HOME="$T" bash "$SCRIPT" >"$T/out" 2>&1
}
scene(){ rm -rf "$T/ans" "$T/lab"; mkdir -p "$T/ans" "$T/lab"; echo -n 502 >"$T/ans/ap"; }

# 1. the 12-13 case: v0.9 lab root, ap 502, the token endpoint answers nothing
scene; touch "$T/ans/has-dial"; echo '{"root_secret":"s3cret"}' >"$T/lab/root.json"; echo "old-token" >"$T/lab/link-tokens"
run
if grep -qE "Traceback|JSONDecodeError" "$T/log" "$T/out" 2>/dev/null; then bad "1: a traceback in the log (empty token answer)"; else ok "1: no traceback when the token answer is empty"; fi
if [ "$(cat "$T/lab/link-tokens")" = "old-token" ]; then ok "1: link-tokens left as they were"; else bad "1: link-tokens clobbered: $(cat "$T/lab/link-tokens")"; fi
grep -q "systemctl --user restart yggdrasil-root-dial" "$T/calls" && ok "1: dialer still restarted" || bad "1: dialer not restarted"

# 2. the token endpoint answers: tokens written
scene; touch "$T/ans/has-dial"; echo '{"root_secret":"s3cret"}' >"$T/lab/root.json"
echo '{"link_tokens":["t1","t2"]}' >"$T/ans/tokens"
run
[ "$(cat "$T/lab/link-tokens" 2>/dev/null | tr '\n' ,)" = "t1,t2," ] && ok "2: tokens written" || bad "2: tokens not written"
grep -q "wrote 2 tokens" "$T/log" && ok "2: logged" || bad "2: not logged"

# 3. v1 (12-15): no v0.9 dialer unit, no root_secret in root.json → no token call, no dialer restart, no traceback
scene; echo '{"id":"omarchy-lab"}' >"$T/lab/root.json"
run
if grep -q "tokens" "$T/calls"; then bad "3: v1 called the token endpoint"; else ok "3: v1 does not mint tokens"; fi
if grep -q "yggdrasil-root-dial" <(grep "restart" "$T/calls"); then bad "3: v1 restarted a dialer that does not exist"; else ok "3: v1 does not restart a dialer"; fi
grep -q "restart hub-bridge" "$T/calls" && ok "3: bridge restarted" || bad "3: bridge not restarted"
grep -qE "Traceback|JSONDecodeError" "$T/log" "$T/out" 2>/dev/null && bad "3: traceback" || ok "3: no traceback"

# 4. v0.9, no secret anywhere: said once, no traceback
scene; touch "$T/ans/has-dial"
run
grep -qE "Traceback|JSONDecodeError" "$T/log" "$T/out" 2>/dev/null && bad "4: traceback" || ok "4: no traceback without a root secret"

# 5. a healthy ap: nothing is restarted
scene; echo -n 200 >"$T/ans/ap"
run
grep -q "restart" "$T/calls" && bad "5: healthy, yet restarted: $(grep restart "$T/calls" | head -2)" || ok "5: healthy → no restart"
[ -s "$T/log" ] && bad "5: healthy, yet logged: $(head -2 "$T/log")" || ok "5: healthy → silent"

# 6. hub-app down: restarted, then the guard waits for it (the app answers again on the 3rd poll) instead of going on
scene; echo -n 200 >"$T/ans/ap"; touch "$T/ans/app-down"
run
grep -q "restart hub-app" "$T/calls" && ok "6: hub-app restarted when it does not answer" || bad "6: hub-app not restarted"
[ "$fail" = 0 ] && echo "ALL PASS" || echo "FAILED"
exit $fail
