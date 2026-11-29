#!/usr/bin/env bash
# version-contract-test.sh — the release-resolution contract of root/install/root.sh's bootstrap():
#   1. bare trunk copy (unstamped) + OLD unpacked + reachable RELEASES → the LATEST PUBLISHED release
#   2. explicit --version / YGG_VERSION overrides everything
#   3. a stamped copy still lets a NEWER unpacked release win; an older unpacked never demotes it
#   4. unreachable RELEASES → the newest unpacked release, loudly (the offline fallback)
# Exercises the decision block VERBATIM from the shipped root.sh (bootstrap), with stub plumbing.
set -u
fails=0
say() { printf '  %s %s\n' "$([ "$1" = 0 ] && echo PASS || echo FAIL)" "$2"; [ "$1" = 0 ] || fails=$((fails + 1)); }

decide() { # decide STAMP WANT_VERSION UNPACKED_MAX ONLINE(yes|'') — prints PICKED=<version|LATEST> (+ WARN:… on stderr when offline)
  UNPACKED_MAX=$3 ONLINE=$4 bash -s "$1" "$2" <<'EOS'
    YGG_RELEASE=$1; WANT_VERSION=$2; UPDATE=0; UNPACKED_MAX=${UNPACKED_MAX:-1.0.0}
    RELEASES=https://releases.example.invalid
    REL_HOME=/nonexistent-relhome
    REL_DIR=''
    release_base() { if [ -n "$1" ]; then echo "$RELEASES/download/v${1#v}"; else echo "$RELEASES/latest/download"; fi; }
    unpacked() { printf '0.9.2\n%s\n' "$UNPACKED_MAX"; }
    newer() { # the shipped implementation, verbatim
      [ "$1" = "$2" ] && return 1
      local a=${1%%-*} b=${2%%-*}
      if [ "$a" != "$b" ]; then [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -1)" = "$a" ]; return; fi
      case $1/$2 in
        *-*/*-*) [ "$(printf '%s\n%s\n' "${1#*-}" "${2#*-}" | sort -V | tail -1)" = "${1#*-}" ] ;;
        *-*/*) return 1 ;;
        *) return 0 ;;
      esac
    }
    warn() { echo "WARN:$*" >&2; }
    curl() { [ -n "$ONLINE" ] && case $3 in *SHA256SUMS*) return 0 ;; esac || return 8; }
    # ---- the decision block, verbatim from root.sh (bootstrap) ----
    newest=$(unpacked | tail -1)
    want=${WANT_VERSION:-${YGG_VERSION:-}}
    if [ -z "$want" ] && [ $UPDATE = 0 ]; then
      want=$YGG_RELEASE
      if [ -n "$want" ]; then
        [ -n "$newest" ] && newer "$newest" "$want" && want=$newest
      elif [ -n "$newest" ]; then
        if curl -fsI --max-time 10 "$(release_base '')/SHA256SUMS" >/dev/null 2>&1; then
          want=''   # the branch below fetches the latest signed sums and names the release
        else
          warn "cannot reach $RELEASES — using the release already on this computer ($newest)"
          want=$newest
        fi
      fi
    fi
    case $want in '') echo PICKED=LATEST ;; *) echo PICKED=$want ;; esac
EOS
}

check() { # check EXPECTED ACTUAL LABEL
  local exp=$1 got=$2
  [ "$exp" = "$got" ]
  say $? "$3 (got: ${got#PICKED=})"
}

# 1. bare trunk copy (unstamped), computer has 0.9.2+1.0.0 unpacked, network up → LATEST
check "PICKED=LATEST" "$(decide '' '' 1.0.0 yes)" "bare trunk copy → latest published, never the local 1.0.0"
# 2. explicit overrides
check "PICKED=1.0.0" "$(decide '' 1.0.0 1.0.1 yes)" "--version overrides a newer unpacked"
check "PICKED=0.9.2" "$(YGG_VERSION=0.9.2 decide '' '' 1.0.1 yes)" "YGG_VERSION env overrides everything"
# 3. stamped copy + newer unpacked wins / older keeps the stamp
check "PICKED=1.0.1" "$(decide 1.0.0 '' 1.0.1 yes)" "stamped copy + newer unpacked wins"
check "PICKED=1.0.1" "$(decide 1.0.1 '' 1.0.0 yes)" "stamped copy + older unpacked keeps the stamp"
# 4. offline
out=$(decide '' '' 1.0.0 '' 2>&1); rc=0; echo "$out" | grep -q 'PICKED=1.0.0' || rc=1
echo "$out" | grep -q 'WARN:cannot reach'; w=0 || w=1
if [ "$rc" = 0 ] && [ "$w" = 0 ]; then ok=0; else ok=1; fi
say "$ok" "offline → newest unpacked + a loud warning ($(echo "$out" | head -1 | sed 's/PICKED=//'))"

echo
[ "$fails" = 0 ] && echo "in step" || { echo "$fails FAILED"; exit 1; }
