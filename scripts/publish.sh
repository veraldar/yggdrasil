#!/usr/bin/env bash
# publish.sh — the ONLY way a v1.x release reaches GitHub: dist/VERSION must have walked the owner's onboarding
# green (sim/onboarding-walk.sh) on these very files.
#
#   scripts/publish.sh 1.1.3              every check, then: a DRAFT with every signed asset → downloaded back and
#                                         checked (sha256sum -c + the signature + the same files) → published, Latest →
#                                         github.com/<repo>/releases/latest must redirect to v1.1.3
#   scripts/publish.sh 1.1.3 --dry-run    every check, no gh call (nothing leaves this machine but `git ls-remote`)
#
# Refused (exit 1, nothing published) unless:
#   0. (transition: BOTH gates, the docker walk and the simulator) dist/VERSION/sim-result.json + sim-suite.json exist, made
#      by `scripts/sim-gate.sh dist/VERSION` in the simulator's checkout (veraldar/yggdrasil-simulator, at a commit that is
#      on its origin/main): journey rev 6 in the walk's trunk world (the dist's own sni-443, Caddy + test CA, trunk.sh
#      --behind-proxy with the default line), no replay or router knob, green but for the owner's known gaps, the
#      same sha256s as SHA256SUMS, a clean simulator at a commit GitHub has on main, the vendored walk code equal to this
#      repo's sim/onboarding-walk/ at the release commit ("re-vendor the walk into the simulator" if not), every check of
#      the walk's own result present in the simulator's, and the whole scenario suite on the same files: a red scenario
#      passes only as `sim:NAME` in known-gaps.txt, a scenario skipped for a missing feature (`# needs:`) is not red.
#   1. dist/VERSION/walk-result.json exists: written by `sim/onboarding-walk.sh --dist dist/VERSION`, a complete run
#      (all nine steps, no replay knob, the dist's own sni-443.py, the walk's default installer line)
#   2. every gating step in it is green; a red check passes only when every break it names is in
#      sim/onboarding-walk/known-gaps.txt — the owner's file, read from this repo now, not the result's copy
#   3. the sha256s the walk recorded are exactly dist/VERSION/SHA256SUMS (and SHA256SUMS + .sig themselves), the files
#      on disk still match, and nothing else is in the folder
#   4. SHA256SUMS.sig verifies with the repo's REAL allowed_signers and the installers are stamped YGG_RELEASE='VERSION',
#      YGG_RELEASE_TEST='' — a test-signed dist can never be published
#   5. the tag vVERSION is here and on origin at the same commit (release.sh makes it: git push origin vVERSION)
#   6. (not in --dry-run) GitHub has no release vVERSION yet
#
# Env: DIST (default <repo>/dist) · GH_REPO (default: origin's owner/repo) · PUBLISH_TMP (default ~/.cache/yggdrasil-publish)
#      SIM_REPO (default veraldar/yggdrasil-simulator) · PUBLISH_SIM_SHAS_FILE (publish-test.sh only, --dry-run only: the
#      simulator commits "on main", one sha per line, instead of asking GitHub). --dry-run reads GitHub (gh api, GET only)
#      for the simulator's commit and scenario list; nothing is created or changed there.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
say()    { printf '\033[1m==>\033[0m %s\n' "$*"; }
ok()     { printf '    \033[32mok\033[0m  %s\n' "$*"; }
refuse() { printf '\033[1;31mxx\033[0m  publish %s REFUSED: %s\n' "${VERSION:-?}" "$*" >&2; printf '    nothing was published.\n' >&2; exit 1; }

