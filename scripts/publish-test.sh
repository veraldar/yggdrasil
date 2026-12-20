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
# The simulator's gate (sim-result.json + sim-suite.json, synthetic fixtures made from the dist's own SHA256SUMS):
#   sim-none       no sim-result.json                                    → refused: the simulator has not walked these files
#   sim-red        a journey check red, its break not a known gap        → refused: names the check
#   sim-hash       the simulator ran other bytes (a recorded sha differs) → refused
#   sim-dirty      a dirty simulator checkout                            → refused
#   sim-unknown    a simulator commit that is not on main                → refused
#   sim-drift      the walk code differs from the release tree's         → refused: re-vendor the walk into the simulator
#   sim-lacks      the walk has a check the simulator's journey lacks    → refused
#   sim-standalone a trunk with no front / not the walk's default line   → refused
#   suite-red      a scenario red, not `sim:NAME` in known-gaps          → refused: names the scenario
#   suite-gap      the same, with sim:NAME in a (test) known-gaps file    → passes (a known gap); skipped scenarios are not red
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
export PUBLISH_WALK_REF=HEAD
SHAS=$T/sim-main-shas; printf '%s\n' "$(printf 'a%.0s' $(seq 40))" >"$SHAS"; export PUBLISH_SIM_SHAS_FILE=$SHAS
simfix() { # CASE VERSION [MUTATION] — sim-result.json + sim-suite.json made from the case's own SHA256SUMS and walk-result.json (SYNTHETIC)
  python3 -I - "$T/$1/$2" "$ROOT" "$2" "${3:-}" <<'PY'
import hashlib, json, os, subprocess, sys
d, root, version, mut = sys.argv[1:5]
def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()
w = json.load(open(os.path.join(d, "walk-result.json")))
sums = {}
for ln in open(os.path.join(d, "SHA256SUMS")):
    if ln.strip():
        h, n = ln.split(None, 1); sums[n.strip().lstrip("*")] = h
dist = dict(sums); dist["SHA256SUMS"] = sha(os.path.join(d, "SHA256SUMS")); dist["SHA256SUMS.sig"] = sha(os.path.join(d, "SHA256SUMS.sig"))
J = ["sig", "S1", "S2", "S3", "S4", "S6", "S7", "S8", "S9", "S10", "S12", "S13"]
# the fixture's walk is a journey walk (a SYNTHETIC one: the real dists here were walked by the legacy nine steps)
w["steps"] = [{"id": i, "title": i, "status": "green", "gating": True, "checks": [{"id": i + ".c1", "status": "green", "breaks": [], "what": "x", "detail": "SYNTHETIC"}]} for i in J]
w["scope"] = "list"; w["mode"] = "done"
steps = [{"id": s["id"], "title": s["title"], "status": "green", "gating": True,
          "checks": [{"id": c["id"], "status": "green", "breaks": [], "what": c.get("what", ""), "detail": "SYNTHETIC"} for c in s["checks"]]}
         for s in w["steps"]]
ref = "HEAD"   # publish.sh gets PUBLISH_WALK_REF=HEAD in a dry run: the real dists here are old, their tags predate the walk code
ls = subprocess.run(["git", "-C", root, "ls-tree", "--name-only", ref, "sim/onboarding-walk/"], capture_output=True, text=True).stdout.split()
vend = {}
for x in ls:
    b = os.path.basename(x)
    if x.endswith((".cjs", ".wav")) or (x.endswith(".py") and not x.endswith("result.py")):
        vend[b] = hashlib.sha256(subprocess.run(["git", "-C", root, "show", "%s:%s" % (ref, x)], capture_output=True).stdout).hexdigest()
A = "a" * 40
r = {"kind": "sim-result", "synthetic": "publish-test.sh", "version": version, "dist": d, "dist_sha256": dist, "dist_sums_match": True,
     "sim_commit": A, "sim_dirty": False, "mode": "done", "scope": "list", "verdict": "GREEN", "seconds_total": 1.0, "vendored": vend,
     "scenarios": [{"name": "journey", "stopped_at_line": None}], "replay_hand_ice": False, "router_override": None,
     "sni_443": {"file": d + "/sni-443.py", "sha256": sums.get("sni-443.py", ""), "is_dist_copy": True, "in_use": True},
     "trunk_args": "--behind-proxy …", "trunk_args_default": True,
     "trunk_layout": "behind-proxy + sni-443 + Caddy: SYNTHETIC", "steps": steps}
su = {"kind": "sim-suite", "synthetic": "publish-test.sh", "version": version, "dist_sha256": dist, "sim_commit": A, "sim_dirty": False,
      "scenarios_available": ["alpha", "beta", "gamma"],
      "scenarios": [{"name": "alpha", "status": "green", "pass": 3, "fail": 0}, {"name": "beta", "status": "green", "pass": 5, "fail": 0},
                    {"name": "gamma", "status": "skipped", "pass": 0, "fail": 0, "needs": "grep -q --rename root.sh"}]}
if mut == "red": r["steps"][4]["checks"][0].update(status="red", breaks=["99"], detail="SYNTHETIC red")
if mut == "hash": r["dist_sha256"]["root.sh"] = "0" * 64
if mut == "dirty": r["sim_dirty"] = True
if mut == "unknown": r["sim_commit"] = su["sim_commit"] = "b" * 40
if mut == "drift": r["vendored"]["phone.cjs"] = "0" * 64
if mut == "lacks": w["steps"][1]["checks"].append({"id": "S1.new-check", "status": "green", "breaks": [], "what": "x", "detail": ""})
json.dump(w, open(os.path.join(d, "walk-result.json.new"), "w")); os.replace(os.path.join(d, "walk-result.json.new"), os.path.join(d, "walk-result.json"))
if mut == "standalone": r["sni_443"]["in_use"] = False; r["trunk_args_default"] = False; r["trunk_layout"] = "trunk.sh --self-signed: stand-alone trunk on :443, no sni-443 and no Caddy"
if mut in ("suite-red", "suite-gap"): su["scenarios"][1].update(status="red", fail=1)
if mut != "none":
    json.dump(r, open(os.path.join(d, "sim-result.json"), "w"), indent=1)
json.dump(su, open(os.path.join(d, "sim-suite.json"), "w"), indent=1)
PY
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
mk test-signed "$TESTD" "$TV" && green "$T/test-signed/$TV/walk-result.json" && simfix test-signed "$TV"
run test-signed "$TV" 1 "does not verify with the repo's allowed_signers"
mk control "$REAL" "$RV" && green "$T/control/$RV/walk-result.json" && simfix control "$RV"
run control "$RV" 0 'DRY RUN: every check passed'
# --- the simulator's gate: each case = the green control with ONE thing wrong
simcase() { # CASE MUTATION WANT_RC PATTERN
  mk "$1" "$REAL" "$RV" && green "$T/$1/$RV/walk-result.json" && simfix "$1" "$RV" "$2"
  run "$1" "$RV" "$3" "$4"
}
simcase sim-none none 1 'no .*sim-result.json — the simulator has not walked these files'
simcase sim-red red 1 'simulator step S[0-9]+ check [A-Za-z0-9.-]+ is red \(#99\)'
simcase sim-hash hash 1 'root\.sh: sim-result has sha256 000000000000'
simcase sim-dirty dirty 1 'dirty simulator checkout'
simcase sim-unknown unknown 1 'simulator commit b{12} is not on .*main'
simcase sim-drift drift 1 're-vendor the walk into the simulator'
simcase sim-lacks lacks 1 "checks the simulator's journey lacks: \['S1.new-check'\]"
simcase sim-standalone standalone 1 'ran no sni-443 front'
simcase suite-red suite-red 1 'scenario beta is red \(5 pass, 1 fail\) and is not in known-gaps.txt as sim:beta'
printf '# test only\nsim:beta\tthe owner listed it\n' >"$T/gaps-with-beta.txt"
PUBLISH_KNOWN_GAPS=$T/gaps-with-beta.txt simcase suite-gap suite-gap 0 'known gap +beta +sim:beta'
echo "logs: $T/*.log"
[ $fails = 0 ] && echo "PUBLISH REFUSALS: GREEN (17 cases)" || { echo "PUBLISH REFUSALS: RED ($fails)"; exit 1; }
