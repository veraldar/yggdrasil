#!/usr/bin/env bash
# sim/ice-port-rule/run.sh — does Chromium dial a remote ICE-TCP candidate on a PRIVATE address on a port below 1024?
# (the onboarding walk, 12-03: "Invalid candidate" for a LAN trunk on :443; a public one pins). One private network
# namespace (unshare -rn: nothing on this machine is touched): every address below sits on its loopback with a
# STUN-over-TCP responder (stun-tcp.py) on it; Chromium gets each as the only remote candidate (page.cjs).
#   bash sim/ice-port-rule/run.sh            PW_NODE_MODULES=<dir with playwright> (default ~/Work/tree-next/branch/node_modules)
# Prints per case: dialled? (the responder saw a connection), STUN answered, ICE state, getStats remote candidate,
# and Chromium's "Invalid candidate" lines. Exit 0 = the rule trunk.sh warns about still holds (12-03, Chromium
# 153.0.8010.12): a non-public address (RFC1918, CGNAT, link-local, ULA) on a port below 1024 is never dialled;
# public addresses on :443 and the same private address on :1024 / :8443 connect. Exit 1 = Chromium changed:
# revisit trunk.sh's "private address" warning (private_ip there).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
NM=${PW_NODE_MODULES:-$HOME/Work/tree-next/branch/node_modules}
[ -d "$NM/playwright" ] || { echo "no playwright in $NM (set PW_NODE_MODULES)"; exit 2; }
OUT=${ICE_RULE_OUT:-$(mktemp -d "${TMPDIR:-/tmp}/ice-port-rule.XXXXXX")}
CASES='[
 {"name":"private 10/8 :443","ip":"10.20.0.5","port":443},
 {"name":"private 192.168/16 :443","ip":"192.168.77.5","port":443},
 {"name":"CGNAT 100.64/10 :443","ip":"100.64.0.5","port":443},
 {"name":"link-local 169.254/16 :443","ip":"169.254.10.5","port":443},
 {"name":"ULA fd00::/8 :443","ip":"fd00::5","port":443},
 {"name":"TEST-NET-3 203.0.113/24 :443","ip":"203.0.113.5","port":443},
 {"name":"public 45.67.89.10 :443","ip":"45.67.89.10","port":443},
 {"name":"public v6 2a01:4f8::5 :443","ip":"2a01:4f8::5","port":443},
 {"name":"control: private 10/8 :8443","ip":"10.20.0.5","port":8443},
 {"name":"control: private 10/8 :1024","ip":"10.20.0.5","port":1024}
]'
if [ -z "${ICE_RULE_IN_NS:-}" ]; then
  ICE_RULE_IN_NS=1 ICE_RULE_OUT=$OUT unshare -rn bash "$0"; rc=$?
  echo "logs: $OUT"; exit $rc
fi
# ---- inside the namespace
ip link set lo up
ip link add d0 type dummy && ip addr add 172.30.0.2/24 dev d0 && ip link set d0 up && ip route add default dev d0
ip -6 addr add fd00:30::2/64 dev d0 2>/dev/null; ip -6 route add default dev d0 2>/dev/null
for a in 10.20.0.5 192.168.77.5 100.64.0.5 169.254.10.5 203.0.113.5 45.67.89.10; do ip addr add $a/32 dev lo; done
for a in fd00::5 2a01:4f8::5; do ip -6 addr add $a/128 dev lo nodad; done
LISTEN=$(python3 -c 'import json,sys; print(" ".join(("[%s]:%d" if ":" in c["ip"] else "%s:%d") % (c["ip"], c["port"]) for c in json.loads(sys.argv[1])))' "$CASES")
python3 "$HERE/stun-tcp.py" $LISTEN >"$OUT/stun.log" 2>&1 &
STUN=$!
for _ in $(seq 50); do [ "$(grep -c '"listen"' "$OUT/stun.log")" -ge 10 ] && break; sleep 0.1; done
DEBUG=pw:browser NODE_PATH=$NM node "$HERE/page.cjs" "$CASES" >"$OUT/page.log" 2>"$OUT/chromium.log"
kill "$STUN" 2>/dev/null
python3 - "$OUT" <<'PY'
import json, re, sys
out = sys.argv[1]
bad = 0
ev = [json.loads(l) for l in open(out + "/stun.log") if l.startswith("{")]
for l in open(out + "/page.log"):
    r = json.loads(l)
    if "chromium" in r:
        print("Chromium", r["chromium"]); continue
    at = ("[%s]:%d" if ":" in r["ip"] else "%s:%d") % (r["ip"], r["port"])
    conns = sum(1 for e in ev if e["ev"] == "conn" and e["at"] == at)
    binds = sum(1 for e in ev if e["ev"] == "bind" and e["at"] == at)
    refused_expected = bool(re.match(r"(private|CGNAT|link-local|ULA)", r["name"])) and r["port"] < 1024
    ok = (conns == 0 and r["ice"] == "new") if refused_expected else (conns >= 1 and r["ice"] in ("connected", "completed"))
    bad += 0 if ok else 1
    print("%s %-34s dialled %-3s STUN answered %-3s ice %-10s remote-candidate %s%s" % (
        "ok  " if ok else "FAIL", r["name"], conns, binds, r["ice"], ",".join(r["remote"]) or "-", ("  sdp error: " + r["err"]) if r["err"] else ""))
print("ice-port-rule: %d case(s) differ from the rule (expected: non-public :443 refused, everything else connects)" % bad)
sys.exit(1 if bad else 0)
PY
rc=$?
echo "-- Chromium's own words:"
grep -a 'Invalid candidate' "$OUT/chromium.log" | sed 's/^.*\[err\] //; s/^\[[^]]*:WARNING:/WARNING:/'
exit $rc
