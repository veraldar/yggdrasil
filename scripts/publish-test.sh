#!/usr/bin/env bash
# publish-test.sh — scripts/publish.sh refuses what it must, in --dry-run (no gh call): proof on real dists.
#
#   scripts/publish-test.sh REAL_DIST TEST_DIST
#     REAL_DIST  a dist signed by the REAL key, with the walk-result.json a real walk wrote in it (a published release
#                walked with `sim/onboarding-walk.sh --dist`, e.g. a hard-linked copy of v1.1.2 — red at #2–#5)
#     TEST_DIST  a test-signed candidate with its walk-result.json (e.g. 1.1.3-rc.1)
# Cases (each in its own hard-linked copy under $PUBLISH_TEST_DIR; one file is COPIED where it gets changed):
#   no-result      no walk-result.json                                   → refused: walk these files first
#   red-step       the real walk's result (red)                          → refused: names the red checks
#   hash-disk      a signed file changed after the walk                  → refused: does not match SHA256SUMS
#   hash-walked    the walk walked other files (a recorded sha differs)  → refused: the walk walked …
#   replay         a --hand-ice replay's result                          → refused: a replay run
#   test-signed    a test-signed candidate whose walk is (made) green    → refused: not the real key
#   control        the real dist with its result made green (synthetic)  → passes every check (exit 0, "Would run")
# Exit 0 when every case did what it must.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REAL=$(cd "$1" && pwd) TESTD=$(cd "$2" && pwd)
T=${PUBLISH_TEST_DIR:-$HOME/.cache/onboarding-walk/publish-test/cases}
rm -rf "$T" && mkdir -p "$T"
RV=$(sed -n "s/^YGG_RELEASE='\(.*\)'\$/\1/p" "$REAL/root.sh" | head -1)
TV=$(sed -n "s/^YGG_RELEASE='\(.*\)'\$/\1/p" "$TESTD/root.sh" | head -1)
[ -f "$REAL/walk-result.json" ] && [ -f "$TESTD/walk-result.json" ] || { echo "both dists need their walk-result.json"; exit 2; }
fails=0
mk() { # CASE SRC VERSION — a hard-linked copy at $T/CASE/VERSION
  mkdir -p "$T/$1/$3" && cp -l "$2"/* "$T/$1/$3/"
}
green() { # FILE — every check green (a SYNTHETIC result: only to show the refusal under test is the only one left)
  python3 -I - "$1" <<'PY'
import json, sys
p = sys.argv[1]; r = json.load(open(p))
for s in r["steps"]:
    s["status"] = "green"
    for c in s["checks"]:
        if c["status"] in ("red",):
            c["status"] = "green"; c["detail"] = "SYNTHETIC green (publish-test.sh): " + c["detail"]
r["verdict"] = "GREEN"; r["red_checks"] = []; r["trunk_args_default"] = True; r["synthetic"] = "publish-test.sh"
json.dump(r, open(p + ".new", "w"), indent=1)
PY
  mv -f "$1.new" "$1"   # replaces the hard link with a file of its own (the real result is untouched)
}
run() { # CASE VERSION WANT_RC PATTERN
  local out rc
  out=$(DIST=$T/$1 bash "$ROOT/scripts/publish.sh" "$2" --dry-run 2>&1); rc=$?
  printf '%s\n' "$out" >"$T/$1.log"
  if [ "$rc" = "$3" ] && printf '%s' "$out" | grep -qE "$4"; then
    printf '\033[32mPASS\033[0m %-12s exit %s · %s\n' "$1" "$rc" "$(printf '%s' "$out" | grep -E "$4" | head -1 | sed 's/\x1b\[[0-9;]*m//g' | sed 's/^ *//' | cut -c1-150)"
  else
    printf '\033[31mFAIL\033[0m %-12s exit %s (want %s, /%s/) — %s\n' "$1" "$rc" "$3" "$4" "$T/$1.log"; fails=$((fails + 1))
  fi
}
mk no-result "$REAL" "$RV" && rm -f "$T/no-result/$RV/walk-result.json"
run no-result "$RV" 1 'no .*walk-result.json — walk these files first'
mk red-step "$REAL" "$RV"
run red-step "$RV" 1 'check 4\.honest is red|check 9\.rerun is red|check 7\.chromium is red'
mk hash-disk "$REAL" "$RV" && green "$T/hash-disk/$RV/walk-result.json" &&
  rm -f "$T/hash-disk/$RV/sni-443.py" && { cat "$REAL/sni-443.py"; echo '# one line more'; } >"$T/hash-disk/$RV/sni-443.py"
run hash-disk "$RV" 1 'sni-443\.py on disk does not match SHA256SUMS'
mk hash-walked "$REAL" "$RV" && green "$T/hash-walked/$RV/walk-result.json" &&
  python3 -I -c 'import json,sys; p=sys.argv[1]; r=json.load(open(p)); r["dist_sha256"]["root.sh"]="0"*64; json.dump(r,open(p,"w"))' "$T/hash-walked/$RV/walk-result.json"
run hash-walked "$RV" 1 'root\.sh: the walk walked sha256 000000000000'
mk replay "$REAL" "$RV" && green "$T/replay/$RV/walk-result.json" &&
  python3 -I -c 'import json,sys; p=sys.argv[1]; r=json.load(open(p)); r["replay_hand_ice"]=True; json.dump(r,open(p,"w"))' "$T/replay/$RV/walk-result.json"
run replay "$RV" 1 'a replay run'
mk test-signed "$TESTD" "$TV" && green "$T/test-signed/$TV/walk-result.json"
run test-signed "$TV" 1 "does not verify with the repo's allowed_signers"
mk control "$REAL" "$RV" && green "$T/control/$RV/walk-result.json"
run control "$RV" 0 'DRY RUN: every check passed'
echo "logs: $T/*.log"
[ $fails = 0 ] && echo "PUBLISH REFUSALS: GREEN (7 cases)" || { echo "PUBLISH REFUSALS: RED ($fails)"; exit 1; }
