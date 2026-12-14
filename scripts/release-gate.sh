#!/usr/bin/env bash
# release-gate.sh — the two checks that would have caught v1.1.9 (12-12), which shipped the v1.1.8 trunk binary
# (stale cache: release.sh copied the binary under its pre-rename `bifrost-net` name after cargo renamed it `trunk`)
# and told nobody — the owner's door kept offering the passkey the release promised to remove.
#
#   scripts/release-gate.sh binaries VERSION DISTDIR
#       the trunk binaries about to be signed (bifrost-net-VERSION-linux-x86_64, bifrost-net-root-VERSION-…) must
#       differ from the previous release's — by sha256, against that release's SHA256SUMS. The FULL build (bifrost-net)
#       is refused when it is the same bytes while what is compiled into it changed since the previous tag: trunk/src,
#       trunk/Cargo.{toml,lock}, frontend/trunk/, root/install/root.sh (embedded), test-only files left out.
#       The ROOT build (bifrost-net-root) has no v1 server, no shell assets, no root.sh: a trunk-only change leaves it
#       byte-identical (rebuilds are reproducible), so an identical root build passes when the full build is fresh;
#       both come out of the one release.sh build, which deletes its old outputs first.
#       Run by release.sh before it signs and again by publish.sh before it uploads (YGG_GATE_REF = the commit whose
#       sources are compared, default HEAD; publish.sh passes the release tag).
#         previous release: the highest plain vX.Y.Z tag below VERSION; its SHA256SUMS comes from
#         YGG_PREV_SUMS, else DIST/<prev>/SHA256SUMS, else github.com/<repo>/releases/download/<tag>/SHA256SUMS.
#         It is never skipped silently: no previous sums → refused (YGG_GATE_NO_PREV=1 on purpose, for a first release).
#         YGG_ALLOW_SAME_TRUNK=1 = "yes, the same full binary, on purpose" (printed) — e.g. a change only inside an
#         inline #[cfg(test)] module, which the path filter cannot see.
#
#   scripts/release-gate.sh door [--url URL] [--absent REGEX]… [--present REGEX]… [--render] [--insecure-local]
#       the owner's door, as the owner sees it: GET URL (default https://ljoolq.veraldar.org/login), HTML comments
#       stripped (a feature "removed" by commenting it out is not visible), and
#         --absent  REGEX  must NOT match the page (case-insensitive; default when no flag is given: passkey|webauthn)
#         --present REGEX  must match (default when no flag is given: "sign in to your trunk")
#         --render         look at the DOM after the page's scripts ran (headless chromium) instead of the served bytes
#       Run it after the door's trunk is upgraded: a release is not done until it passes. Exit 0 = the change is visible.
set -euo pipefail
ROOT=${YGG_GATE_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}   # the repo whose tags/sources are compared (tests point it at a scratch repo)
say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
ok()   { printf '    \033[32mok\033[0m  %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
fail() { printf '\033[1;31mxx\033[0m  release gate: %s\n' "$*" >&2; exit 1; }

REPO_SLUG() { git -C "$ROOT" remote get-url origin 2>/dev/null | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##'; }

cmd_binaries() {
  local version=${1:-} dist=${2:-}
  [ -n "$version" ] && [ -d "$dist" ] || fail "usage: release-gate.sh binaries VERSION DISTDIR"
  version=${version#v}
  # the previous release: highest plain vX.Y.Z tag strictly below VERSION
  local prev='' t
  while read -r t; do   # ascending: the last one below VERSION is the highest
    if [ "$t" != "$version" ] && [ "$(printf '%s\n%s\n' "$t" "$version" | sort -V | head -1)" = "$t" ]; then prev=$t; fi
  done < <(git -C "$ROOT" tag -l 'v[0-9]*.[0-9]*.[0-9]*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/^v//' | sort -V)
  if [ -z "$prev" ]; then
    [ "${YGG_GATE_NO_PREV:-0}" = 1 ] || fail "no previous release tag below v$version — cannot compare the trunk binary (YGG_GATE_NO_PREV=1 if this really is the first)"
    warn "no previous release: trunk binary not compared (YGG_GATE_NO_PREV=1)"; return 0
  fi
  local sums tmp=''
  if [ -n "${YGG_PREV_SUMS:-}" ]; then sums=$YGG_PREV_SUMS
  elif [ -f "${DIST:-$ROOT/dist}/$prev/SHA256SUMS" ]; then sums=${DIST:-$ROOT/dist}/$prev/SHA256SUMS
  else
    tmp=$(mktemp); sums=$tmp
    curl -fsSL -m 30 -o "$tmp" "https://github.com/$(REPO_SLUG)/releases/download/v$prev/SHA256SUMS" ||
      { rm -f "$tmp"; fail "cannot read v$prev's SHA256SUMS (network?) — the trunk binary is not compared; set YGG_PREV_SUMS=<file> to pass it by hand"; }
  fi
  [ -s "$sums" ] || fail "previous release sums $sums is empty"
  say "trunk binary vs v$prev (sha256, previous release's SHA256SUMS)"
  local ref=${YGG_GATE_REF:-HEAD} changed=0 n new old full_fresh=0 files
  git -C "$ROOT" rev-parse -q --verify "$ref^{commit}" >/dev/null || { rm -f "$tmp"; fail "YGG_GATE_REF $ref is no commit"; }
  # what is compiled into the full trunk binary, changed since the previous tag? (test-only files do not count)
  if git -C "$ROOT" rev-parse -q --verify "refs/tags/v$prev^{commit}" >/dev/null; then
    files=$(git -C "$ROOT" diff --name-only "v$prev" "$ref" -- trunk/src trunk/Cargo.toml trunk/Cargo.lock frontend/trunk root/install/root.sh |
      grep -Ev '(^|/)tests?(_[A-Za-z0-9_]*)?\.rs$|(^|/)tests/' || true)
    [ -z "$files" ] || changed=1
  else changed=1; fi
  for n in bifrost-net bifrost-net-root; do
    [ -f "$dist/$n-$version-linux-x86_64" ] || { rm -f "$tmp"; fail "$dist has no $n-$version-linux-x86_64"; }
    [ -n "$(awk -v f="$n-$prev-linux-x86_64" '$2==f || $2=="*"f' "$sums")" ] || { rm -f "$tmp"; fail "v$prev's SHA256SUMS has no line for $n-$prev-linux-x86_64"; }
  done
  # the full build: every trunk source is in it
  n=bifrost-net
  new=$(sha256sum <"$dist/$n-$version-linux-x86_64" | cut -c1-64)
  old=$(awk -v f="$n-$prev-linux-x86_64" '$2==f || $2=="*"f {print $1}' "$sums")
  if [ "$new" != "$old" ]; then full_fresh=1; ok "$n ${new:0:12} differs from v$prev's ${old:0:12}"
  elif [ "${YGG_ALLOW_SAME_TRUNK:-0}" = 1 ]; then warn "$n is byte-identical to v$prev (${new:0:12}) — allowed by YGG_ALLOW_SAME_TRUNK=1"
  elif [ $changed = 1 ]; then
    rm -f "$tmp"
    fail "$n-$version is byte-identical to v$prev's ($new) but what is compiled into it changed since v$prev:
$(printf '%s\n' "$files" | head -8 | sed 's/^/        /')
    a stale build is being packaged (v1.1.9 did exactly this). Rebuild; YGG_ALLOW_SAME_TRUNK=1 only if it is meant."
  else ok "$n identical to v$prev (${new:0:12}): nothing compiled into it changed since v$prev"; fi
  # the root build: identical is normal for a trunk-only change, as long as the full build of the same run is fresh
  n=bifrost-net-root
  new=$(sha256sum <"$dist/$n-$version-linux-x86_64" | cut -c1-64)
  old=$(awk -v f="$n-$prev-linux-x86_64" '$2==f || $2=="*"f {print $1}' "$sums")
  if [ "$new" != "$old" ]; then ok "$n ${new:0:12} differs from v$prev's ${old:0:12}"
  elif [ $full_fresh = 1 ]; then ok "$n identical to v$prev (${new:0:12}) — the change is trunk-only (the root build has no v1 server, shell or root.sh); the full build is fresh"
  else ok "$n identical to v$prev (${new:0:12}), like the full build"; fi
  rm -f "$tmp"
}

cmd_door() {
  local url=https://ljoolq.veraldar.org/login render=0 curlopt=() absent=() present=()
  while [ $# -gt 0 ]; do
    case $1 in
      --url) url=${2:?--url needs a URL}; shift ;;
      --absent) absent+=("${2:?--absent needs a regex}"); shift ;;
      --present) present+=("${2:?--present needs a regex}"); shift ;;
      --render) render=1 ;;
      --insecure-local) curlopt+=(-k) ;;
      *) fail "door: unknown option $1" ;;
    esac; shift
  done
  [ ${#absent[@]} -gt 0 ] || [ ${#present[@]} -gt 0 ] || { absent=('passkey|webauthn'); present=('sign in to your trunk'); }
  local page; page=$(mktemp)
  say "door $url$( [ $render = 1 ] && echo ' (rendered)')"
  if [ $render = 1 ]; then
    local chrome; chrome=$(command -v chromium chromium-browser google-chrome 2>/dev/null | head -1 || true)
    [ -n "$chrome" ] || { rm -f "$page"; fail "--render needs chromium"; }
    local prof; prof=$(mktemp -d)   # its own profile: a chromium already running on the default one would take the request over
    timeout 90 "$chrome" --headless --no-sandbox --disable-gpu --user-data-dir="$prof" --virtual-time-budget=6000 --dump-dom "$url" >"$page" 2>/dev/null ||
      { rm -rf "$prof" "$page"; fail "chromium could not load $url"; }
    rm -rf "$prof"
  else
    local code
    code=$(curl -sS -m 20 "${curlopt[@]}" -o "$page" -w '%{http_code}' "$url") || { rm -f "$page"; fail "$url does not answer"; }
    [ "$code" = 200 ] || { rm -f "$page"; fail "$url answered $code, not 200 — the door is not showing the page"; }
  fi
  # what the owner can see: no HTML comments
  python3 -I - "$page" <<'PYEOF'
import re, sys
p = sys.argv[1]
h = open(p, encoding="utf-8", errors="replace").read()
open(p, "w", encoding="utf-8").write(re.sub(r"<!--.*?-->", "", h, flags=re.S))
PYEOF
  [ -s "$page" ] || { rm -f "$page"; fail "$url served an empty page"; }
  local re bad=0
  for re in "${present[@]}"; do
    if grep -Eiq -- "$re" "$page"; then ok "shows /$re/"; else printf '\033[1;31mxx\033[0m  missing /%s/\n' "$re" >&2; bad=1; fi
  done
  for re in "${absent[@]}"; do
    if grep -Eiq -- "$re" "$page"; then
      printf '\033[1;31mxx\033[0m  /%s/ is STILL visible at %s:\n' "$re" "$url" >&2; grep -Ein -- "$re" "$page" | head -5 | cut -c1-160 | sed 's/^/        /' >&2; bad=1
    else ok "no /$re/ (outside comments)"; fi
  done
  rm -f "$page"
  [ $bad = 0 ] || fail "the door does not show the promised change — the release is NOT done"
  say "door check passed: the change is visible at $url"
}

case ${1:-} in
  binaries) shift; cmd_binaries "$@" ;;
  door) shift; cmd_door "$@" ;;
  -h|--help|'') sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; [ -n "${1:-}" ] || exit 64 ;;
  *) fail "unknown command $1 (binaries | door)" ;;
esac
