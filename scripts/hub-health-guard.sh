#!/usr/bin/env bash
# hub-health-guard.sh — auto-heal hub-app, tailnet serve map, rootlink (outage-restore-r1)
# Runs from hub-health-guard.timer every 5 min; installed as ~/.local/share/yggdrasil/hub/bin/hub-health-guard.sh.
# Test: sim/health-guard-test.sh (the HG_* variables only exist for it).
set -u
LOG=${HG_LOG:-$HOME/.local/share/yggdrasil/hub/logs/health-guard.log}
HUB=${HG_HUB:-http://127.0.0.1:4502}
LAB=${HG_LAB:-$HOME/.local/share/yggdrasil-root-lab}
NAP=${HG_SLEEP:-1}   # 1 = the real waits; 0 in the test
say(){ echo "$(date -Iseconds) $*" >>"$LOG"; }
unit_known(){ systemctl --user cat "$1" >/dev/null 2>&1; }
app_up(){ curl -s -m6 -o /dev/null "$HUB/pair"; }
# 1. hub-app unit alive?
systemctl --user is-active --quiet hub-app || { say "hub-app down — restarting"; systemctl --user restart hub-app; }
# 2. hub-app actually answering?
if ! app_up; then
  say "hub-app not answering — restarting"
  systemctl --user restart hub-app
  # wait for it (up to ~30 s): a 502 on ap and a refused token call right after the restart are the
  # restart, not a dead rootlink (12-13 10:20: the guard went on to mint tokens against a booting app)
  for _ in $(seq 1 15); do [ "$NAP" = 1 ] && sleep 2; app_up && break; done
fi
# 3. tailnet 8447 serving? (serve map wiped by tailscaled restarts)
curl -sk -m8 -o /dev/null https://omarchy.tail5435b1.ts.net:8447/ || {
  say "8447 not serving — re-arming tailscale serve"
  tailscale serve --bg --https=8447 http://127.0.0.1:8101 >>"$LOG" 2>&1; }
# the v0.9 lab root's link tokens: only a v0.9 install has a root secret and the endpoint answers JSON
mint_tokens(){
  local f sec='' body n
  for f in "$LAB/root.json" "$LAB/root.v0.json"; do
    sec=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["root_secret"])' "$f" 2>/dev/null) && [ -n "$sec" ] && break
    sec=''
  done
  [ -n "$sec" ] || { say "no v0.9 root secret in $LAB — no link tokens to mint"; return 1; }
  body=$(curl -s -m8 -X POST "$HUB/api/roots/omarchy-lab/tokens" -H "x-root-secret: $sec") || true
  n=$(printf %s "$body" | python3 -c '
import sys, json
try:
    t = json.load(sys.stdin).get("link_tokens", [])
except Exception:
    t = []
if t:
    open(sys.argv[1], "w").write("\n".join(t) + "\n")
print(len(t))' "$LAB/link-tokens" 2>/dev/null)
  if [ "${n:-0}" -gt 0 ]; then say "guard: wrote $n tokens"; return 0; fi
  say "no link tokens in the answer (${#body} bytes) — tokens left as they are"
  return 1
}
# 4. public ap path (502 = rootlink dead): bridge up? tokens fresh? dial alive?
code=$(curl -s -m10 -o /dev/null -w "%{http_code}" https://ap.veraldar.org/pair)
if [ "$code" = "502" ]; then
  if unit_known yggdrasil-root-dial; then
    say "ap 502 — restarting hub-bridge + dialer"
    systemctl --user restart hub-bridge yggdrasil-root-dial
  else
    say "ap 502 — restarting hub-bridge"   # v1: no v0.9 dialer, the bridge dials the trunk itself
    systemctl --user restart hub-bridge
  fi
  [ "$NAP" = 1 ] && sleep 6
  code=$(curl -s -m10 -o /dev/null -w "%{http_code}" https://ap.veraldar.org/pair)
fi
if [ "$code" = "502" ]; then
  if unit_known yggdrasil-root-dial; then
    say "ap still 502 — minting fresh link tokens + redial"
    mint_tokens
    systemctl --user restart yggdrasil-root-dial
  else
    say "ap still 502 (v1: nothing else to mint or redial)"
  fi
fi