VERSION='' DRY=0
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option $1 (see --help)" >&2; exit 64 ;;
    *) VERSION=${1#v} ;;
  esac
  shift
done
[ -n "$VERSION" ] || { echo "usage: scripts/publish.sh VERSION [--dry-run]" >&2; exit 64; }
case $VERSION in *[!0-9A-Za-z.+-]*) echo "VERSION: digits, letters, . + -" >&2; exit 64 ;; esac
D=${DIST:-$ROOT/dist}/$VERSION
TAG=v$VERSION
GAPS=$ROOT/sim/onboarding-walk/known-gaps.txt
# publish-test.sh only: another known-gaps file, and only in a dry run — a real publish reads the owner's file in this repo, nothing else
[ "$DRY" = 1 ] && [ -n "${PUBLISH_KNOWN_GAPS:-}" ] && { GAPS=$PUBLISH_KNOWN_GAPS; printf '    (dry run: known gaps from %s)\n' "$GAPS"; }
REPO=${GH_REPO:-$(git -C "$ROOT" remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')}
say "publish $TAG from $D$( [ $DRY = 1 ] && echo '  (DRY RUN: no gh call)') → github.com/$REPO"

# ---------------------------------------------------------------------------------------------- 1–3 the walk
[ -d "$D" ] || refuse "no $D (scripts/release.sh $VERSION makes it)"
[ -f "$D/SHA256SUMS" ] && [ -f "$D/SHA256SUMS.sig" ] || refuse "$D has no SHA256SUMS + SHA256SUMS.sig"
[ -f "$D/walk-result.json" ] || refuse "no $D/walk-result.json — walk these files first: sim/onboarding-walk.sh --dist $D"
python3 -I - "$D" "$VERSION" "$GAPS" "$DRY" <<'PYEOF' || refuse "the onboarding walk does not clear $TAG (above)"
import hashlib, json, os, sys
d, version, gaps_file, dry = sys.argv[1:5]
bad = []
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()
gaps = set()
for ln in open(gaps_file):
    ln = ln.strip()
    if ln and not ln.startswith("#"):
        gaps.add(ln.split("\t", 1)[0].strip())
try:
    r = json.load(open(os.path.join(d, "walk-result.json")))
except ValueError as e:
    print("    walk-result.json does not read: %s" % e); sys.exit(1)
# 1. a complete gating run of this version (a SYNTHETIC result is a publish-test.sh fixture: dry runs only)
if r.get("synthetic"):
    if dry == "1":
        print("    SYNTHETIC result (%s fixture): checked as if real — a real publish refuses it" % r["synthetic"])
    else:
        bad.append("a SYNTHETIC result (%s fixture), not a walk" % r["synthetic"])
if r.get("version") != version:
    bad.append("the walk walked %r, not %s" % (r.get("version"), version))
# the gate is the rev 6 journey (sim/onboarding-walk/journey.sh, the default walk since v1.1.7); the legacy nine
# steps still count for a dist walked before it
JOURNEY = ["sig", "S1", "S2", "S3", "S4", "S6", "S7", "S8", "S9", "S10", "S12", "S13"]
LEGACY = ["sig"] + [str(i) for i in range(1, 10)]
ids = [s.get("id") for s in r.get("steps", [])]
need_steps = JOURNEY if "S1" in ids else LEGACY
if r.get("mode") != "done" or r.get("scope") != ("list" if need_steps is JOURNEY else "upto"):
    bad.append("not a complete run (mode %r, scope %r)" % (r.get("mode"), r.get("scope")))
if r.get("replay_hand_ice"):
    bad.append("a replay run (--hand-ice): the trunk was edited by hand after its installer")
if not (r.get("sni_443") or {}).get("is_dist_copy"):
    bad.append("the server's :443 router was not the dist's sni-443.py")
if r.get("trunk_args_default") is not True:
    bad.append("the trunk was not installed with the walk's default line (or the result predates that field: walk again)")
steps = {s["id"]: s for s in r.get("steps", [])}
for need in need_steps:
    if need not in steps:
        bad.append("step %s is missing from the result" % need)
# 2. every gating check green; a red only for the owner's known gaps
for s in r.get("steps", []):
    if not s.get("gating", True):
        continue
    for c in s.get("checks", []):
        st, br = c.get("status"), [str(b) for b in (c.get("breaks") or [])]
        if st in ("green", "observed"):
            continue
        if st in ("red", "known-gap") and br and set(br) <= gaps:
            print("    known gap  %-16s #%s (in %s)" % (c["id"], ",#".join(br), os.path.basename(gaps_file)))
            continue
        bad.append("step %s check %s is %s%s: %s" % (s["id"], c["id"], st, (" (#" + ",#".join(br) + ")") if br else "",
                                                      (c.get("detail") or "")[:160]))
# 3. the very files the walk walked
sums = {}
for ln in open(os.path.join(d, "SHA256SUMS")):
    if ln.strip():
        h, n = ln.split(None, 1)
        sums[n.strip().lstrip("*")] = h
walked = dict(r.get("dist_sha256") or {})
want_names = set(sums) | {"SHA256SUMS", "SHA256SUMS.sig"}
if set(walked) != want_names:
    bad.append("the walk saw other files than SHA256SUMS lists: extra %s, missing %s"
               % (sorted(set(walked) - want_names), sorted(want_names - set(walked))))
for n, h in sums.items():
    if walked.get(n) != h:
        bad.append("%s: the walk walked sha256 %s, SHA256SUMS says %s" % (n, (walked.get(n) or "-")[:12], h[:12]))
for n in ("SHA256SUMS", "SHA256SUMS.sig"):
    if walked.get(n) != sha(os.path.join(d, n)):
        bad.append("%s on disk is not the one the walk walked" % n)
for n, h in sums.items():
    p = os.path.join(d, n)
    if not os.path.isfile(p):
        bad.append("%s is listed but missing" % n)
    elif sha(p) != h:
        bad.append("%s on disk does not match SHA256SUMS (changed after signing or after the walk)" % n)
extra = sorted(set(os.listdir(d)) - want_names - {"walk-result.json", "sim-result.json", "sim-suite.json"})
if extra:
    bad.append("files in %s that SHA256SUMS does not list: %s" % (d, extra))
if bad:
    for b in bad:
        print("    \033[31mno\033[0m  " + b)
    sys.exit(1)
print("    \033[32mok\033[0m  walk %s · %s s · %d files walked = SHA256SUMS · walk code %s"
      % (r.get("verdict"), r.get("seconds_total"), len(sums), (r.get("walk_commit") or "?")[:10]))
PYEOF
ok "the onboarding walk clears these exact files"

# ---------------------------------------------------------------------------------------------- 3b the simulator
# the sources compared are the release's own (its tag, made by release.sh), not whatever HEAD is checked out here now
GREF=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" 2>/dev/null) || GREF=HEAD
SIMREPO=${SIM_REPO:-veraldar/yggdrasil-simulator}
# the commit whose sim/onboarding-walk/ the simulator's copy is compared with: the release's own (publish-test.sh, dry run only: HEAD)
WREF=$GREF; [ "$DRY" = 1 ] && [ -n "${PUBLISH_WALK_REF:-}" ] && WREF=$PUBLISH_WALK_REF
[ -f "$D/sim-result.json" ] || refuse "no $D/sim-result.json — the simulator has not walked these files: in the simulator's checkout, scripts/sim-gate.sh $D"
[ -f "$D/sim-suite.json" ] || refuse "no $D/sim-suite.json — the simulator's suite has not run on these files: scripts/sim-gate.sh $D"
python3 -I - "$D" "$VERSION" "$GAPS" "$DRY" "$ROOT" "$WREF" "$SIMREPO" <<'PYEOF' || refuse "the simulator does not clear $TAG (above)"
import hashlib, json, os, re, subprocess, sys
d, version, gaps_file, dry, root, gref, simrepo = sys.argv[1:8]
bad = []
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()
gaps = set()
for ln in open(gaps_file):
    ln = ln.strip()
    if ln and not ln.startswith("#"):
        gaps.add(ln.split("\t", 1)[0].strip())
def load(name):
    try:
        return json.load(open(os.path.join(d, name)))
    except ValueError as e:
        print("    %s does not read: %s" % (name, e)); sys.exit(1)
r, su, w = load("sim-result.json"), load("sim-suite.json"), load("walk-result.json")
if r.get("kind") != "sim-result":
    bad.append("sim-result.json is not a simulator result (kind %r)" % r.get("kind"))
if su.get("kind") != "sim-suite":
    bad.append("sim-suite.json is not a simulator suite (kind %r)" % su.get("kind"))
for nm, x in (("sim-result", r), ("sim-suite", su)):
    if x.get("synthetic"):
        if dry == "1":
            print("    SYNTHETIC %s (%s fixture): checked as if real — a real publish refuses it" % (nm, x["synthetic"]))
        else:
            bad.append("a SYNTHETIC %s (%s fixture), not a simulator run" % (nm, x["synthetic"]))
    if x.get("version") != version:
        bad.append("%s is for %r, not %s" % (nm, x.get("version"), version))
# the journey, complete, in the walk's world
JOURNEY = ["sig", "S1", "S2", "S3", "S4", "S6", "S7", "S8", "S9", "S10", "S12", "S13"]
steps = {s["id"]: s for s in r.get("steps", [])}
if r.get("mode") != "done" or r.get("scope") != "list":
    bad.append("sim-result.json is not a complete run (mode %r, scope %r)" % (r.get("mode"), r.get("scope")))
for need in JOURNEY:
    if need not in steps:
        bad.append("step %s is missing from sim-result.json" % need)
if r.get("replay_hand_ice"):
    bad.append("sim-result.json is a replay run (--hand-ice)")
if r.get("router_override"):
    bad.append("sim-result.json ran another router than the dist's sni-443.py (router_override)")
sni = r.get("sni_443") or {}
if not sni.get("is_dist_copy"):
    bad.append("the simulator's server :443 router was not the dist's sni-443.py")
if not sni.get("in_use"):
    bad.append("the simulator ran no sni-443 front (a stand-alone trunk): the gate is the walk's world, scenarios/journey.sim")
if r.get("trunk_args_default") is not True:
    bad.append("the trunk was not installed with the walk's default line (--behind-proxy …) in the simulator")
if not str(r.get("trunk_layout", "")).startswith("behind-proxy + sni-443 + Caddy"):
    bad.append("sim-result.json's trunk_layout is %r, not the walk's world (behind-proxy + sni-443 + Caddy)" % str(r.get("trunk_layout", ""))[:60])
sc = r.get("scenarios") or []
if [x.get("name") for x in sc] != ["journey"] or sc[0].get("stopped_at_line") is not None:
    bad.append("sim-result.json is not one complete run of scenarios/journey.sim (scenarios %s)" % [x.get("name") for x in sc])
# every gating check green; a red only for the owner's known gaps (a break number)
for s in r.get("steps", []):
    if not s.get("gating", True):
        continue
    for c in s.get("checks", []):
        st, br = c.get("status"), [str(b) for b in (c.get("breaks") or [])]
        if st in ("green", "observed"):
            continue
        if st in ("red", "known-gap") and br and set(br) <= gaps:
            print("    known gap  %-16s #%s (in %s)" % (c["id"], ",#".join(br), os.path.basename(gaps_file)))
            continue
        bad.append("simulator step %s check %s is %s%s: %s" % (s["id"], c["id"], st, (" (#" + ",#".join(br) + ")") if br else "", (c.get("detail") or "")[:160]))
# the docker walk's checks all exist in the simulator's journey (a check the walk gained is a check the simulator must gain)
sim_ids = {c["id"] for s in r.get("steps", []) for c in s.get("checks", [])}
walk_ids = [c["id"] for s in w.get("steps", []) if s.get("gating", True) for c in s.get("checks", [])]
lack = sorted(set(walk_ids) - sim_ids)
if lack:
    bad.append("the walk has checks the simulator's journey lacks: %s — extend the simulator (re-vendor the walk into the simulator)" % lack)
# the very files
sums = {}
for ln in open(os.path.join(d, "SHA256SUMS")):
    if ln.strip():
        h, n = ln.split(None, 1)
        sums[n.strip().lstrip("*")] = h
want_names = set(sums) | {"SHA256SUMS", "SHA256SUMS.sig"}
for nm, x in (("sim-result", r), ("sim-suite", su)):
    seen = dict(x.get("dist_sha256") or {})
    if set(seen) != want_names:
        bad.append("%s saw other files than SHA256SUMS lists: extra %s, missing %s" % (nm, sorted(set(seen) - want_names), sorted(want_names - set(seen))))
    for n, h in sums.items():
        if seen.get(n) != h:
            bad.append("%s: %s has sha256 %s, SHA256SUMS says %s" % (n, nm, (seen.get(n) or "-")[:12], h[:12]))
    for n in ("SHA256SUMS", "SHA256SUMS.sig"):
        if seen.get(n) != sha(os.path.join(d, n)):
            bad.append("%s on disk is not the one %s ran on" % (n, nm))
if r.get("dist_sums_match") is not True:
    bad.append("sim-result.json says the dist's files did not match SHA256SUMS while it ran")
# the simulator: clean, and a commit GitHub has on its main
for nm, x in (("sim-result", r), ("sim-suite", su)):
    if x.get("sim_dirty") is not False:
        bad.append("%s was made by a dirty simulator checkout (sim_dirty %r)" % (nm, x.get("sim_dirty")))
if su.get("sim_commit") != r.get("sim_commit"):
    bad.append("sim-suite.json and sim-result.json were made by different simulator commits")
sc_sha = str(r.get("sim_commit") or "")
if not re.fullmatch(r"[0-9a-f]{40}", sc_sha):
    bad.append("sim-result.json has no simulator commit")
else:
    shas_file = os.environ.get("PUBLISH_SIM_SHAS_FILE")
    if shas_file and dry == "1":
        on_main = sc_sha in {l.strip() for l in open(shas_file)}
        why = "not in %s" % shas_file
    else:
        p = subprocess.run(["gh", "api", "repos/%s/compare/main...%s" % (simrepo, sc_sha), "-q", ".status"], capture_output=True, text=True)
        on_main = p.returncode == 0 and p.stdout.strip() in ("identical", "behind")
        why = (p.stdout.strip() or p.stderr.strip() or "gh failed")[:120]
    if not on_main:
        bad.append("the simulator commit %s is not on %s's main (%s): merge it there first" % (sc_sha[:12], simrepo, why))
# the walk's own hands: the simulator's copies equal this repo's at the release commit
def tree_files():
    o = subprocess.run(["git", "-C", root, "ls-tree", "--name-only", gref, "sim/onboarding-walk/"], capture_output=True, text=True)
    return [os.path.basename(x) for x in o.stdout.split() if x.endswith((".cjs", ".wav")) or (x.endswith(".py") and not x.endswith("result.py"))]
vend = dict(r.get("vendored") or {})
tf = tree_files()
if not tf:
    bad.append("cannot read the walk's code, sim/onboarding-walk/, at %s here: nothing to compare the simulator's copy with" % gref[:12])
for f in tf:
    o = subprocess.run(["git", "-C", root, "show", "%s:sim/onboarding-walk/%s" % (gref, f)], capture_output=True)
    h = hashlib.sha256(o.stdout).hexdigest()
    if vend.get(f) != h:
        bad.append("the walk code %s at %s is not the simulator's copy (%s vs %s): re-vendor the walk into the simulator" % (f, gref[:10], h[:12], (vend.get(f) or "missing")[:12]))
for f in vend:
    if f not in tf:
        bad.append("the simulator vendors %s, which sim/onboarding-walk/ no longer has: re-vendor the walk into the simulator" % f)
# the suite: every scenario on the same files
avail = list(su.get("scenarios_available") or [])
got = {x.get("name"): x for x in su.get("scenarios", [])}
if not avail:
    bad.append("sim-suite.json lists no scenarios")
if not dry == "1" or not os.environ.get("PUBLISH_SIM_SHAS_FILE"):
    p = subprocess.run(["gh", "api", "repos/%s/contents/scenarios?ref=%s" % (simrepo, sc_sha), "-q", ".[].name"], capture_output=True, text=True)
    if p.returncode == 0:
        theirs = {n[:-4] for n in p.stdout.split() if n.endswith(".sim")} - {"journey"}
        if theirs != set(avail):
            bad.append("sim-suite.json covers %s, the simulator at %s has %s" % (sorted(avail), sc_sha[:10], sorted(theirs)))
    else:
        bad.append("cannot list the simulator's scenarios at %s: %s" % (sc_sha[:10], (p.stderr.strip() or "gh failed")[:100]))
n_green = n_skip = 0
for n in avail:
    x = got.get(n)
    if x is None:
        bad.append("scenario %s did not run (sim-suite.json has no entry)" % n)
    elif x.get("status") == "green":
        n_green += 1
    elif x.get("status") == "skipped":
        n_skip += 1
    elif ("sim:" + n) in gaps:
        print("    known gap  %-16s sim:%s (in %s)" % (n, n, os.path.basename(gaps_file)))
    else:
        bad.append("scenario %s is %s (%s pass, %s fail) and is not in %s as sim:%s" % (n, x.get("status"), x.get("pass"), x.get("fail"), os.path.basename(gaps_file), n))
if bad:
    for b in bad:
        print("    \033[31mno\033[0m  " + b)
    sys.exit(1)
print("    \033[32mok\033[0m  simulator %s · journey %s s · %d files = SHA256SUMS · sim %s · suite %d green, %d skipped, %d known gap"
      % (r.get("verdict"), r.get("seconds_total"), len(sums), sc_sha[:10], n_green, n_skip, len(avail) - n_green - n_skip))
PYEOF
ok "the simulator clears these exact files: journey rev 6 in the walk's world + the suite"

# ---------------------------------------------------------------------------------------------- 4 the real key
ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$D/SHA256SUMS.sig" \
  <"$D/SHA256SUMS" >/dev/null 2>&1 || refuse "SHA256SUMS.sig does not verify with the repo's allowed_signers (the real release key) — a test-signed dist is never published"
for f in root.sh trunk.sh; do
  [ -f "$D/$f" ] || refuse "no $f in $D"
  grep -qx "YGG_RELEASE='$VERSION'" "$D/$f" || refuse "$f is not stamped YGG_RELEASE='$VERSION'"
  grep -qx "YGG_RELEASE_TEST=''" "$D/$f" || refuse "$f is stamped as a TEST release (YGG_RELEASE_TEST)"
done
ok "SHA256SUMS.sig verifies with the real release key; root.sh + trunk.sh stamped $VERSION, not test"

# ---------------------------------------------------------------------------------------------- 4b the trunk binary
# v1.1.9 shipped v1.1.8's trunk binary: refuse bytes identical to the previous release's while the trunk changed
YGG_GATE_REF=$GREF "$ROOT/scripts/release-gate.sh" binaries "$VERSION" "$D" || refuse "the trunk binary gate does not clear $TAG (above)"
ok "trunk binaries differ from the previous release's"

# ---------------------------------------------------------------------------------------------- 5 the tag
HERE_C=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" 2>/dev/null) || refuse "no tag $TAG here (scripts/release.sh $VERSION makes it)"
REMOTE=$(git -C "$ROOT" ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null) || refuse "cannot read origin's tags (network?)"
THERE_C=$(printf '%s\n' "$REMOTE" | awk -v t="refs/tags/$TAG^{}" '$2 == t {print $1}')
[ -n "$THERE_C" ] || THERE_C=$(printf '%s\n' "$REMOTE" | awk -v t="refs/tags/$TAG" '$2 == t {print $1}')
[ -n "$THERE_C" ] || refuse "origin has no tag $TAG — push it first: git push origin $TAG"
[ "$THERE_C" = "$HERE_C" ] || refuse "tag $TAG is at ${HERE_C:0:12} here but at ${THERE_C:0:12} on origin"
ok "tag $TAG at ${HERE_C:0:12}, here and on origin"

ASSETS=("$D/SHA256SUMS" "$D/SHA256SUMS.sig")
while read -r _ n; do ASSETS+=("$D/${n#\*}"); done <"$D/SHA256SUMS"
if [ $DRY = 1 ]; then
  say "DRY RUN: every check passed. Would run, in order:"
  printf '    gh release create %s -R %s --draft --verify-tag --title %s --notes-file <notes> %s\n' "$TAG" "$REPO" "$TAG" "$(printf '%s ' "${ASSETS[@]##*/}")"
  printf '    gh release download %s -R %s -D <clean dir>   → sha256sum -c SHA256SUMS + the signature + the same %d files\n' "$TAG" "$REPO" "${#ASSETS[@]}"
  printf '    gh release edit %s -R %s --draft=false --latest\n' "$TAG" "$REPO"
  printf '    https://github.com/%s/releases/latest → …/releases/tag/%s\n' "$REPO" "$TAG"
  exit 0
fi

# ---------------------------------------------------------------------------------------------- 6 publish
command -v gh >/dev/null || refuse "gh is needed"
if gh release view "$TAG" -R "$REPO" >/dev/null 2>&1; then refuse "GitHub already has a release $TAG (a published release is never replaced)"; fi
TMPB=${PUBLISH_TMP:-$HOME/.cache/yggdrasil-publish}
mkdir -p "$TMPB"; WORK=$(mktemp -d "$TMPB/$TAG.XXXXXX")
python3 -I - "$D/walk-result.json" "$TAG" >"$WORK/notes.md" <<'PYEOF'
import json, sys
r = json.load(open(sys.argv[1]))
gaps = ", ".join("#" + b for b in sorted({b for s in r["steps"] for c in s["checks"] if c["status"] in ("red", "known-gap")
                                           for b in c.get("breaks") or []})) or "none"
print("%s — signed release (SHA256SUMS.sig, the yggdrasil release key).\n" % sys.argv[2])
print("Onboarding walk on these files: %s, %s s, Chromium (Pixel 7) + Firefox (phone size); owner's known gaps: %s."
      % (r["verdict"] if r["verdict"] == "GREEN" else "green but for the owner's known gaps", r.get("seconds_total"), gaps))
print("\nCheck a download: `ssh-keygen -Y verify -f allowed_signers -I release@yggdrasil -n yggdrasil-release -s SHA256SUMS.sig < SHA256SUMS && sha256sum -c SHA256SUMS`")
PYEOF
say "1/4 draft $TAG with ${#ASSETS[@]} assets"
gh release create "$TAG" -R "$REPO" --draft --verify-tag --title "$TAG" --notes-file "$WORK/notes.md" "${ASSETS[@]}" >/dev/null ||
  refuse "gh release create failed (if a draft was left: gh release delete $TAG -R $REPO --yes)"
say "2/4 download the draft back and check it"
mkdir -p "$WORK/back"
LEFT="the draft $TAG is left unpublished — look at it, then: gh release delete $TAG -R $REPO --yes"
gh release download "$TAG" -R "$REPO" -D "$WORK/back" >/dev/null 2>&1 || refuse "the draft's assets did not download — $LEFT"
[ "$(cd "$WORK/back" && ls | LC_ALL=C sort)" = "$(printf '%s\n' "${ASSETS[@]##*/}" | LC_ALL=C sort)" ] ||
  refuse "the draft holds other files than were uploaded — $LEFT"
(cd "$WORK/back" && sha256sum -c --quiet SHA256SUMS) || refuse "the downloaded assets do not match SHA256SUMS — $LEFT"
cmp -s "$WORK/back/SHA256SUMS" "$D/SHA256SUMS" || refuse "the draft's SHA256SUMS is not ours — $LEFT"
ssh-keygen -Y verify -f "$ROOT/allowed_signers" -I release@yggdrasil -n yggdrasil-release -s "$WORK/back/SHA256SUMS.sig" \
  <"$WORK/back/SHA256SUMS" >/dev/null 2>&1 || refuse "the downloaded signature does not verify — $LEFT"
ok "downloaded back: ${#ASSETS[@]} files, sha256sum -c, signature: all good"
say "3/4 publish $TAG as Latest"
gh release edit "$TAG" -R "$REPO" --draft=false --latest >/dev/null || refuse "gh release edit failed — $LEFT"
say "4/4 releases/latest → $TAG"
loc=''
for _ in $(seq 20); do
  loc=$(curl -s -o /dev/null -m 10 -w '%{redirect_url}' "https://github.com/$REPO/releases/latest" || true)
  case $loc in */releases/tag/"$TAG") break ;; esac
  sleep 3
done
case $loc in
  */releases/tag/"$TAG") ok "https://github.com/$REPO/releases/latest → $loc" ;;
  *) printf '\033[1;31mxx\033[0m  %s is PUBLISHED, but releases/latest redirects to %s — check it: gh release view %s -R %s\n' "$TAG" "${loc:-nothing}" "$TAG" "$REPO" >&2; exit 1 ;;
esac
rm -rf "$WORK"
say "$TAG is published and Latest: https://github.com/$REPO/releases/tag/$TAG"
# veraldar.org shows the newest release: stamp it with this tag (the site's own script; it changes nothing when up to date)
SITE=${SITE_REPO:-$HOME/Work/veraldar-site}
if [ "$REPO" = veraldar/yggdrasil ]; then
  say "the site: veraldar.org/start.html shows $TAG"
  "$SITE/scripts/site-release.sh" ||
    printf '\033[1;31mxx\033[0m  %s is published, but the site still shows the release before it: run  %s/scripts/site-release.sh\n' "$TAG" "$SITE" >&2
fi
say "NOT DONE until the door shows it: upgrade ljoolq, then  scripts/release-gate.sh door --url https://ljoolq.veraldar.org/login [--absent REGEX] [--present REGEX]"
