#!/usr/bin/env bash
# conv-ab-e2e.sh — the A/B switch "classic | new" for hands-free (brief5b, spec voice-duplex-conversation-spec.md rev 1).
# "new" = S3 early start + T4 duck, nothing else; the turn-taking fixes (F1 F4 O3 S2 J1) hold in both.
#   1  duplex-e2e.sh                      DX-1..9 + D1..9 + test_fixes + test_conv with the phone's chip at classic   → GREEN
#   2  conv-ab.spec.ts   CV_MODE=new      the chip + the phone's half of the duck                                      → GREEN
#   3  conv-ab.spec.ts   CV_MODE=classic  the duck arm against a classic phone (CV-3) must go RED                      → 1 red
#   4  test_conv.py      CONV=classic     the agent's arms against a classic room: the NEW arms go RED, CL arms stay green
#   5  slice 2 (W3 / O4 / T2, ON HOLD — not wired, not behind "new"): the code still works when switched on
#      (DUPLEX_SLICE2=1 + oz-slice2=1) and is OFF by default (test_slice2.py OFF arms, conv-hold.spec.ts HD-0)
# A condition's arm that cannot go red in classic proves nothing. The verdict is the last line: "== A/B: GREEN|RED".
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
PY=${SV_VOICE_PY:-$HOME/.local/share/yggdrasil/hub/state/voice-venv/bin/python}
OUT=$HOME/.cache/root-sim/conv-ab-e2e
mkdir -p "$OUT"
rc=0
echo "== 1/4 classic stays today (DX-1..9, D1..9, test_fixes, test_conv) $(date +%T)"
"$HERE/duplex-e2e.sh" "${1:-$ROOT/branch}" > "$OUT/1.log" 2>&1 || { rc=1; tail -20 "$OUT/1.log"; }
grep -E "passed|failed|== DUPLEX|^GREEN|^RED|^CONV" "$OUT/1.log"
echo "== 2/4 the new conversation, new phone $(date +%T)"
CV_MODE=new DX_SKIP_AGENT=1 DX_SPEC='conv-ab\.spec\.ts$' "$HERE/duplex-e2e.sh" "${1:-$ROOT/branch}" > "$OUT/2.log" 2>&1 || { rc=1; tail -20 "$OUT/2.log"; }
grep -E "✓|✘|passed|failed|== DUPLEX" "$OUT/2.log"
echo "== 3/4 the duck arm, classic phone: CV-3 must be RED $(date +%T)"
CV_MODE=classic DX_SKIP_AGENT=1 DX_SPEC='conv-ab\.spec\.ts$' DX_GREP='CV-3:' "$HERE/duplex-e2e.sh" "${1:-$ROOT/branch}" > "$OUT/3.log" 2>&1
grep -E "✓|✘|passed|failed" "$OUT/3.log"
red=$(grep -cE "^\s+✘ " "$OUT/3.log")
[ "$red" = 1 ] && echo "ok   the duck arm is RED on a classic phone" || { echo "FAIL the duck arm did not go red in classic ($red of 1)"; rc=1; }
echo "== 4/4 the agent's arms, classic room $(date +%T)"
(cd "$ROOT/branch/voice" && CONV=new PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_conv.py 2>&1 | grep -E "^(FAIL|CONV)") || rc=1
(cd "$ROOT/branch/voice" && CONV=classic PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_conv.py > "$OUT/4.log" 2>&1)
nred=$(grep -c "^FAIL" "$OUT/4.log"); ncl=$(grep -c "^FAIL CL" "$OUT/4.log")
echo "classic room: $nred new-rule arms red, $ncl classic arms red"
[ "$nred" -ge 8 ] && [ "$ncl" = 0 ] && echo "ok   the new arms go red in classic, the classic arms stay green" || { echo "FAIL classic arms"; rc=1; }
echo "== 5/5 slice 2 (on hold): OFF by default, works when switched on $(date +%T)"
(cd "$ROOT/branch/voice" && PYTHONDONTWRITEBYTECODE=1 timeout 120 "$PY" test_slice2.py 2>&1 | grep -E "^(FAIL|GREEN|RED)") || rc=1
DX_SKIP_AGENT=1 DX_SPEC='conv-hold\.spec\.ts$' "$HERE/duplex-e2e.sh" "${1:-$ROOT/branch}" > "$OUT/5.log" 2>&1 || { rc=1; tail -20 "$OUT/5.log"; }
grep -E "✓|✘|passed|failed" "$OUT/5.log"
[ $rc = 0 ] && echo "== A/B: GREEN $(date +%T)" || echo "== A/B: RED $(date +%T)"
exit $rc
