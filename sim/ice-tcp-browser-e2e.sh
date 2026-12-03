#!/bin/bash
# sim/ice-tcp-browser-e2e.sh — Firefox and Chromium (Playwright) open a bridge's pinned "tun" channel
# over relayed ICE-TCP only, the path behind a trunk (ljoolq 12-03: Firefox never did — the bridge
# answered with its loopback socket as XOR-MAPPED-ADDRESS). No docker, no network beyond this machine.
#   bash sim/ice-tcp-browser-e2e.sh [engines]        engines: firefox,chromium (default)
#   PW_NODE_MODULES=<dir with playwright>             default: branch/node_modules, else ~/Work/tree-next/branch/node_modules
# Needs: cargo (the trunk crate, --release), node, Playwright's firefox + chromium (npx playwright install …).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/.." && pwd)
ENGINES=${1:-firefox,chromium}
NM=${PW_NODE_MODULES:-$ROOT/branch/node_modules}
[ -d "$NM/playwright" ] || NM=$HOME/Work/tree-next/branch/node_modules
[ -d "$NM/playwright" ] || { echo "no playwright (set PW_NODE_MODULES)"; exit 2; }
STATE=$(mktemp -d "${TMPDIR:-/tmp}/ice-tcp-e2e.XXXXXX"); trap 'rm -rf "$STATE"' EXIT
cd "$ROOT/trunk"
# the bin target's test executable (named bifrost-net on v1.x, trunk on tree-next)
BIN=$(cargo test --release --bins --no-run --message-format=json 2>/dev/null \
  | python3 -c 'import json,sys
for l in sys.stdin:
    try: m=json.loads(l)
    except Exception: continue
    if m.get("reason")=="compiler-artifact" and m.get("executable") and m.get("profile",{}).get("test") and "bin" in m.get("target",{}).get("kind",[]): print(m["executable"])' | tail -1)
[ -x "$BIN" ] || { echo "the test binary did not build"; exit 2; }
BFN_RIG_OUT=$STATE/rig.json BFN_RIG_SECS=${BFN_RIG_SECS:-150} "$BIN" bridge::dtls_load::browser_rig --ignored --exact --nocapture >"$STATE/rig.log" 2>&1 &
RIG=$!
for _ in $(seq 100); do [ -s "$STATE/rig.json" ] && break; sleep 0.2; done
[ -s "$STATE/rig.json" ] || { echo "the rig did not start:"; cat "$STATE/rig.log"; kill "$RIG" 2>/dev/null; exit 2; }
NODE_PATH=$NM node "$HERE/ice-tcp-browser-e2e.cjs" "$STATE/rig.json" "$ENGINES"; RC=$?
kill "$RIG" 2>/dev/null; wait "$RIG" 2>/dev/null
grep -h "candidate hygiene\|/offer answered" "$STATE/rig.log" | sort | uniq -c | sed 's/^/  bridge: /'
exit $RC
